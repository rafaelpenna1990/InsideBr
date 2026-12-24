/**
 * Consultas que dizem se há algo fora do comum numa empresa. Usadas pelo
 * app, pelos avisos, pelo resumo semanal e pela página pública, pra que
 * todos digam a mesma coisa.
 *
 * O "Controlador ou Vinculado" fica de fora: um bloco bilionário do
 * controlador é outro tipo de evento e distorce o histórico da empresa.
 */
const pool = require("../db/pool");
const { computeScore, median, WINDOW_DAYS } = require("./score");
const { formatCompactBRL, formatNumber, formatDayMonth } = require("../utils/format");

const NOT_CONTROLLER = "role_category IS DISTINCT FROM 'Controlador ou Vinculado'";

// Até quando vão os dados, que é diferente de quando conferimos a fonte.
async function getDataDates() {
  const { rows } = await pool.query(`
    SELECT
      (SELECT MAX(transaction_date) FROM transactions
        WHERE operation_type IN ('buy','sell') AND transaction_date <= CURRENT_DATE) AS trades_through,
      (SELECT MAX(filed_date) FROM corporate_events WHERE filed_date <= CURRENT_DATE) AS events_through,
      (SELECT last_checked_at FROM ingest_status WHERE id = 1) AS last_checked
  `);
  return {
    tradesThrough: rows[0].trades_through,
    eventsThrough: rows[0].events_through,
    lastChecked: rows[0].last_checked,
  };
}

