// Números do jeito brasileiro, iguais aos do app: "R$ 2,3 bi", "0,003%".
function formatNumber(value, decimals = 0) {
  return Number(value).toLocaleString("pt-BR", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

const UNITS = [
  [1e12, "tri", 1],
  [1e9, "bi", 1],
  [1e6, "mi", 1],
  [1e3, "mil", 0],
];

function formatCompactBRL(value) {
  const abs = Math.abs(Number(value) || 0);
  const sign = value < 0 ? "-" : "";
  for (let i = 0; i < UNITS.length; i++) {
    const [size, suffix, decimals] = UNITS[i];
    const factor = 10 ** decimals;
    // Arredonda antes de escolher a unidade: 999.999 é "R$ 1,0 mi", não "R$ 1.000 mil".
    if (Math.round((abs / size) * factor) / factor >= 1) {
      return `${sign}R$ ${formatNumber(abs / size, decimals)} ${suffix}`;
    }
  }
  return `${sign}R$ ${formatNumber(abs)}`;
}

// Proporções minúsculas não viram "0,00%": abaixo de 0,001% diz isso.
function formatPercent(value, decimals = 2) {
  const abs = Math.abs(value);
  if (abs > 0 && abs < 0.001) return "menos de 0,001%";
  if (abs > 0 && abs < 0.1 && decimals < 3) return `${formatNumber(value, 3)}%`;
  return `${formatNumber(value, decimals)}%`;
}

// Datas do banco são dias de calendário à meia-noite UTC.
function formatDate(value, options = {}) {
  if (!value) return "";
  return new Date(value).toLocaleDateString("pt-BR", { timeZone: "UTC", ...options });
}

function formatDayMonth(value) {
  return formatDate(value, { day: "2-digit", month: "2-digit" });
}

const ROLE_LABELS = {
  "Diretor ou Vinculado": "Diretoria",
  "Conselho de Administração ou Vinculado": "Conselho de Administração",
  "Conselho Fiscal ou Vinculado": "Conselho Fiscal",
  "Controlador ou Vinculado": "Acionista controlador",
  "Órgão Estatutário ou Vinculado": "Outros órgãos estatutários",
};

function roleLabel(raw) {
  return ROLE_LABELS[raw] || raw || "Cargo não informado";
}

function joinList(items) {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;
}

module.exports = {
  formatNumber,
  formatCompactBRL,
  formatPercent,
  formatDate,
  formatDayMonth,
  roleLabel,
  joinList,
};
