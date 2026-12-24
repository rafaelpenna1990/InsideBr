/**
 * "O QUE ACONTECEU DEPOIS": como a ação andou depois que os insiders
 * compraram ou venderam, comparada com a bolsa no mesmo período.
 *
 * Escolhas que evitam enganar quem lê:
 *  - Um caso = uma empresa + um mês + um lado. 30 compras no mesmo mês
 *    são UM caso, não 30.
 *  - A contagem começa no dia 15 do mês SEGUINTE, quando os dados da CVM
 *    já costumam estar públicos. É o que quem lê o app conseguiria fazer.
 *  - A bolsa é a mediana de todas as ações no mesmo intervalo.
 *  - A nota de cada caso usa só o que se sabia na época.
 *  - Os preços da B3 vêm sem ajuste: intervalos com desdobramento ou
 *    grupamento ficam de fora. Dividendos não entram na conta.
 */
const pool = require("../db/pool");
const { computeScore } = require("./score");
const { currentTicker } = require("../db/tickerOverrides");
const { NOT_CONTROLLER } = require("./insights");

const HORIZONS = [3, 6, 12];
const MIN_CASES = 8; // abaixo disso não dá pra tirar conclusão

// Mês como número corrido (2026-11 -> 24322) facilita somar e comparar.
const monthIndex = (date) => {
  const d = new Date(date);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};
const monthToDate = (index) => new Date(Date.UTC(Math.floor(index / 12), index % 12, 1));

// Abertura muito diferente do fechamento anterior E perto de uma proporção
// exata (1:2, 1:10, 10:1...) é desdobramento ou grupamento. Uma queda real
// de 77% (Americanas, 2023) não cai em proporção exata e continua valendo.
function isSplit(previousClose, open) {
  const ratio = open / previousClose;
  if (!(ratio > 0) || (ratio > 0.6 && ratio < 1.7)) return false;
  const n = ratio < 1 ? 1 / ratio : ratio;
  return Math.abs(n - Math.round(n)) / Math.round(n) <= 0.05;
}

