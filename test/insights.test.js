const test = require("node:test");
const assert = require("node:assert");
const { computeScore } = require("../src/services/score");
const { buildConclusion } = require("../src/services/insights");
const { isSplit, summarizeRows } = require("../src/services/outcomes");
const { messagesForWatchlist } = require("../src/services/notifications");
const { isPushEndpoint, cleanTickers } = require("../src/services/webPush");
const { missingNumbers } = require("../src/services/numberCheck");
const { operationTypeFor } = require("../src/ingest/fetchVlmo");
const { formatCompactBRL, formatPercent } = require("../src/utils/format");

const nbsp = (s) => s.replace(/\u00a0/g, " ");
const tx = (value, quantity, date = "2026-11-26", roleCategory = "Diretor ou Vinculado") => ({
  value, quantity, date, roleCategory,
});

test("sem negociação a nota é zero", () => {
  const s = computeScore({ recentTx: [], historicalMonthly: [1, 2, 3], freeFloatShares: 1e9 });
  assert.equal(s.score, 0);
  assert.equal(s.relevance, "Sem negociação");
});

test("valor irrisório pra empresa fica em baixa, mesmo muito acima do histórico (caso Bradesco)", () => {
  const recentTx = [tx(1887306, 127452, "2026-11-09"), tx(1292000, 85000, "2026-11-26", "Conselho de Administração ou Vinculado")];
  const s = computeScore({ recentTx, historicalMonthly: [570000, 570000, 570000], freeFloatShares: 6_565_000_000 });
  assert.ok(s.immaterial);
  assert.ok(s.score > 0 && s.score < 30, `nota ${s.score}`);
  assert.match(s.explanation, /pequeno para o tamanho/);
});

test("compra grande e rara passa de moderada", () => {
  const recentTx = [tx(10e6, 200000), tx(10e6, 200000, "2026-11-27", "Conselho de Administração ou Vinculado")];
  const s = computeScore({ recentTx, historicalMonthly: [1e6, 1e6, 1e6], freeFloatShares: 1e9 });
  assert.ok(s.score >= 55, `nota ${s.score}`);
});

test("conclusão responde se há algo estranho", () => {
  const quiet = computeScore({ recentTx: [], historicalMonthly: [], freeFloatShares: null });
  const tradesThrough = "2026-11-30T00:00:00.000Z";
  const calm = buildConclusion({ scores: { buy: quiet, sell: quiet }, tradesThrough });
  assert.equal(calm.title, "Nada fora do comum");
  assert.match(calm.reasons[0], /09\/11 e 30\/11/);
  const sold = buildConclusion({
    scores: { buy: quiet, sell: quiet }, tradesThrough, attention: { multiplier: 3.2, netValue: -5e6 },
  });
  assert.equal(sold.level, "medio");
  assert.match(nbsp(sold.reasons[0]), /R\$ 5,0 mi/);
});

test("negociação com ação de outra empresa do grupo não conta", () => {
  assert.equal(operationTypeFor({ Tipo_Empresa: "Controladora", Tipo_Operacao: "Crédito" }), "outra");
  assert.equal(operationTypeFor({ Tipo_Empresa: "Companhia", Tipo_Operacao: "Crédito" }), "buy");
  assert.equal(operationTypeFor({ Tipo_Empresa: "", Tipo_Operacao: "Débito" }), "sell");
});

test("desdobramento é diferente de queda real", () => {
  assert.ok(isSplit(100, 50.8)); // 1:2
  assert.ok(isSplit(1.2, 12.1)); // grupamento 10:1
  assert.ok(!isSplit(12, 2.72)); // Americanas, jan/2023
  assert.ok(!isSplit(100, 97));
});

test("resumo do depois compara com a bolsa", () => {
  const [h3] = summarizeRows([
    { return_3m: 10, market_3m: 2 }, { return_3m: -4, market_3m: 1 }, { return_3m: null, market_3m: 5 },
  ]);
  assert.equal(h3.cases, 2);
  assert.equal(h3.medianReturn, 3);
  assert.equal(h3.beatMarket, 50);
});

test("avisos respeitam preferências e juntam quando são muitos", () => {
  const change = () => ({ txCount: 0, eventCount: 1, rolesChanged: new Set() });
  const changes = new Map(["PETR4", "VALE3", "ITUB4", "BBDC4"].map((t) => [t, change()]));
  assert.equal(messagesForWatchlist(["PETR4", "ABEV3"], {}, changes).length, 1);
  assert.equal(messagesForWatchlist(["PETR4"], { newEvent: false }, changes).length, 0);
  assert.equal(messagesForWatchlist([...changes.keys()], {}, changes).length, 1);
});

test("só aceita endereço de serviço de push conhecido", () => {
  assert.ok(isPushEndpoint("https://web.push.apple.com/QGuQyavXutnMH"));
  assert.ok(!isPushEndpoint("https://web.push.apple.com.evil.com/x"));
  assert.ok(!isPushEndpoint("http://169.254.169.254/latest"));
  assert.deepEqual(cleanTickers(["PETR4", "PETR4", "x'; DROP", 3]), ["PETR4"]);
});

test("número que não está no documento é barrado", () => {
  const doc = "Em 18 de dezembro de 2026, a Companhia vendeu ativos por R$ 1.284.500,00, equivalentes a 12,5% do capital. Prazo de 30 dias.";
  assert.deepEqual(missingNumbers("Vendeu por R$ 1.284.500,00 (12,5%) em 18/12/2026.", doc), []);
  assert.deepEqual(missingNumbers("Vendeu por cerca de R$ 1,3 milhão.", doc), []);
  assert.deepEqual(missingNumbers("Vendeu por R$ 1,4 milhão, 13% do capital.", doc), ["1,4", "13"]);
  assert.deepEqual(missingNumbers("São R$ 500 milhões.", "valor de R$ 500.000.000,00"), []);
  assert.deepEqual(missingNumbers("São R$ 500 mil.", "valor de R$ 500.000.000,00"), ["500"]);
});

test("valores em português", () => {
  assert.equal(formatCompactBRL(2.33e12), "R$ 2,3 tri");
  assert.equal(formatCompactBRL(999_999), "R$ 1,0 mi");
  assert.equal(formatCompactBRL(-25_770), "-R$ 26 mil");
  assert.equal(formatPercent(0.0032), "0,003%");
});