async function getFreeFloatShares(companyIds) {
  if (companyIds.length === 0) return new Map();
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (company_id) company_id, free_float_shares
     FROM capital_structure
     WHERE company_id = ANY($1::int[]) AND free_float_shares IS NOT NULL
     ORDER BY company_id, reference_date DESC`,
    [companyIds]
  );
  return new Map(rows.map((r) => [r.company_id, Number(r.free_float_shares) || null]));
}

// company_id -> { buy, sell }, em lote pra não fazer uma consulta por empresa.
async function getCompanyScores(companyIds, windowDays = WINDOW_DAYS) {
  const scores = new Map();
  if (companyIds.length === 0) return scores;

  const [recent, history, freeFloat] = await Promise.all([
    pool.query(
      `SELECT company_id, operation_type, role_category, total_value, quantity, transaction_date
       FROM transactions
       WHERE operation_type IN ('buy','sell') AND company_id = ANY($1::int[])
         AND transaction_date >= ((SELECT MAX(transaction_date) FROM transactions) - $2::int)
         AND ${NOT_CONTROLLER}`,
      [companyIds, windowDays]
    ),
    pool.query(
      `SELECT company_id, operation_type, SUM(total_value) AS month_value
       FROM transactions
       WHERE operation_type IN ('buy','sell') AND company_id = ANY($1::int[]) AND ${NOT_CONTROLLER}
       GROUP BY company_id, operation_type, DATE_TRUNC('month', transaction_date)`,
      [companyIds]
    ),
    getFreeFloatShares(companyIds),
  ]);

  const group = (rows, map) => {
    const out = new Map();
    for (const r of rows) {
      const key = `${r.company_id}-${r.operation_type}`;
      if (!out.has(key)) out.set(key, []);
      out.get(key).push(map(r));
    }
    return out;
  };
  const recentByKey = group(recent.rows, (r) => ({
    roleCategory: r.role_category,
    value: Number(r.total_value) || 0,
    quantity: Number(r.quantity) || 0,
    date: r.transaction_date,
  }));
  const historyByKey = group(history.rows, (r) => Number(r.month_value) || 0);

  for (const id of companyIds) {
    const pair = {};
    for (const op of ["buy", "sell"]) {
      pair[op] = computeScore({
        recentTx: recentByKey.get(`${id}-${op}`) || [],
        historicalMonthly: historyByKey.get(`${id}-${op}`) || [],
        windowDays,
        freeFloatShares: freeFloat.get(id) || null,
      });
    }
    scores.set(id, pair);
  }
  return scores;
}

// Empresas cuja venda líquida em 12 meses é 2x ou mais o ritmo da própria
// empresa. Sem companyIds, olha todas.
async function getSellAttention(companyIds = null) {
  const params = companyIds ? [companyIds] : [];
  const only = companyIds ? "AND company_id = ANY($1::int[])" : "";
  const [recent, monthly] = await Promise.all([
    pool.query(
      `SELECT company_id,
         SUM(CASE operation_type WHEN 'buy' THEN total_value WHEN 'sell' THEN -total_value ELSE 0 END) AS net
       FROM transactions
       WHERE transaction_date >= ((SELECT MAX(transaction_date) FROM transactions) - INTERVAL '12 months')
         AND ${NOT_CONTROLLER} ${only}
       GROUP BY company_id`,
      params
    ),
    pool.query(
      `SELECT company_id,
         SUM(CASE operation_type WHEN 'buy' THEN total_value WHEN 'sell' THEN -total_value ELSE 0 END) AS net
       FROM transactions
       WHERE transaction_date IS NOT NULL AND ${NOT_CONTROLLER} ${only}
       GROUP BY company_id, DATE_TRUNC('month', transaction_date)`,
      params
    ),
  ]);

  const monthlyByCompany = new Map();
  for (const r of monthly.rows) {
    const value = Math.abs(Number(r.net) || 0);
    if (!value) continue;
    if (!monthlyByCompany.has(r.company_id)) monthlyByCompany.set(r.company_id, []);
    monthlyByCompany.get(r.company_id).push(value);
  }

  const result = new Map();
  for (const r of recent.rows) {
    const netValue = Number(r.net) || 0;
    const history = monthlyByCompany.get(r.company_id) || [];
    if (netValue >= 0 || history.length < 6) continue;
    const multiplier = Math.abs(netValue) / (median(history) * 12);
    if (multiplier >= 2) {
      result.set(r.company_id, { multiplier: Math.round(multiplier * 10) / 10, netValue });
    }
  }
  return result;
}

// Responde "tem algo estranho aqui?" em uma frase, com os motivos.
function buildConclusion({ scores, attention, controller, tradesThrough, windowDays = WINDOW_DAYS }) {
  const { buy, sell } = scores;
  const reasons = [];
  const until = formatDayMonth(tradesThrough);
  const from = tradesThrough
    ? formatDayMonth(new Date(new Date(tradesThrough).getTime() - windowDays * 86400000))
    : "";
  const period = `${from} e ${until}`;

  for (const [data, noun] of [[buy, "Compras"], [sell, "Vendas"]]) {
    if (data.score < 30) continue;
    const vs = data.multiplier >= 1.5 ? `, ${formatNumber(data.multiplier, 1)} vezes o mês típico` : "";
    reasons.push(`${noun} de ${formatCompactBRL(data.recentValue)} entre ${period}${vs}.`);
  }
  if (attention) {
    reasons.push(
      `Em 12 meses, os insiders venderam ${formatCompactBRL(-attention.netValue)} a mais do que compraram, ${formatNumber(attention.multiplier, 1)} vezes o ritmo normal da empresa.`
    );
  }

  // O controlador não entra na nota, mas esconder um bloco dele seria pior.
  const controllerNotes = [["buy", "comprou"], ["sell", "vendeu"]]
    .filter(([op]) => controller?.[op] > 0)
    .map(([op, verb]) => `O acionista controlador ${verb} ${formatCompactBRL(controller[op])} no período. Isso não entra na nota.`);

  const top = Math.max(buy.score, sell.score);
  const side = buy.score >= sell.score ? "compras" : "vendas";
  if (top >= 55) {
    return { level: "alto", title: `${side[0].toUpperCase()}${side.slice(1)} de insiders bem fora do comum`, reasons: [...reasons, ...controllerNotes] };
  }
  if (attention) {
    return { level: "medio", title: "Vale olhar: vendas acima do normal no ano", reasons: [...reasons, ...controllerNotes] };
  }
  if (top >= 30) {
    return { level: "medio", title: `Um pouco fora do comum: ${side} de insiders`, reasons: [...reasons, ...controllerNotes] };
  }
  if (buy.hasRecentActivity || sell.hasRecentActivity) {
    const total = buy.recentValue + sell.recentValue;
    return {
      level: "normal",
      title: "Nada fora do comum",
      reasons: [
        `Diretores e conselheiros negociaram ${formatCompactBRL(total)} entre ${period}, pouco para chamar atenção.`,
        ...controllerNotes,
      ],
    };
  }
  return {
    level: "normal",
    title: "Nada fora do comum",
    reasons: [
      `Nenhum diretor ou conselheiro declarou compra ou venda entre ${period}.`,
      ...controllerNotes,
    ],
  };
}

async function getConclusion(companyId) {
  const [scores, attention, dates, controllerTrades] = await Promise.all([
    getCompanyScores([companyId]),
    getSellAttention([companyId]),
    getDataDates(),
    pool.query(
      `SELECT operation_type, SUM(total_value) AS value FROM transactions
       WHERE company_id = $1 AND operation_type IN ('buy','sell')
         AND role_category = 'Controlador ou Vinculado'
         AND transaction_date >= ((SELECT MAX(transaction_date) FROM transactions) - $2::int)
       GROUP BY operation_type`,
      [companyId, WINDOW_DAYS]
    ),
  ]);
  const controller = Object.fromEntries(
    controllerTrades.rows.map((r) => [r.operation_type, Number(r.value) || 0])
  );
  const pair = scores.get(companyId);
  return {
    ...buildConclusion({
      scores: pair,
      attention: attention.get(companyId),
      controller,
      tradesThrough: dates.tradesThrough,
    }),
    tradesThrough: dates.tradesThrough,
    scores: pair,
  };
}

module.exports = {
  getDataDates,
  getFreeFloatShares,
  getCompanyScores,
  getSellAttention,
  buildConclusion,
  getConclusion,
  NOT_CONTROLLER,
};
