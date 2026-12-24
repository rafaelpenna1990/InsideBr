/**
 * Ingestão do COTAHIST (cotações históricas da B3) — preço diário de
 * cada ação que acompanhamos, sem o limite de 3 meses da brapi.
 *
 * Processa em STREAMING (nunca carrega o arquivo de ~650MB inteiro na
 * memória) e filtra só o que interessa (BDI=02, lote padrão, e só os
 * tickers que já temos mapeados) antes de gravar no banco.
 */
require("dotenv").config();
const unzipper = require("unzipper");
const readline = require("readline");
const pool = require("../db/pool");

// Códigos BDI (posições 11-12) que são ação negociada em lote normal: 02 é
// o lote padrão; os outros são ações de empresas em situação especial
// (05 sancionada, 06 concordata, 07/08 recuperação extrajudicial/judicial,
// 09 RAET, 11 intervenção), que a B3 tira do 02.
const STOCK_BDI_CODES = new Set(["02", "05", "06", "07", "08", "09", "11"]);

function isStockQuote(line) {
  return (
    line.slice(0, 2) === "01" &&
    STOCK_BDI_CODES.has(line.slice(10, 12)) &&
    line.slice(24, 27) === "010" // mercado à vista
  );
}

function buildCandidateUrls(year) {
  return [
    `https://bvmf.bmfbovespa.com.br/InstDados/SerHist/COTAHIST_A${year}.ZIP`,
    `https://arquivos.b3.com.br/rendafixa/renda-variavel/COTAHIST_A${year}.ZIP`,
  ];
}

// Arquivo de um pregão só (ano corrente). null = não houve pregão ou
// ainda não foi publicado.
async function downloadDailyZip(isoDate) {
  const [y, m, d] = isoDate.split("-");
  const url = `https://bvmf.bmfbovespa.com.br/InstDados/SerHist/COTAHIST_D${d}${m}${y}.ZIP`;
  const response = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; InsideBR/1.0)" },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Falha ao baixar ${url} — status ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b ? buffer : null;
}

async function downloadZipBuffer(year) {
  for (const url of buildCandidateUrls(year)) {
    console.log(`Baixando: ${url}`);
    const response = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; InsideBR/1.0)" },
    });
    if (!response.ok) {
      console.log(`  Falhou (${response.status}), tentando próxima URL...`);
      continue;
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) {
      return buffer;
    }
  }
  throw new Error(`Nenhuma URL funcionou pro ano ${year}`);
}

// Campos de preço vêm como inteiro com 2 casas decimais embutidas
// (ex: "0000000003744" → 37.44)
function parsePrice(raw) {
  const n = parseInt(raw, 10);
  if (isNaN(n)) return null;
  return n / 100;
}

function parseDate(raw) {
  // formato AAAAMMDD
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
}

async function ingestYear(year, since) {
  console.log(`\n=== COTAHIST ${year} ===`);
  console.log("Ingerindo TODAS as ações da B3 (lote padrão), não só as rastreadas pra insider trading.");

  const zipBuffer = await downloadZipBuffer(year);
  console.log(`Baixado: ${(zipBuffer.length / 1024 / 1024).toFixed(1)} MB comprimido`);

  return ingestBuffer(zipBuffer, since);
}

