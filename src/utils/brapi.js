// Lista de ações da B3 com a cotação do momento. É pública: o token (opcional)
// só aumenta o limite de consultas.
async function fetchQuoteList() {
  const token = process.env.BRAPI_TOKEN ? `&token=${process.env.BRAPI_TOKEN}` : "";
  const stocks = [];
  for (let page = 1; page <= 20; page++) {
    const response = await fetch(`https://brapi.dev/api/quote/list?type=stock&limit=2500&page=${page}${token}`);
    if (!response.ok) throw new Error(`Falha na brapi (${response.status})`);
    const json = await response.json();
    stocks.push(...(json.stocks || []));
    if (!json.hasNextPage) break;
  }
  return { stocks };
}

module.exports = { fetchQuoteList };
