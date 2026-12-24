InsideBR — Backend
Agregador de negociações de insiders declaradas à CVM (dado público, Portal Dados Abertos CVM).
Passo a passo — primeira execução
1. Instalar dependências
```bash
cd insideBr-backend
npm install
```
2. Configurar o banco de dados
Você tem duas opções:
Opção A — Postgres local (mais rápido pra testar)
Instale o Postgres: https://www.postgresql.org/download/
Crie um banco:
```bash
  createdb insidebr
  ```
Opção B — Postgres no Render (direto pra produção, já que você já usa Render)
No painel do Render, crie um "PostgreSQL" novo
Copie a "Internal Connection String" ou "External Connection String"
3. Configurar variáveis de ambiente
```bash
cp .env.example .env
```
Abra o `.env` e cole sua `DATABASE_URL` real (local ou do Render).
4. Criar as tabelas no banco
```bash
npm run migrate
```
Isso roda o `schema.sql` e cria todas as tabelas (companies, insiders, transactions, users, alert_rules).
5. ⭐ Rodar a inspeção do CSV da CVM (passo mais importante agora)
```bash
npm run inspect-cvm
```
Esse script baixa o arquivo real de `dados.cvm.gov.br`, extrai o CSV e imprime:
Os nomes exatos das colunas
As 3 primeiras linhas de exemplo
Por que esse passo existe: eu não tenho acesso à internet livre no meu ambiente aqui do chat pra baixar o arquivo da CVM e conferir a estrutura real do CSV antes de escrever o parser definitivo. Então, em vez de arriscar nomes de coluna errados, esse script deixa você rodar a inspeção na sua máquina e me mandar o resultado.
Depois de rodar: copie a lista de colunas que apareceu no terminal e me envie aqui no chat. Com isso eu escrevo o `fetchVlmo.js` de verdade — o script que vai popular o banco de dados de fato, mapeando cada coluna da CVM pro campo certo da tabela `transactions`.
6. Rodar o servidor
```bash
npm start
```
Acesse `http://localhost:3000` — deve responder `{"status":"InsideBR API rodando"}`.
Teste a conexão com banco: `http://localhost:3000/api/health/db`
---
Estrutura do projeto
```
insideBr-backend/
├── src/
│   ├── server.js              # servidor Express
│   ├── db/
│   │   ├── pool.js            # conexão com Postgres
│   │   ├── schema.sql         # definição das tabelas
│   │   └── migrate.js         # roda o schema.sql
│   └── ingest/
│       ├── inspectVlmo.js     # PASSO 1: inspeciona a estrutura do CSV
│       └── fetchVlmo.js       # (a criar) parser definitivo
├── .env.example
└── package.json
```
Hospedagem (Railway, projeto InsideBR)
- `insidebr`: servidor e versão web. Publica sozinho a cada mudança na `main`.
- `atualizacao`: roda `npm run atualizar` toda segunda às 09:00 UTC (06:00 em Brasília). O log mostra o resultado de cada fonte.
- `Postgres`: banco de dados.
Nenhuma senha é obrigatória. Banco vazio? `npm run atualizar -- --completa` refaz tudo desde 2020 a partir da CVM e da B3.

Correção de tickers
Edite a lista em `src/db/tickerOverrides.js`. Ela é aplicada em toda atualização (ou na hora, com `npm run fix-tickers`).

Rotas internas
`/api/debug/*` e `/api/internal/*` exigem o cabeçalho `x-ingest-key` com o valor de `INGEST_SECRET`.

O que é calculado depois de cada atualização (`src/services/`)
- `score.js`: nota de atividade de 0 a 100. Sem negociação é 0; valor pequeno para a empresa trava em "baixa".
- `outcomes.js`: o que a ação fez 3, 6 e 12 meses depois, contra a bolsa, e se a nota ajudou a prever.
- `digest.js`: resumo da semana.
- `notifications.js` e `webPush.js`: avisos pelo app nativo (Expo) e pela versão web instalada na Tela de Início. As chaves são criadas sozinhas e ficam no banco.
- `explainEvents.js`: fatos relevantes em português simples, por IA. Só roda com `ANTHROPIC_API_KEY`. Os 20 primeiros ficam em rascunho até a liberação com `npm run resumos -- liberar`.

Páginas públicas
`/acoes`, `/acao/PETR4`, `/sitemap.xml` e `/robots.txt` (`src/pages/publicPages.js`).

Variáveis opcionais
- `ANTHROPIC_API_KEY`: liga os fatos relevantes explicados. O uso é cobrado na conta da Anthropic.
- `EXPLAIN_MAX_PER_RUN`: teto de documentos lidos por atualização (padrão 120).
- `EXPLAIN_MODEL` (padrão `claude-sonnet-5-6`) escreve e `EXPLAIN_CHECK_MODEL` (padrão `claude-haiku-5-5`) confere.
- `PUBLIC_URL`: endereço do site, se um dia houver domínio próprio.
