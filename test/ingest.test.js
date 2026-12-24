const test = require("node:test");
const assert = require("node:assert");
const { yearsToIngest, ingestYears, runSteps } = require("../src/ingest/runAll");
const { weekdaysAfter, isStockQuote } = require("../src/ingest/fetchCotahist");

const jan = new Date("2027-01-04T09:00:00Z");
const dec = new Date("2026-12-28T09:00:00Z");

test("janeiro a março releem o ano anterior", () => {
  assert.deepEqual(yearsToIngest(jan), [2026, 2027]);
  assert.deepEqual(yearsToIngest(new Date("2027-04-05T09:00:00Z")), [2027]);
  assert.deepEqual(yearsToIngest(dec), [2026]);
});

test("arquivo do ano novo ausente em janeiro não derruba a rodada", async () => {
  const done = [];
  const note = await ingestYears(async (y) => {
    if (y === 2027) throw new Error("Falha ao baixar x — status 404");
    done.push(y);
  }, jan);
  assert.deepEqual(done, [2026]);
  assert.match(note, /2027/);
});

test("404 fora do começo do ano, ou outro erro em janeiro, é falha", async () => {
  await assert.rejects(ingestYears(async () => { throw new Error("status 404"); }, dec));
  await assert.rejects(ingestYears(async () => { throw new Error("status 500"); }, jan));
});

test("uma etapa que falha não impede as seguintes", async () => {
  const r = await runSteps([
    { name: "a", critical: true, run: async () => { throw new Error("x"); } },
    { name: "b", run: async () => "ok" },
  ]);
  assert.deepEqual(r.map((s) => s.ok), [false, true]);
});

test("dias úteis que faltam, pulando fim de semana", () => {
  assert.deepEqual(weekdaysAfter("2026-12-17", "2026-12-21"), ["2026-12-18", "2026-12-21"]);
  assert.deepEqual(weekdaysAfter("2026-12-18", "2026-12-20"), []);
});

test("cotações: aceita empresa em recuperação, recusa fracionário e opção", () => {
  const line = (bdi, market) => `0120261223${bdi}${"BOBR4".padEnd(12)}${market}`;
  assert.equal(isStockQuote(line("02", "010")), true);
  assert.equal(isStockQuote(line("08", "010")), true);
  assert.equal(isStockQuote(line("96", "020")), false);
  assert.equal(isStockQuote(line("78", "070")), false);
});

test("código antigo vira o atual; os outros ficam como estão", () => {
  const { currentTicker } = require("../src/db/tickerOverrides");
  assert.equal(currentTicker("EMBR3"), "EMBJ3");
  assert.equal(currentTicker("PETR4"), "PETR4");
});

test("balanço: linhas certas, e valores em milhares viram reais", () => {
  const { summarize, toReais } = require("../src/utils/financials");
  const dre = (account_code, account_description, value) => ({ statement_type: "DRE", account_code, account_description, value });
  const r = summarize([
    dre("3.04", "Despesas/Receitas Operacionais", "-37"),
    dre("3.01", "Receita de Venda de Bens e/ou Serviços", "270"),
    dre("3.10", "Resultado Líquido de Operações Descontinuadas", "0"),
    dre("3.11", "Lucro/Prejuízo Consolidado do Período", "23"),
    dre("3.11.01", "Atribuído a Sócios da Empresa Controladora", "22"),
  ]);
  assert.equal(r.revenue, 270);
  assert.equal(r.netIncome, 23);
  assert.equal(toReais(2.5, "MIL"), 2500);
  assert.equal(toReais(2.5, "UNIDADE"), 2.5);
});
