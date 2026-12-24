/**
 * Páginas públicas por ação (/acao/PETR4): HTML pronto do servidor, pra
 * aparecer no Google e abrir com prévia no WhatsApp. O app continua em /app.
 */
const pool = require("../db/pool");
const { getConclusion, getDataDates, NOT_CONTROLLER } = require("../services/insights");
const { getCompanyOutcomes } = require("../services/outcomes");
const { currentTicker } = require("../db/tickerOverrides");
const { summarize } = require("../utils/financials");
const { formatCompactBRL, formatDate, formatNumber, formatPercent, roleLabel } = require("../utils/format");

const BASE_URL = (process.env.PUBLIC_URL || "https://insidebr-production.up.railway.app").replace(/\/$/, "");

const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const safeUrl = (url) => (/^https?:\/\//.test(url || "") ? url : null);

const CSS = `
*{box-sizing:border-box}
body{margin:0;background:#010815;color:#d6dbd6;font:16px/1.55 -apple-system,Segoe UI,Roboto,Arial,sans-serif}
main,header,footer{max-width:720px;margin:0 auto;padding:0 20px}
header{display:flex;align-items:center;justify-content:space-between;padding-top:16px;padding-bottom:16px}
header a{color:#f4f7f5;text-decoration:none;font-weight:800;font-size:18px}
h1{color:#f4f7f5;font-size:28px;line-height:1.2;margin:16px 0 4px}
h2{color:#f4f7f5;font-size:19px;margin:36px 0 10px}
a{color:#0fd08c}
.sub{color:#9fada7;margin:0}
.box{background:#0d1b26;border-left:4px solid #08b77a;border-radius:8px;padding:16px;margin:20px 0}
.box.medio{border-color:#ffc928}.box.alto{border-color:#ff6674}
.box strong{color:#f4f7f5;font-size:19px;display:block;margin-bottom:4px}
.box p{margin:4px 0}
.btn{display:inline-block;background:#08b77a;color:#010815;font-weight:700;text-decoration:none;padding:11px 18px;border-radius:8px}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th{color:#9fada7;font-size:14px;font-weight:600;text-align:left}
th,td{padding:9px 12px 9px 0;border-bottom:1px solid #16283a;vertical-align:top}
td.n,th.n{text-align:right;padding-right:0;white-space:nowrap}
.buy{color:#0fd08c;font-weight:700}.sell{color:#ff7d89;font-weight:700}
.note{color:#9fada7;font-size:14px}
ul.plain{list-style:none;padding:0;margin:0}
ul.plain li{padding:12px 0;border-bottom:1px solid #16283a}
ul.stocks{columns:2;padding:0;list-style:none}ul.stocks li{padding:5px 0;break-inside:avoid}
footer{margin-top:44px;padding-top:18px;padding-bottom:44px;border-top:1px solid #16283a;color:#9fada7;font-size:14px}
@media(max-width:480px){ul.stocks{columns:1}td{font-size:15px}th,td{padding-right:9px}}
`;

function layout({ title, description, path, body, noindex }) {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${BASE_URL}${path}">`}
<meta property="og:type" content="website">
<meta property="og:site_name" content="InsideBR">
<meta property="og:locale" content="pt_BR">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${BASE_URL}${path}">
<meta property="og:image" content="${BASE_URL}/app/icon-512.png">
<meta name="twitter:card" content="summary">
<meta name="theme-color" content="#010815">
<link rel="icon" href="/app/icon-192.png">
<style>${CSS}</style>
</head>
<body>
<header><a href="/acoes">InsideBR</a><a class="btn" style="font-size:15px;color:#010815" href="/app/">Abrir o app</a></header>
<main>${body}</main>
<footer>
<p>Dados públicos da CVM e da B3. Mostramos o que os insiders declararam, sem prever preço. Isto não é recomendação de investimento.</p>
<p><a href="/acoes">Todas as ações</a> · <a href="/privacy">Privacidade</a></p>
</footer>
</body>
</html>`;
}

function outcomesSection(outcomes) {
  const parts = [["buy", "compras"], ["sell", "vendas"]].flatMap(([side, noun]) => {
    const h = outcomes[side].horizons.find((x) => x.months === 6);
    if (h.cases < outcomes.minCases) return [];
    return [
      `<li>Seis meses depois das <strong>${noun}</strong>, a ação variou ${formatPercent(h.medianReturn, 1)} no caso típico, contra ${formatPercent(h.medianMarket, 1)} da bolsa (${h.cases} casos). Ela foi melhor que a bolsa em ${formatNumber(h.beatMarket)}% das vezes.</li>`,
    ];
  });
  if (parts.length === 0) return "";
  return `<h2>O que aconteceu depois</h2><ul class="plain">${parts.join("")}</ul>
<p class="note">Cada caso é um mês com negociação, contado a partir do dia 15 do mês seguinte. Bolsa é a variação do meio entre todas as ações. Não inclui dividendos. O passado não garante o futuro.</p>`;
}

async function renderCompany(ticker) {
  const { rows } = await pool.query(
    `SELECT id, name, ticker FROM companies c WHERE ticker = $1
       AND EXISTS (SELECT 1 FROM transactions t WHERE t.company_id = c.id) LIMIT 1`,
    [ticker]
  );
  if (rows.length === 0) return null;
  const company = rows[0];

  const [conclusion, trades, events, statements, outcomes] = await Promise.all([
    getConclusion(company.id),
    pool.query(
      `SELECT transaction_date, operation_type, role_category, SUM(total_value) AS value
       FROM transactions
       WHERE company_id = $1 AND operation_type IN ('buy','sell') AND ${NOT_CONTROLLER}
       GROUP BY 1, 2, 3 ORDER BY 1 DESC NULLS LAST, 4 DESC NULLS LAST LIMIT 10`,
      [company.id]
    ),
    pool.query(
      `SELECT subject, filed_date, document_url, explanation FROM corporate_events
       WHERE company_id = $1 ORDER BY filed_date DESC NULLS LAST, id DESC LIMIT 5`,
      [company.id]
    ),
    pool.query(
      `SELECT statement_type, reference_date, account_code, account_description, value
       FROM financial_statements WHERE company_id = $1
         AND reference_date = (SELECT MAX(reference_date) FROM financial_statements WHERE company_id = $1)`,
      [company.id]
    ),
    getCompanyOutcomes(company.id),
  ]);

  const path = `/acao/${company.ticker}`;
  const title = `${company.ticker}: compras e vendas de insiders | InsideBR`;
  const description = `${conclusion.title}. ${conclusion.reasons[0] || ""}`.trim();

  const tradeRows = trades.rows
    .map(
      (t) => `<tr><td>${formatDate(t.transaction_date, { day: "2-digit", month: "2-digit", year: "2-digit" })}</td>
<td class="${t.operation_type}">${t.operation_type === "buy" ? "Compra" : "Venda"}</td>
<td>${esc(roleLabel(t.role_category))}</td>
<td class="n">${Number(t.value) > 0 ? formatCompactBRL(Number(t.value)) : "Não informado"}</td></tr>`
    )
    .join("");

  const eventRows = events.rows
    .map((e) => {
      const url = safeUrl(e.document_url);
      const explained = e.explanation
        ? `<br>${e.explanation.split("\n").map(esc).join("<br>")}<br><span class="note">Resumo feito por IA. Confira no documento.</span>`
        : "";
      return `<li><span class="note">${formatDate(e.filed_date)}</span><br><strong>${esc(e.subject)}</strong>${explained}${
        url ? `<br><a href="${esc(url)}" rel="nofollow noopener">Ver documento na CVM</a>` : ""
      }</li>`;
    })
    .join("");

  const fin = statements.rows.length ? summarize(statements.rows) : null;
  const finRows = fin
    ? [["Receita", fin.revenue], ["Lucro líquido", fin.netIncome], ["Ativo total", fin.totalAssets], ["Patrimônio líquido", fin.equity]]
        .filter(([, v]) => v != null)
        .map(([label, v]) => `<tr><td>${label}</td><td class="n">${formatCompactBRL(v)}</td></tr>`)
        .join("")
    : "";

  const body = `
<h1>${esc(company.ticker)}: compras e vendas de insiders</h1>
<p class="sub">${esc(company.name)}</p>
<div class="box ${conclusion.level}"><strong>${esc(conclusion.title)}</strong>${conclusion.reasons
    .map((r) => `<p>${esc(r)}</p>`)
    .join("")}</div>
<p><a class="btn" href="/app/?empresa=${esc(company.ticker)}">Ver no app e seguir ${esc(company.ticker)}</a></p>
<h2>Últimas negociações declaradas</h2>
${
  tradeRows
    ? `<div class="scroll"><table><tr><th>Data</th><th>Tipo</th><th>Quem</th><th class="n">Valor</th></tr>${tradeRows}</table></div>`
    : "<p>Nenhuma compra ou venda declarada por diretores ou conselheiros.</p>"
}
<p class="note">Negociações até ${formatDate(conclusion.tradesThrough)}. As empresas enviam as de cada mês à CVM no mês seguinte. Não inclui o acionista controlador.</p>
${outcomesSection(outcomes)}
${eventRows ? `<h2>Fatos relevantes recentes</h2><ul class="plain">${eventRows}</ul>` : ""}
${finRows ? `<h2>Balanço de ${new Date(statements.rows[0].reference_date).getUTCFullYear()}</h2><table>${finRows}</table>` : ""}`;

  return layout({ title, description, path, body });
}

async function listCompanies() {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (c.ticker) c.ticker, c.name FROM companies c
     WHERE c.ticker IS NOT NULL
       AND EXISTS (SELECT 1 FROM transactions t WHERE t.company_id = c.id AND t.operation_type IN ('buy','sell'))
     ORDER BY c.ticker`
  );
  return rows;
}

