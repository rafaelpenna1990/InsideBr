/**
 * Atualização completa do InsideBR. Cada fonte roda isolada: se uma
 * falhar, as outras seguem, e o resultado de cada uma fica em getStatus().
 */
const pool = require("../db/pool");

let status = { running: false, runId: null, startedAt: null, finishedAt: null, success: null, steps: [] };

function getStatus() {
  return status;
}

// De janeiro a março também relê o ano anterior: negociações de dezembro
// e reapresentações ainda entram no arquivo do ano que passou.
function yearsToIngest(now = new Date()) {
  const year = now.getUTCFullYear();
  return now.getUTCMonth() < 3 ? [year - 1, year] : [year];
}

function isNotPublished(err) {
  return /\b404\b/.test(err.message);
}

// No começo do ano o arquivo novo pode ainda não existir. Isso é esperado
// de janeiro a março; em qualquer outro caso, 404 é erro de verdade.
async function ingestYears(ingestYear, now = new Date()) {
  const notes = [];
  for (const year of yearsToIngest(now)) {
    try {
      await ingestYear(year);
    } catch (err) {
      const isNewYear = year === now.getUTCFullYear() && now.getUTCMonth() < 3;
      if (!isNewYear || !isNotPublished(err)) throw err;
      notes.push(`arquivo de ${year} ainda não publicado`);
    }
  }
  return notes.join("; ") || undefined;
}

function buildSteps(startedAt, notify, { priceYears = [], financialYears = [] } = {}) {
  const byYear = (mod) => () => ingestYears(require(mod).ingestYear, startedAt);
  const steps = [
    { name: "Negociações de insiders", critical: true, run: byYear("./fetchVlmo") },
    {
      name: "Negociações de outras empresas do grupo",
      critical: true,
      run: () => require("./fetchVlmo").reclassifyGroupTrades(),
    },
    { name: "Fatos relevantes", critical: true, run: byYear("./fetchEvents") },
    { name: "Mapeamento de tickers", run: () => require("./mapTickers").runMapping() },
    {
      name: "Correções de ticker",
      critical: true,
      run: async () => `${await require("../db/tickerOverrides").applyOverrides()} alterada(s)`,
    },
    // Logo depois do essencial, pra uma fonte lenta não atrasar o aviso.
    { name: "Notificações", run: () => notify(startedAt) },
    { name: "Preços da B3", run: () => require("./fetchCotahist").updateRecent() },
    { name: "Posições dos insiders", run: byYear("./fetchVlmoPositions") },
    { name: "Programas de recompra", run: () => require("./fetchRecompraCVM").ingest() },
    { name: "Processos sancionadores", run: () => require("./fetchSancionador").ingest() },
    { name: "Formulário de Referência", run: byYear("./fetchFRE") },
  ];
  // Recarga manual de anos inteiros de preço (campo do workflow no GitHub).
  for (const year of priceYears) {
    steps.push({
      name: `Recarga de preços ${year}`,
      run: async () => `${await require("./fetchCotahist").ingestYear(year)} cotações`,
    });
  }
  for (const year of financialYears) {
    steps.push({
      name: `Recarga de balanços ${year}`,
      run: () => require("./fetchDFP").ingestYear(year),
    });
  }
  // Usa os preços, então vem depois deles.
  steps.push({ name: "O que aconteceu depois", run: () => require("../services/outcomes").rebuild() });
  // Balanço anual muda pouco e é o arquivo mais pesado: 1ª semana do mês.
  if (startedAt.getUTCDate() <= 7) {
    steps.push({
      name: "Balanços (DFP)",
      run: async () => {
        const { ingestYear } = require("./fetchDFP");
        const year = startedAt.getUTCFullYear();
        await ingestYear(year - 1);
        try {
          await ingestYear(year);
        } catch (err) {
          if (!isNotPublished(err)) throw err;
          return `arquivo de ${year} ainda não publicado`;
        }
      },
    });
  }
  // Por último: o resumo aproveita as explicações, e uma IA lenta não
  // atrasa os dados.
  const explain = require("../services/explainEvents");
  if (explain.isEnabled()) {
    steps.push({ name: "Fatos relevantes explicados", run: () => explain.explainNewEvents() });
  }
  steps.push({
    name: "Resumo da semana",
    run: async () => {
      const digest = await require("../services/digest").createDigest(startedAt);
      if (!digest) return "nada novo pra resumir";
      const sent = await require("../services/notifications").sendDigestNotification(digest);
      return `${digest.items.length} itens, ${sent} avisos`;
    },
  });
  return steps;
}

async function runSteps(steps, onStep = () => {}) {
  const results = [];
  for (const step of steps) {
    const t0 = Date.now();
    const result = { name: step.name, critical: Boolean(step.critical), ok: true };
    try {
      const note = await step.run();
      if (typeof note === "string") result.note = note;
    } catch (err) {
      result.ok = false;
      result.note = err.message;
      console.error(`[auto-ingest] ${step.name} falhou:`, err.message);
    }
    result.seconds = Math.round((Date.now() - t0) / 1000);
    results.push(result);
    onStep(result);
  }
  return results;
}

// Começa em segundo plano. Devolve null se já houver uma rodada em curso.
function start(notify, reload) {
  if (status.running) return null;
  const startedAt = new Date();
  status = {
    running: true,
    runId: String(startedAt.getTime()),
    startedAt,
    finishedAt: null,
    success: null,
    steps: [],
  };
  const current = status;

  (async () => {
    try {
      const results = await runSteps(buildSteps(startedAt, notify, reload), (r) => current.steps.push(r));
      current.success = results.every((r) => r.ok || !r.critical);
      current.tickers = await require("../db/tickerOverrides").auditTickers();
    } catch (err) {
      current.success = current.success ?? false;
      console.error("[auto-ingest] Erro inesperado:", err.message);
    }
    try {
      await pool.query(
        `INSERT INTO ingest_status (id, last_checked_at, last_success)
         VALUES (1, NOW(), $1)
         ON CONFLICT (id) DO UPDATE SET last_checked_at = NOW(), last_success = $1`,
        [current.success]
      );
    } catch (err) {
      console.error("[auto-ingest] Falha ao registrar status:", err.message);
    }
    current.finishedAt = new Date();
    current.running = false;
    console.log(`[auto-ingest] Concluído (sucesso: ${current.success}).`);
  })();

  return current.runId;
}

module.exports = { start, getStatus, yearsToIngest, ingestYears, runSteps };
