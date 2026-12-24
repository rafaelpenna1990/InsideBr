/**
 * Correções de ticker revisadas à mão. São a palavra final: rodam depois
 * do mapeamento automático em toda atualização, e o mapeamento nunca
 * mexe nas empresas listadas aqui.
 *
 * Roda sozinho com: npm run fix-tickers
 */
require("dotenv").config();
const pool = require("./pool");

// Empresas que mudaram de código na B3. Quem seguia o código antigo no
// app passa a seguir o novo.
const RENAMES = [
  { cnpj: "07.689.002/0001-89", name: "EMBRAER S.A.", from: "EMBR3", to: "EMBJ3" },
  { cnpj: "00.001.180/0001-26", name: "AXIA ENERGIA S.A.", from: "ELET3", to: "AXIA3" },
  { cnpj: "03.853.896/0001-40", name: "MARFRIG GLOBAL FOODS SA", from: "MRFG3", to: "MBRF3" },
  { cnpj: "71.673.990/0001-77", name: "NATURA COSMETICOS SA", from: "NTCO3", to: "NATU3" },
  { cnpj: "00.359.742/0001-08", name: "FICTOR ALIMENTOS S.A. - EM RECUPERAÇÃO JUDICIAL", from: "ATOM3", to: "FICT3" },
  { cnpj: "08.402.943/0001-52", name: "GUARARAPES CONFECÇÕES SA", from: "GUAR3", to: "RIAA3" },
  { cnpj: "31.553.627/0001-01", name: "GRUPO TOKY S.A. - EM RECUPERAÇÃO JUDICIAL", from: "MBLY3", to: "TOKY3" },
  { cnpj: "58.119.199/0001-51", name: "BRADSAÚDE S.A.", from: "ODPV3", to: "SAUD3" },
  { cnpj: "26.345.998/0001-50", name: "ECONOMATICA S.A.", from: "TRAD3", to: "ECOM3" },
];

// [nome na CVM (com espaços simples), ticker correto]. null = não tem ação própria na B3
// (subsidiária, capital fechado ou só emissora de dívida).
const BY_NAME = [
  // Estavam em BBAS3
  ["BANCO DO BRASIL S.A.", "BBAS3"],
  ["BCO DAYCOVAL S.A.", null],
  ["BRASIL SECURITIZADORA S/A", null],
  ["OYAMOTA DO BRASIL S/A", null],
  ["PRIVALIA BRASIL S.A.", null],
  ["KORDSA BRASIL S/A", null],
  ["BRASIL BIOFUELS S.A.", null],
  // RAIL3
  ["RUMO S.A.", "RAIL3"],
  ["RUMO MALHA SUL S.A.", null],
  ["RUMO MALHA PAULISTA S.A.", null],
  ["RUMO MALHA CENTRAL S.A.", null],
  ["RUMO MALHA OESTE S.A.", null],
  ["RUMO MALHA NORTE S.A.", null],
  // HAGA4
  ["HAGA S.A. INDÚSTRIA E COMÉRCIO", "HAGA4"],
  ["TEKNO S.A. INDÚSTRIA E COMÉRCIO", "TKNO4"],
  ["MADERO INDÚSTRIA E COMÉRCIO S.A.", null],
  // AURE3
  ["AUREN ENERGIA S.A", "AURE3"],
  ["AUREN OPERAÇÕES S.A.", null],
  ["AUREN PARTICIPAÇÕES S.A.", null],
  // CPFE3
  ["CPFL ENERGIA SA", "CPFE3"],
  ["CPFL ENERGIAS RENOVÁVEIS S.A.", null],
  ["CPFL GERAÇÃO DE ENERGIA S/A", null],
  // Demais duplicados
  ["BANCO BTG PACTUAL S/A", "BPAC11"],
  ["BTG PACTUAL COMMODITIES SERTRADING S.A.", null],
  ["COSAN S.A.", "CSAN3"],
  ["COSAN LOGÍSTICA S.A.", "RLOG3"], // código próprio até 2021
  ["SUZANO S.A.", "SUZB3"],
  ["SUZANO HOLDING S.A.", null],
  ["REVEE S.A.", "RVEE3"],
  ["REVEE MCO S.A.", null],
  ["ENERGISA MATO GROSSO-DISTRIBUIDORA DE ENERGIA S/A", "ENMT4"],
  ["ENERGISA MATO GROSSO DO SUL - DIST DE ENERGIA S.A.", null],
  ["QUALICORP CONSULTORIA E CORRETORA DE SEGUROS S.A.", "QUAL3"],
  ["ALPER CONSULTORIA E CORRETORA DE SEGUROS S.A.", "APER3"], // até 2024
  ["PRIO S.A.", "PRIO3"],
  ["PRIO FORTE S.A.", null],
  ["LOCALIZA RENT A CAR SA", "RENT3"],
  ["LETS RENT A CAR S/A", null],
  ["LAVVI EMPREENDIMENTOS IMOBILIÁRIOS S.A", "LAVV3"],
  ["INC EMPREENDIMENTOS IMOBILIÁRIOS S.A.", null],
  ["BRISANET SERVIÇOS DE TELECOMUNICAÇÕES S.A.", "BRST3"],
  ["BRISANET PARTICIPAÇÕES S.A.", "BRIT3"], // incorporada em 04/12/2024
  ["AUTOMOB PARTICIPAÇÕES S.A.", "AMOB3"],
  ["AUTOMOB S.A.", null],
  ["RAÍZEN S.A.", "RAIZ4"],
  ["RAÍZEN ENERGIA S.A.", null],
  ["JHSF PARTICIPAÇÕES SA", "JHSF3"],
  ["JHSF MALLS S.A.", null],
  ["ECORODOVIAS INFRAESTRUTURA E LOGÍSTICA S.A.", "ECOR3"],
  ["CORREDOR LOGÍSTICA E INFRAESTRUTURA S.A.", null],
  ["LIGHT S.A. - EM RECUPERAÇÃO JUDICIAL", "LIGT3"],
  ["LIGHT ENERGIA S.A.", null],
  ["EQUATORIAL PARÁ DISTRIBUIDORA DE ENERGIA S.A.", "EQPA3"],
  ["EQUATORIAL GOIAS DISTRIBUIDORA DE ENERGIA S.A.", null],
  ["CIA DE PARTICIPAÇÕES ALIANÇA DA BAHIA", "PEAB3"],
  ["CIA SEGUROS ALIANCA BAHIA", "CSAB4"], // até 2024
  // Estava com o ticker da controladora
  ["AXIA ENERGIA NORTE S.A.", null],
];