function medianOf(values) {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Preço de cada ação no primeiro pregão a partir do dia 15 de cada mês.
async function loadPriceGrid() {
  const { rows } = await pool.query(`
    SELECT DISTINCT ON (ticker, DATE_TRUNC('month', trade_date))
      ticker, trade_date, close
    FROM price_history
    WHERE EXTRACT(DAY FROM trade_date) BETWEEN 15 AND 25 AND close > 0
    ORDER BY ticker, DATE_TRUNC('month', trade_date), trade_date
  `);
  const grid = new Map(); // ticker atual -> Map(mês -> { close, date })
  for (const r of rows) {
    const ticker = currentTicker(r.ticker);
    if (!grid.has(ticker)) grid.set(ticker, new Map());
    const months = grid.get(ticker);
    const index = monthIndex(r.trade_date);
    // No mês da troca de código os dois aparecem: vale o código atual.
    if (!months.has(index) || r.ticker === ticker) {
      months.set(index, { close: Number(r.close), date: new Date(r.trade_date) });
    }
  }
  return grid;
}

async function loadSplits() {
  const { rows } = await pool.query(`
    SELECT ticker, trade_date, previous, open FROM (
      SELECT ticker, trade_date, open,
             LAG(close) OVER (PARTITION BY ticker ORDER BY trade_date) AS previous
      FROM price_history
    ) p
    WHERE previous > 0 AND open > 0 AND (open / previous <= 0.6 OR open / previous >= 1.7)
  `);
  const splits = new Map();
  for (const r of rows) {
    if (!isSplit(Number(r.previous), Number(r.open))) continue;
    const ticker = currentTicker(r.ticker);
    if (!splits.has(ticker)) splits.set(ticker, []);
    splits.get(ticker).push(new Date(r.trade_date));
  }
  return splits;
}

function returnBetween(ticker, startMonth, horizon, grid, splits) {
  const start = grid.get(ticker)?.get(startMonth);
  const end = grid.get(ticker)?.get(startMonth + horizon);
  if (!start || !end) return null;
  if ((splits.get(ticker) || []).some((d) => d > start.date && d <= end.date)) return null;
  return (end.close / start.close - 1) * 100;
}

function marketReturns(grid, splits) {
  const cache = new Map();
  return (startMonth, horizon) => {
    const key = `${startMonth}-${horizon}`;
    if (!cache.has(key)) {
      const all = [];
      for (const ticker of grid.keys()) {
        const r = returnBetween(ticker, startMonth, horizon, grid, splits);
        if (r != null) all.push(r);
      }
      cache.set(key, all.length >= 30 ? medianOf(all) : null);
    }
    return cache.get(key);
  };
}

async function buildCases() {
  const [grid, splits, trades, floats] = await Promise.all([
    loadPriceGrid(),
    loadSplits(),
    pool.query(`
      SELECT t.company_id, c.ticker, t.operation_type, t.role_category,
             t.total_value, t.quantity, t.transaction_date
      FROM transactions t JOIN companies c ON c.id = t.company_id
      WHERE t.operation_type IN ('buy','sell') AND c.ticker IS NOT NULL
        AND t.transaction_date IS NOT NULL AND t.transaction_date <= CURRENT_DATE
        AND t.${NOT_CONTROLLER}
    `),
    pool.query(`
      SELECT company_id, reference_date, free_float_shares FROM capital_structure
      WHERE free_float_shares > 0 ORDER BY reference_date
    `),
  ]);

  const floatsByCompany = new Map();
  for (const f of floats.rows) {
    if (!floatsByCompany.has(f.company_id)) floatsByCompany.set(f.company_id, []);
    floatsByCompany.get(f.company_id).push({
      month: monthIndex(f.reference_date),
      shares: Number(f.free_float_shares),
    });
  }

  const byCompanySide = new Map();
  for (const t of trades.rows) {
    const key = `${t.company_id}-${t.operation_type}`;
    if (!byCompanySide.has(key)) {
      byCompanySide.set(key, {
        companyId: t.company_id,
        ticker: t.ticker,
        operationType: t.operation_type,
        months: new Map(),
      });
    }
    const { months } = byCompanySide.get(key);
    const index = monthIndex(t.transaction_date);
    if (!months.has(index)) months.set(index, []);
    months.get(index).push({
      roleCategory: t.role_category,
      value: Number(t.total_value) || 0,
      quantity: Number(t.quantity) || 0,
      date: t.transaction_date,
    });
  }

  const marketReturn = marketReturns(grid, splits);
  const cases = [];
  for (const { companyId, ticker, operationType, months } of byCompanySide.values()) {
    const past = [];
    for (const index of [...months.keys()].sort((a, b) => a - b)) {
      const recentTx = months.get(index);
      const value = recentTx.reduce((sum, t) => sum + t.value, 0);
      const known = (floatsByCompany.get(companyId) || []).filter((f) => f.month <= index);
      const { score } = computeScore({
        recentTx,
        historicalMonthly: past, // só os meses anteriores
        windowDays: 31,
        freeFloatShares: known.length ? known[known.length - 1].shares : null,
      });
      const entry = { companyId, operationType, month: monthToDate(index), value, score };
      for (const h of HORIZONS) {
        entry[`return${h}`] = returnBetween(ticker, index + 1, h, grid, splits);
        entry[`market${h}`] = entry[`return${h}`] == null ? null : marketReturn(index + 1, h);
      }
      cases.push(entry);
      past.push(value);
    }
  }
  return cases;
}

// Refaz a tabela inteira: são poucos milhares de linhas e um preço
// corrigido pode mudar casos antigos.
async function rebuild() {
  const cases = await buildCases();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM insider_outcomes");
    const cols = ["companyId", "operationType", "month", "value", "score"].concat(
      ...HORIZONS.map((h) => [`return${h}`, `market${h}`])
    );
    for (let i = 0; i < cases.length; i += 500) {
      const batch = cases.slice(i, i + 500);
      const values = batch.flatMap((c) => cols.map((k) => c[k]));
      const rows = batch.map(
        (_, r) => `(${cols.map((_, c) => `$${r * cols.length + c + 1}`).join(",")})`
      );
      await client.query(
        `INSERT INTO insider_outcomes (company_id, operation_type, month, value, score,
           return_3m, market_3m, return_6m, market_6m, return_12m, market_12m)
         VALUES ${rows.join(",")}`,
        values
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return `${cases.length} casos`;
}

function summarizeRows(rows) {
  return HORIZONS.map((h) => {
    const valid = rows.filter((r) => r[`return_${h}m`] != null && r[`market_${h}m`] != null);
    const returns = valid.map((r) => Number(r[`return_${h}m`]));
    const excess = valid.map((r) => Number(r[`return_${h}m`]) - Number(r[`market_${h}m`]));
    return {
      months: h,
      cases: valid.length,
      medianReturn: medianOf(returns),
      medianMarket: medianOf(valid.map((r) => Number(r[`market_${h}m`]))),
      beatMarket: valid.length ? (excess.filter((e) => e > 0).length / valid.length) * 100 : null,
    };
  });
}

async function getCompanyOutcomes(companyId) {
  const { rows } = await pool.query(
    "SELECT * FROM insider_outcomes WHERE company_id = $1 ORDER BY month DESC",
    [companyId]
  );
  const side = (op) => {
    const mine = rows.filter((r) => r.operation_type === op);
    const horizons = summarizeRows(mine);
    return {
      horizons,
      enough: horizons.some((h) => h.cases >= MIN_CASES),
      recent: mine.slice(0, 6).map((r) => ({
        month: r.month,
        value: Number(r.value),
        score: r.score,
        return3: r.return_3m == null ? null : Number(r.return_3m),
        return6: r.return_6m == null ? null : Number(r.return_6m),
        return12: r.return_12m == null ? null : Number(r.return_12m),
      })),
    };
  };
  return { available: rows.length > 0, minCases: MIN_CASES, buy: side("buy"), sell: side("sell") };
}

const SCORE_BANDS = [
  { key: "baixa", label: "Nota até 29", min: 0, max: 29 },
  { key: "moderada", label: "Nota 30 a 54", min: 30, max: 54 },
  { key: "alta", label: "Nota 55 ou mais", min: 55, max: 100 },
];

async function getGeneralOutcomes() {
  const { rows } = await pool.query("SELECT * FROM insider_outcomes");
  const side = (op) => {
    const mine = rows.filter((r) => r.operation_type === op);
    return {
      horizons: summarizeRows(mine),
      byScore: SCORE_BANDS.map((b) => ({
        key: b.key,
        label: b.label,
        horizons: summarizeRows(mine.filter((r) => r.score >= b.min && r.score <= b.max)),
      })),
    };
  };
  const months = rows.map((r) => new Date(r.month).getTime());
  return {
    available: rows.length > 0,
    from: months.length ? new Date(months.reduce((a, b) => Math.min(a, b))) : null,
    minCases: MIN_CASES,
    buy: side("buy"),
    sell: side("sell"),
  };
}

module.exports = { rebuild, getCompanyOutcomes, getGeneralOutcomes, isSplit, summarizeRows, MIN_CASES };
