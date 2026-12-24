/**
 * RESUMO DA SEMANA: até 5 movimentos incomuns, duas linhas cada.
 *
 * A CVM publica as negociações uma vez por mês, então na maioria das
 * semanas não há compra ou venda nova. Entram primeiro as negociações que
 * chegaram desde o último resumo; o que sobrar vai pros fatos relevantes
 * novos de maior impacto. Nunca repete um movimento já mostrado.
 */
const pool = require("../db/pool");
const { getCompanyScores, getDataDates } = require("./insights");
const { categorizeEvent } = require("./eventCategory");
const { formatCompactBRL, formatNumber, formatPercent, formatDayMonth, roleLabel, joinList } =
  require("../utils/format");

const MAX_ITEMS = 5;
const MIN_DAYS_BETWEEN = 3; // rodar a atualização de novo não gera outro resumo
const MIN_SCORE = 30;
const EVENT_PRIORITY = ["Controle", "Aquisição/M&A", "Emissão/Dívida", "Recompra"];

function tradeItem(row, side, data) {
  const verb = side === "buy" ? "compraram" : "venderam";
  const share = data.percentOfFloat != null ? ` (${formatPercent(data.percentOfFloat)} das ações em circulação)` : "";
  const context =
    data.multiplier != null && data.multiplier >= 1.5
      ? `É ${formatNumber(data.multiplier, 1)} vezes o mês típico da empresa.`
      : "Valor alto para o tamanho da empresa.";
  return {
    kind: side,
    ticker: row.ticker,
    companyName: row.name,
    cnpj: row.cnpj,
    score: data.score,
    title: `Insiders ${verb} ${formatCompactBRL(data.recentValue)}${share}`,
    detail: `${joinList(data.roles.map(roleLabel))}. ${context}`,
  };
}

function eventItem(row) {
  const firstLine = (row.explanation || "").split("\n")[0];
  const subject = row.subject || "Fato relevante";
  return {
    kind: "evento",
    ticker: row.ticker,
    companyName: row.name,
    cnpj: row.cnpj,
    score: null,
    title: subject.length > 110 ? `${subject.slice(0, 107).trimEnd()}...` : subject,
    detail: firstLine || `Fato relevante de ${formatDayMonth(row.filed_date)}.`,
    documentUrl: row.document_url,
  };
}

async function buildItems(since) {
  const changed = await pool.query(
    `SELECT DISTINCT c.id, c.ticker, c.name, c.cnpj
     FROM transactions t JOIN companies c ON c.id = t.company_id
     WHERE t.created_at > $1 AND t.operation_type IN ('buy','sell') AND c.ticker IS NOT NULL`,
    [since]
  );
  const scores = await getCompanyScores(changed.rows.map((r) => r.id));
  const trades = changed.rows
    .map((row) => {
      const { buy, sell } = scores.get(row.id);
      const side = buy.score >= sell.score ? "buy" : "sell";
      return { row, side, data: side === "buy" ? buy : sell };
    })
    .filter((t) => t.data.score >= MIN_SCORE)
    .sort((a, b) => b.data.score - a.data.score || b.data.recentValue - a.data.recentValue)
    .slice(0, MAX_ITEMS)
    .map((t) => tradeItem(t.row, t.side, t.data));

  if (trades.length === MAX_ITEMS) return trades;

  const events = await pool.query(
    `SELECT c.ticker, c.name, c.cnpj, e.subject, e.filed_date, e.document_url, e.explanation
     FROM corporate_events e JOIN companies c ON c.id = e.company_id
     WHERE e.created_at > $1 AND e.filed_date >= $1::date - 10 AND c.ticker IS NOT NULL
     ORDER BY e.filed_date DESC, e.id DESC`,
    [since]
  );
  const used = new Set(trades.map((t) => t.ticker));
  const ranked = events.rows
    .map((row) => ({ row, rank: EVENT_PRIORITY.indexOf(categorizeEvent(row.subject)) }))
    .filter((e) => e.rank >= 0)
    .sort((a, b) => a.rank - b.rank);
  const items = [...trades];
  for (const { row } of ranked) {
    if (items.length === MAX_ITEMS) break;
    if (used.has(row.ticker)) continue;
    used.add(row.ticker);
    items.push(eventItem(row));
  }
  return items;
}

// Devolve o resumo criado, ou null se o último ainda é recente ou se não
// houve nada que valha contar.
async function createDigest(now = new Date()) {
  const { rows } = await pool.query("SELECT MAX(created_at) AS last FROM weekly_digests");
  const last = rows[0].last ? new Date(rows[0].last) : null;
  if (last && now - last < MIN_DAYS_BETWEEN * 86400000) return null;

  const items = await buildItems(last || new Date(now.getTime() - 14 * 86400000));
  if (items.length === 0) return null;
  const { tradesThrough } = await getDataDates();
  const saved = await pool.query(
    `INSERT INTO weekly_digests (trades_through, items) VALUES ($1, $2::jsonb)
     RETURNING id, created_at, trades_through, items`,
    [tradesThrough, JSON.stringify(items)]
  );
  return saved.rows[0];
}

async function getLatestDigest() {
  const { rows } = await pool.query(
    "SELECT id, created_at, trades_through, items FROM weekly_digests ORDER BY id DESC LIMIT 1"
  );
  if (rows.length === 0) return { available: false };
  const d = rows[0];
  return { available: true, id: d.id, createdAt: d.created_at, tradesThrough: d.trades_through, items: d.items };
}

module.exports = { createDigest, getLatestDigest };