const OVERRIDDEN_NAMES = new Set([...BY_NAME.map(([n]) => n), ...RENAMES.map((r) => r.name)]);
const OVERRIDDEN_CNPJS = new Set(RENAMES.map((r) => r.cnpj));

function hasOverride(company) {
  return OVERRIDDEN_NAMES.has((company.name || "").trim().replace(/\s+/g, " ")) || OVERRIDDEN_CNPJS.has(company.cnpj);
}

// Código atual + o antigo, pra o gráfico de preço não começar do zero
// quando a empresa troca de código.
function tickerHistory(ticker) {
  return [ticker, ...RENAMES.filter((r) => r.to === ticker).map((r) => r.from)];
}

function currentTicker(ticker) {
  return RENAMES.find((r) => r.from === ticker)?.to || ticker;
}

async function applyOverrides() {
  const client = await pool.connect();
  let changed = 0;
  try {
    await client.query("BEGIN");
    for (const [name, ticker] of BY_NAME) {
      const r = await client.query(
        // A CVM às vezes manda o nome com espaço duplo.
        `UPDATE companies SET ticker = $1
         WHERE REGEXP_REPLACE(TRIM(name), '\\s+', ' ', 'g') = $2
           AND ticker IS DISTINCT FROM $1::varchar`,
        [ticker, name]
      );
      changed += r.rowCount;
    }
    for (const { cnpj, from, to } of RENAMES) {
      const r = await client.query(
        "UPDATE companies SET ticker = $1 WHERE cnpj = $2 AND ticker IS DISTINCT FROM $1::varchar",
        [to, cnpj]
      );
      changed += r.rowCount;
      await client.query(
        `INSERT INTO watchlist_subscriptions (push_token_id, ticker)
         SELECT push_token_id, $2 FROM watchlist_subscriptions WHERE ticker = $1
         ON CONFLICT DO NOTHING`,
        [from, to]
      );
      await client.query("DELETE FROM watchlist_subscriptions WHERE ticker = $1", [from]);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  console.log(`Correções de ticker aplicadas: ${changed} empresa(s) alterada(s).`);
  return changed;
}

// Tickers que precisam de revisão: repetidos entre empresas, ou sem
// nenhum pregão nos últimos 60 dias (mudou de código ou saiu da bolsa).
async function auditTickers() {
  const dup = await pool.query(
    `SELECT ticker, ARRAY_AGG(name ORDER BY name) AS companies FROM companies
     WHERE ticker IS NOT NULL GROUP BY ticker HAVING COUNT(*) > 1 ORDER BY ticker`
  );
  const stale = await pool.query(
    `SELECT c.ticker, c.name, p.last_trade::text AS last_trade
     FROM companies c
     LEFT JOIN LATERAL (
       SELECT MAX(trade_date) AS last_trade FROM price_history WHERE ticker = c.ticker
     ) p ON TRUE
     WHERE c.ticker IS NOT NULL
       AND (p.last_trade IS NULL
            OR p.last_trade < (SELECT MAX(trade_date) FROM price_history) - 60)
     ORDER BY c.ticker`
  );
  return { duplicated: dup.rows, stale: stale.rows };
}

module.exports = { applyOverrides, auditTickers, hasOverride, tickerHistory, currentTicker, RENAMES };

if (require.main === module) {
  applyOverrides()
    .then(auditTickers)
    .then((a) => {
      console.log("\nTickers repetidos:");
      a.duplicated.forEach((d) => console.log(`  ${d.ticker}: ${d.companies.join(" | ")}`));
      console.log("\nSem pregão nos últimos 60 dias (revisar):");
      a.stale.forEach((s) => console.log(`  ${s.ticker} ${s.name} (último: ${s.last_trade || "nunca"})`));
    })
    .catch((err) => {
      console.error("Erro:", err.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
