const fs = require("fs");
const path = require("path");
const pool = require("./pool");

// Tudo no schema é "IF NOT EXISTS", então rodar de novo não muda nada.
async function migrate() {
  await pool.query(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf-8"));
}

module.exports = { migrate };

if (require.main === module) {
  migrate()
    .then(() => console.log("Schema criado/atualizado com sucesso."))
    .catch((err) => {
      console.error("Erro ao rodar migração:", err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
