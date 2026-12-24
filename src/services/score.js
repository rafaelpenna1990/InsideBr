/**
 * SCORE DE ATIVIDADE (0-100): o quanto as negociações dos insiders de uma
 * empresa fogem do normal. Mede ATIVIDADE, nunca previsão de preço.
 *
 *  1. Tamanho (40)       — % das ações em circulação (1% = máximo) ou valor
 *                          (R$ 20 mi = máximo), o que for maior.
 *  2. Cargos (25)        — quantas categorias negociaram. A CVM não informa
 *                          nome, então não é contagem de pessoas.
 *  3. Concentração (15)  — várias operações em poucos dias.
 *  4. Histórico (20)     — vs. a mediana dos meses com negociação da empresa.
 *
 * Duas regras valem acima dos pontos:
 *  - sem negociação no período, a nota é 0;
 *  - valor pequeno demais pra empresa trava a nota em "baixa", por mais
 *    cargos ou repetições que tenha.
 */
const { formatCompactBRL, formatNumber, formatPercent, roleLabel, joinList } = require("../utils/format");

const WINDOW_DAYS = 21;
const MAX_WHEN_IMMATERIAL = 29; // logo abaixo de "moderada"

function relevanceFor(score) {
  if (score >= 75) return "Relevância muito alta";
  if (score >= 55) return "Alta relevância";
  if (score >= 30) return "Relevância moderada";
  if (score > 0) return "Baixa relevância";
  return "Sem negociação";
}

function median(values) {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
}

function isImmaterial(value, percentOfFloat) {
  if (percentOfFloat == null) return value < 100_000;
  return (
    (percentOfFloat < 0.01 && value < 5_000_000) || (percentOfFloat < 0.1 && value < 100_000)
  );
}

function computeScore({ recentTx, historicalMonthly, windowDays = WINDOW_DAYS, freeFloatShares }) {
  const txCount = recentTx.length;
  const recentValue = recentTx.reduce((sum, t) => sum + t.value, 0);
  const recentShares = recentTx.reduce((sum, t) => sum + (t.quantity || 0), 0);
  const roles = [...new Set(recentTx.map((t) => t.roleCategory).filter(Boolean))];
  const missingValue = recentTx.filter((t) => !(t.value > 0)).length;
  const hasHistory = historicalMonthly.length >= 3;
  const typicalMonth = median(historicalMonthly);

  if (txCount === 0) {
    return {
      score: 0,
      relevance: relevanceFor(0),
      breakdown: [],
      explanation:
        "Nenhuma negociação declarada nesse período, então não há o que medir. Isso não é bom nem ruim.",
      hasRecentActivity: false,
      historySufficient: hasHistory,
      immaterial: false,
      distinctRoles: 0,
      roles: [],
      recentValue: 0,
      percentOfFloat: null,
      multiplier: null,
    };
  }

  const percentOfFloat =
    freeFloatShares > 0 && recentShares > 0 ? (recentShares / freeFloatShares) * 100 : null;
  const sizeRatio = Math.min(Math.max(percentOfFloat || 0, recentValue / 20_000_000), 1);
  const p1 = sizeRatio * 40;

  const p2 = Math.min(roles.length / 4, 1) * 25;

  let p3 = 0;
  let concentrationDetail = "Só uma operação no período.";
  if (txCount >= 2) {
    const dates = recentTx.map((t) => new Date(t.date).getTime());
    const spanDays = Math.round((Math.max(...dates) - Math.min(...dates)) / 86400000);
    p3 = (1 - Math.min(spanDays / windowDays, 1)) * 15;
    concentrationDetail =
      spanDays === 0
        ? `${txCount} operações no mesmo dia.`
        : `${txCount} operações ao longo de ${spanDays} ${spanDays === 1 ? "dia" : "dias"}.`;
  }

  const multiplier = hasHistory && typicalMonth > 0 ? recentValue / typicalMonth : null;
  const p4 = multiplier == null ? 0 : Math.min(multiplier / 5, 1) * 20;

  const immaterial = isImmaterial(recentValue, percentOfFloat);
  const points = Math.round(p1 + p2 + p3 + p4);
  const score = Math.max(1, immaterial ? Math.min(points, MAX_WHEN_IMMATERIAL) : points);
  const relevance = relevanceFor(score);

  const breakdown = [
    {
      key: "valor",
      label: "Tamanho",
      points: Math.round(p1),
      max: 40,
      detail:
        percentOfFloat != null
          ? `${formatCompactBRL(recentValue)}, ou ${formatPercent(percentOfFloat)} das ações em circulação.`
          : `${formatCompactBRL(recentValue)}. A CVM não tem o total de ações em circulação dessa empresa.`,
    },
    {
      key: "cargos",
      label: "Cargos envolvidos",
      points: Math.round(p2),
      max: 25,
      detail: `${joinList(roles.map(roleLabel)) || "Não informado"}. A CVM informa a categoria, não o nome.`,
    },
    {
      key: "concentracao",
      label: "Concentração no tempo",
      points: Math.round(p3),
      max: 15,
      detail: concentrationDetail,
    },
    {
      key: "historico",
      label: "Comparação com o histórico",
      points: Math.round(p4),
      max: 20,
      detail:
        multiplier == null
          ? "Menos de 3 meses de histórico, então não pontua."
          : `${formatNumber(multiplier, 1)} vezes o mês típico dessa empresa (${formatCompactBRL(typicalMonth)}).`,
    },
  ];

  const who = joinList(roles.map(roleLabel)) || "Insiders";
  const size =
    percentOfFloat != null
      ? `${formatCompactBRL(recentValue)} (${formatPercent(percentOfFloat)} das ações em circulação)`
      : formatCompactBRL(recentValue);
  const sentences = [`${who}: ${size} em até ${windowDays} dias.`];
  if (multiplier != null) {
    sentences.push(
      multiplier >= 1.5
        ? `É ${formatNumber(multiplier, 1)} vezes o mês típico dessa empresa.`
        : "Está dentro do ritmo normal dessa empresa."
    );
  }
  if (immaterial) {
    sentences.push("Mesmo assim, o valor é pequeno para o tamanho da empresa, por isso a nota é baixa.");
  }
  if (missingValue > 0) {
    sentences.push(`${missingValue} de ${txCount} operações vieram sem valor da CVM e não entram na conta.`);
  }

  return {
    score,
    relevance,
    breakdown,
    explanation: sentences.join(" "),
    hasRecentActivity: true,
    historySufficient: hasHistory,
    immaterial,
    distinctRoles: roles.length,
    roles,
    recentValue,
    percentOfFloat,
    multiplier,
  };
}

module.exports = { computeScore, relevanceFor, median, WINDOW_DAYS };