// Grava tudo numa transação: uma falha no meio não deixa pregões pela
// metade, o que faria a próxima rodada achar que eles já estão completos.
async function ingestBuffer(zipBuffer, since) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await loadQuotes(client, zipBuffer, since);
    await client.query("COMMIT");
    return inserted;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function loadQuotes(client, zipBuffer, since) {
  const directory = await unzipper.Open.buffer(zipBuffer);
  const txtFile = directory.files.find((f) => f.path.toUpperCase().includes("COTAHIST"));
  if (!txtFile) throw new Error("Arquivo COTAHIST não encontrado dentro do zip");

  const stream = txtFile.stream();
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  let lineCount = 0;
  let matchedCount = 0;
  let batch = [];
  const BATCH_SIZE = 500;
  let inserted = 0;

  async function flushBatch() {
    if (batch.length === 0) return;
    const values = [];
    const placeholders = [];
    batch.forEach((row, i) => {
      const base = i * 7;
      placeholders.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7})`
      );
      values.push(row.ticker, row.date, row.open, row.high, row.low, row.close, row.volume);
    });

    await client.query(
      `
      INSERT INTO price_history (ticker, trade_date, open, high, low, close, volume)
      VALUES ${placeholders.join(", ")}
      ON CONFLICT (ticker, trade_date)
      DO UPDATE SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
                     close = EXCLUDED.close, volume = EXCLUDED.volume
      `,
      values
    );
    inserted += batch.length;
    batch = [];
  }

  for await (const line of rl) {
    lineCount++;
    if (!isStockQuote(line)) continue;

    const ticker = line.slice(12, 24).trim();
    if (!ticker) continue;

    const date = parseDate(line.slice(2, 10));
    if (since && date <= since) continue;

    matchedCount++;
    batch.push({
      ticker,
      date,
      open: parsePrice(line.slice(56, 69)),
      high: parsePrice(line.slice(69, 82)),
      low: parsePrice(line.slice(82, 95)),
      close: parsePrice(line.slice(108, 121)),
      volume: parseInt(line.slice(152, 170), 10) || null,
    });

    if (batch.length >= BATCH_SIZE) {
      await flushBatch();
    }
  }
  await flushBatch();

  console.log(`Linhas processadas: ${lineCount.toLocaleString("pt-BR")}`);
  console.log(`Cotações de lote padrão encontradas: ${matchedCount.toLocaleString("pt-BR")}`);
  console.log(`Registros gravados/atualizados: ${inserted.toLocaleString("pt-BR")}`);
  return inserted;
}

// Dias úteis depois de "since" até "today" (datas AAAA-MM-DD). Feriados
// entram na lista, mas a B3 não tem arquivo pra eles.
function weekdaysAfter(since, today) {
  const days = [];
  const d = new Date(`${since}T00:00:00Z`);
  for (;;) {
    d.setUTCDate(d.getUTCDate() + 1);
    const iso = d.toISOString().slice(0, 10);
    if (iso > today) return days;
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) days.push(iso);
  }
}

const MAX_DAILY_FILES = 10;

/**
 * Traz só os pregões que faltam. Poucos dias: arquivos diários, leves.
 * Muitos dias, ou diários indisponíveis: arquivo anual, gravando só o que
 * é mais novo que o último pregão do banco.
 */
async function updateRecent(now = new Date()) {
  const { rows } = await pool.query("SELECT MAX(trade_date)::text AS last FROM price_history");
  const last = rows[0].last;
  const today = now.toISOString().slice(0, 10);
  const currentYear = now.getUTCFullYear();

  if (last) {
    const missing = weekdaysAfter(last, today);
    if (missing.length === 0) return "já estava em dia";

    if (missing.length <= MAX_DAILY_FILES) {
      let sessions = 0;
      for (const day of missing) {
        const buffer = await downloadDailyZip(day);
        if (!buffer) continue;
        await ingestBuffer(buffer, last);
        sessions++;
      }
      if (sessions > 0) return `${sessions} pregão(ões) novo(s)`;
      // Até 3 dias úteis sem arquivo pode ser feriado ou atraso.
      if (missing.length <= 3) return "nenhum pregão novo publicado";
    }
  }

  let inserted = 0;
  const firstYear = last ? Number(last.slice(0, 4)) : currentYear;
  for (let year = firstYear; year <= currentYear; year++) {
    try {
      inserted += await ingestYear(year, last);
    } catch (err) {
      const notPublishedYet = year === currentYear && firstYear < currentYear && now.getUTCMonth() === 0;
      if (!notPublishedYet || !/Nenhuma URL funcionou/.test(err.message)) throw err;
    }
  }
  return `${inserted} cotações do arquivo anual`;
}

async function main() {
  const yearArg = process.argv[2];
  const years = yearArg ? [Number(yearArg)] : [new Date().getFullYear()];

  try {
    for (const year of years) {
      await ingestYear(year);
    }
  } catch (err) {
    console.error("Erro durante a ingestão:", err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

module.exports = { ingestYear, updateRecent, weekdaysAfter, isStockQuote };

if (require.main === module) {
  main();
}
