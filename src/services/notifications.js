/**
 * Avisos das empresas seguidas, depois de cada atualização. A regra é uma
 * só; o envio vai pelo Expo (app nativo) e pelo Web Push (app web).
 */
const pool = require("../db/pool");
const { getSellAttention } = require("./insights");
const webPush = require("./webPush");
const { formatNumber } = require("../utils/format");

const MAX_SEPARATE = 3; // mais que isso vira um aviso só

// ticker -> { companyId, txCount, rolesChanged, eventCount, attention }
async function findChanges(since) {
  const { rows } = await pool.query(
    `SELECT c.ticker, c.id AS company_id, t.role_category, COUNT(*)::int AS trades, 0 AS events
       FROM transactions t JOIN companies c ON c.id = t.company_id
       WHERE t.created_at >= $1 AND t.operation_type IN ('buy','sell') AND c.ticker IS NOT NULL
       GROUP BY 1, 2, 3
     UNION ALL
     SELECT c.ticker, c.id, NULL, 0, COUNT(*)::int
       FROM corporate_events e JOIN companies c ON c.id = e.company_id
       WHERE e.created_at >= $1 AND c.ticker IS NOT NULL
       GROUP BY 1, 2`,
    [since]
  );
  const changes = new Map();
  for (const r of rows) {
    const c = changes.get(r.ticker) || {
      companyId: r.company_id, txCount: 0, eventCount: 0, rolesChanged: new Set(),
    };
    c.txCount += r.trades;
    c.eventCount += r.events;
    if (r.role_category) c.rolesChanged.add(r.role_category);
    changes.set(r.ticker, c);
  }
  // O sinal de atenção olha 12 meses; sem negociação nova, já foi avisado.
  const withTrades = [...changes.values()].filter((c) => c.txCount > 0).map((c) => c.companyId);
  if (withTrades.length > 0) {
    const attention = await getSellAttention(withTrades);
    for (const c of changes.values()) c.attention = attention.get(c.companyId);
  }
  return changes;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Texto do aviso, ou null se as preferências da pessoa não pedem.
function messageFor(ticker, change, prefs = {}) {
  const wants = (key) => prefs?.[key] !== false;
  let body;
  if (change.attention && change.txCount > 0 && wants("attentionSignal")) {
    body = `Vendas de insiders em ${formatNumber(change.attention.multiplier, 1)} vezes o ritmo normal da empresa.`;
  } else if (change.rolesChanged.size >= 2 && wants("multiInsider")) {
    body = `${change.rolesChanged.size} categorias de cargo negociaram ações da empresa.`;
  } else if (wants("newEvent")) {
    const parts = [];
    if (change.txCount > 0) parts.push(plural(change.txCount, "negociação de insider", "negociações de insiders"));
    if (change.eventCount > 0) parts.push(plural(change.eventCount, "fato relevante", "fatos relevantes"));
    body = `Novo na CVM: ${parts.join(" e ")}.`;
  } else {
    return null;
  }
  return { title: `${ticker}: novidade`, body, ticker };
}

function messagesForWatchlist(tickers, prefs, changes) {
  const messages = tickers
    .filter((t) => changes.has(t))
    .map((t) => messageFor(t, changes.get(t), prefs))
    .filter(Boolean);
  if (messages.length <= MAX_SEPARATE) return messages;
  const names = messages.map((m) => m.ticker);
  return [
    {
      title: `${names.length} empresas que você segue têm novidade`,
      body: names.length > 8 ? `${names.slice(0, 8).join(", ")} e outras.` : `${names.join(", ")}.`,
    },
  ];
}

async function sendExpo(messages) {
  // O Expo aceita até 100 avisos por chamada.
  for (let i = 0; i < messages.length; i += 100) {
    const response = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(messages.slice(i, i + 100)),
    });
    if (!response.ok) throw new Error(`Expo respondeu ${response.status}`);
  }
}

async function sendWatchlistNotifications(since) {
  const changes = await findChanges(since);
  if (changes.size === 0) return "nada novo";

  const { rows } = await pool.query(
    `SELECT pt.expo_push_token AS token, pt.alert_preferences AS prefs, ARRAY_AGG(ws.ticker) AS tickers
     FROM watchlist_subscriptions ws JOIN push_tokens pt ON pt.id = ws.push_token_id
     GROUP BY pt.id`
  );
  const expo = rows.flatMap((r) =>
    messagesForWatchlist(r.tickers, r.prefs, changes).map((m) => ({
      to: r.token, sound: "default", title: m.title, body: m.body,
      data: m.ticker ? { ticker: m.ticker } : {},
    }))
  );
  const web = await webPush.sendToAll((row) => messagesForWatchlist(row.tickers, row.preferences, changes));
  if (expo.length > 0) await sendExpo(expo);
  return `${expo.length} pelo app, ${web} pela web`;
}

async function sendDigestNotification(digest) {
  const lead = digest.items[0];
  const rest = digest.items.length - 1;
  const more = rest > 0 ? ` E mais ${plural(rest, "movimento", "movimentos")}.` : "";
  return webPush.sendToAll((row) =>
    row.preferences?.weeklyDigest === false
      ? []
      : [{ title: "Resumo da semana", body: `${lead.ticker}: ${lead.title}.${more}` }]
  );
}

module.exports = { sendWatchlistNotifications, sendDigestNotification, messagesForWatchlist, messageFor };
