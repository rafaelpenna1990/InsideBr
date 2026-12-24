// Escolhe as linhas de destaque do balanço (DFP). Os códigos de conta mudam
// entre banco, seguradora e empresa comum, então a busca é pelo rótulo.

// Entre as linhas que batem, vale a de nível mais alto (código mais curto) e,
// no mesmo nível, a primeira: 3.01 "Receita de Venda" antes de
// 3.04 "Despesas/Receitas Operacionais".
function findTopLine(rows, statementType, pattern) {
  const found = rows
    .filter((r) => r.statement_type === statementType && pattern.test(r.account_description || ""))
    .sort(
      (a, b) =>
        a.account_code.length - b.account_code.length ||
        a.account_code.localeCompare(b.account_code)
    );
  return found.length === 0 || found[0].value == null ? null : Number(found[0].value);
}

function summarize(rows) {
  return {
    // Holdings informam receita zero à CVM (o lucro vem das participadas):
    // sem receita própria, melhor não mostrar a linha do que mostrar "R$ 0".
    revenue: findTopLine(rows, "DRE", /receita/i) || null,
    // "Lucro/Prejuízo Consolidado do Período". Procurar por "resultado
    // líquido" pegava "Operações Descontinuadas", que quase sempre é zero.
    netIncome: findTopLine(rows, "DRE", /^(lucro|preju[ií]zo).*do per[ií]odo/i),
    totalAssets: findTopLine(rows, "BPA", /ativo total/i),
    equity: findTopLine(rows, "BPP", /patrim[oô]nio l[ií]quido/i),
  };
}

// A CVM informa quase todos os valores em milhares (ESCALA_MOEDA = MIL).
function toReais(value, scale) {
  if (value == null) return null;
  return /^mil$/i.test((scale || "").trim()) ? value * 1000 : value;
}

module.exports = { summarize, toReais };
