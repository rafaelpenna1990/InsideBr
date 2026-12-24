/**
 * Conferência dos resumos por IA antes de aparecerem no app.
 *   npm run resumos -- mostrar | gerar | refazer | liberar [ids reprovados] | esconder
 */
require("dotenv").config();
const pool = require("../db/pool");
const explain = require("../services/explainEvents");

(async () => {
  const [action = "mostrar", ...ids] = process.argv.slice(2);
  try {
    if (action === "refazer") await explain.resetDrafts();
    if (action === "gerar" || action === "refazer") {
      if (!explain.isEnabled()) throw new Error("falta ANTHROPIC_API_KEY");
      console.log(await explain.explainNewEvents());
    } else if (action === "liberar" || action === "esconder") {
      await explain.setPublished(action === "liberar", ids.map(Number).filter(Number.isInteger));
    }
    const { published, items } = await explain.review();
    console.log(`Liberado: ${published ? "sim" : "não"}`);
    for (const i of items) {
      const status = i.problem ? `BARRADO: ${i.problem}` : "aprovado";
      console.log(`\n[${i.id}] ${i.ticker} ${i.subject}\n${i.document_url}\n${i.draft || "-"}\n=> ${status}`);
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
