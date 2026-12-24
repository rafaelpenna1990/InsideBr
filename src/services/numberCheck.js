/**
 * Trava dos números: todo número do resumo precisa existir no documento.
 * Aceita a forma abreviada ("R$ 1,3 milhão" pra 1.284.500,00) se bater no
 * arredondamento mostrado.
 */
const SCALES = [
  [/^\s*(?:de\s+)?(?:trilh(?:ão|ões)|tri\b)/i, 1e12],
  [/^\s*(?:de\s+)?(?:bilh(?:ão|ões)|bi\b)/i, 1e9],
  [/^\s*(?:de\s+)?(?:milh(?:ão|ões)|mi\b|mm\b)/i, 1e6],
  [/^\s*mil\b/i, 1e3],
];
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

// "1.234,56" -> 1234.56 ; "12.5" (raro) -> 12.5
function toNumber(text) {
  if (text.includes(",")) return Number(text.replace(/\./g, "").replace(",", "."));
  if (/^\d{1,3}(\.\d{3})+$/.test(text)) return Number(text.replace(/\./g, ""));
  return Number(text);
}

function extractNumbers(text) {
  const found = [];
  for (const m of String(text).matchAll(/\d+(?:\.\d+)*(?:,\d+)?/g)) {
    const base = toNumber(m[0]);
    if (!Number.isFinite(base)) continue;
    const rest = text.slice(m.index + m[0].length);
    const scale = (SCALES.find(([re]) => re.test(rest)) || [null, 1])[1];
    const decimals = m[0].includes(",") ? m[0].split(",")[1].length : 0;
    // Metade da última casa mostrada: "1,3 milhão" aceita de 1,25 a 1,35.
    found.push({ text: m[0], value: base * scale, tolerance: scale > 1 ? (scale / 10 ** decimals) * 0.5 : 0 });
  }
  return found;
}

// Devolve os números do resumo que não estão no documento.
function missingNumbers(summary, documentText) {
  const values = new Set(extractNumbers(documentText).map((n) => n.value));
  const lower = documentText.toLowerCase();
  MONTHS.forEach((name, i) => lower.includes(name) && values.add(i + 1)); // 18/12 vs "18 de dezembro"
  const list = [...values];
  return extractNumbers(summary)
    .filter((n) => !values.has(n.value) && !list.some((v) => Math.abs(v - n.value) <= n.tolerance * 1.0001))
    .map((n) => n.text);
}

module.exports = { missingNumbers, extractNumbers };
