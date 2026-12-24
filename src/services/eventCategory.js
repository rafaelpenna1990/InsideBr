// Categoriza um fato relevante pelo assunto. Palavra-chave simples: ajuda a
// organizar, não é garantia.
function categorizeEvent(subject) {
  const s = (subject || "").toLowerCase();
  // A CVM chama recompra de "aquisição de ações de emissão da própria
  // companhia": conferir isso ANTES de Aquisição/M&A.
  if (/recompra|emissão da própria|própria emissão|ações em tesouraria/.test(s)) return "Recompra";
  if (/aquisição|fusão|incorporação|cisão/.test(s)) return "Aquisição/M&A";
  if (/controlador|acordo de acionistas|controle/.test(s)) return "Controle";
  if (/emissão|follow-on|oferta pública|subscrição|debênture/.test(s)) return "Emissão/Dívida";
  if (/dividendo|jcp|juros sobre capital/.test(s)) return "Remuneração";
  if (/resultado|lucro|balanço/.test(s)) return "Resultado";
  return "Outro";
}

module.exports = { categorizeEvent };