function register(app) {
  const cache = new Map();
  const TTL = 30 * 60 * 1000;
  // Guarda só página que deu certo. O número de ações limita o tamanho.
  async function cached(key, build) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL) return hit.html;
    const html = await build();
    if (html) cache.set(key, { html, at: Date.now() });
    return html;
  }

  const handle = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      console.error("[páginas]", err.message);
      res.status(500).set("Cache-Control", "no-store").type("html").send(
        layout({
          title: "Página fora do ar | InsideBR", description: "Tente de novo em instantes.", path: "/acoes", noindex: true,
          body: "<h1>Não deu para abrir agora</h1><p>Tente de novo em instantes.</p>",
        })
      );
    }
  };

  app.get("/acao/:ticker", handle(async (req, res) => {
    const asked = req.params.ticker;
    const ticker = currentTicker(asked.toUpperCase());
    if (/^[A-Z0-9]{4,8}$/.test(ticker) && ticker !== asked) return res.redirect(301, `/acao/${ticker}`);
    const html = /^[A-Z0-9]{4,8}$/.test(ticker) ? await cached(ticker, () => renderCompany(ticker)) : null;
    if (!html) {
      return res.status(404).type("html").send(
        layout({
          title: "Ação não encontrada | InsideBR", description: "Veja a lista de ações.", path: "/acoes", noindex: true,
          body: '<h1>Ação não encontrada</h1><p>Não temos negociações de insiders com esse código. <a href="/acoes">Veja a lista de ações</a>.</p>',
        })
      );
    }
    res.set("Cache-Control", "public, max-age=600").type("html").send(html);
  }));

  app.get("/acoes", handle(async (req, res) => {
    const html = await cached("/acoes", async () => {
      const [companies, dates] = await Promise.all([listCompanies(), getDataDates()]);
      return layout({
        title: "Compras e vendas de insiders na B3, por ação | InsideBR",
        description: `Veja o que diretores e conselheiros de ${companies.length} empresas da B3 compraram e venderam, com dados da CVM.`,
        path: "/acoes",
        body: `<h1>Compras e vendas de insiders, por ação</h1>
<p class="sub">${companies.length} empresas. Negociações até ${formatDate(dates.tradesThrough)}.</p>
<ul class="stocks">${companies
          .map((c) => `<li><a href="/acao/${esc(c.ticker)}">${esc(c.ticker)}</a> <span class="note">${esc(c.name)}</span></li>`)
          .join("")}</ul>`,
      });
    });
    res.set("Cache-Control", "public, max-age=600").type("html").send(html);
  }));

  app.get("/sitemap.xml", handle(async (req, res) => {
    const companies = await listCompanies();
    const urls = ["/acoes", ...companies.map((c) => `/acao/${c.ticker}`)];
    res.type("application/xml").send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls
        .map((u) => `<url><loc>${BASE_URL}${esc(u)}</loc></url>`)
        .join("")}</urlset>`
    );
  }));

  app.get("/robots.txt", (req, res) => {
    res.type("text/plain").send(`User-agent: *\nDisallow: /api/\nSitemap: ${BASE_URL}/sitemap.xml\n`);
  });
}

module.exports = { register, renderCompany };
