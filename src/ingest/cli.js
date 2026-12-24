/**
 * Atualização dos dados, do começo ao fim. É o que o serviço "atualizacao"
 * roda no Railway toda segunda.
 *
 *   node src/ingest/cli.js              só o que é novo
 *   node src/ingest/cli.js --completa   refaz tudo desde 2020 (banco vazio)
 */
require("dotenv").config();
const pool = require("../db/pool");
const { migrate } = require("../db/migrate");
const { runAndWait } = require("./runAll");
const { sendWatchlistNotifications } = require("../services/notifications");

(async () => {
  try {
    await migrate();
    const full = process.argv.includes("--completa");
    const notify = full ? async () => "não se aplica à carga completa" : sendWatchlistNotifications;
    const ok = await runAndWait(notify, { full });
    console.log(ok ? "ATUALIZACAO_OK" : "ATUALIZACAO_FALHOU");
    process.exitCode = ok ? 0 : 1;
  } catch (err) {
    console.error("ATUALIZACAO_FALHOU", err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
