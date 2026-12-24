/**
 * Avisos na versão web instalada na Tela de Início (iPhone com iOS 16.4 ou
 * mais novo, Android e computador), sem App Store e sem Expo.
 *
 * As chaves VAPID identificam este servidor pros serviços da Apple e do
 * Google. São criadas uma vez e guardadas no banco: trocá-las faria todo
 * mundo ter que ativar os avisos de novo.
 */
const webpush = require("web-push");
const pool = require("../db/pool");

const CONTACT = process.env.PUBLIC_URL || "https://insidebr-production.up.railway.app";

// O servidor faz POST no endereço que o navegador informou. Aceitar só os
// serviços de push conhecidos impede usar isso pra acessar outros lugares.
const PUSH_HOSTS = [
  /^web\.push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

function isPushEndpoint(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" && !url.port && value.length < 2000 &&
      PUSH_HOSTS.some((h) => h.test(url.hostname))
    );
  } catch {
    return false;
  }
}

let keysPromise = null;
function getKeys() {
  keysPromise ??= loadKeys().catch((err) => {
    keysPromise = null;
    throw err;
  });
  return keysPromise;
}

async function loadKeys() {
  const generated = JSON.stringify(webpush.generateVAPIDKeys());
  // Se duas instâncias subirem juntas, vale a primeira que gravou.
  await pool.query(
    "INSERT INTO app_secrets (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING",
    [generated]
  );
  const { rows } = await pool.query("SELECT value FROM app_secrets WHERE key = 'vapid'");
  return JSON.parse(rows[0].value);
}

function cleanTickers(tickers) {
  if (!Array.isArray(tickers)) return [];
  return [...new Set(tickers.filter((t) => /^[A-Z0-9]{4,8}$/.test(t)))].slice(0, 200);
}

function cleanPreferences(prefs = {}) {
  const out = {};
  for (const key of ["newEvent", "multiInsider", "attentionSignal", "weeklyDigest"]) {
    if (typeof prefs?.[key] === "boolean") out[key] = prefs[key];
  }
  return out;
}

async function saveSubscription({ subscription, tickers, preferences }) {
  const { endpoint, keys } = subscription || {};
  const validKey = (k) => typeof k === "string" && /^[A-Za-z0-9_=-]{10,200}$/.test(k);
  if (!isPushEndpoint(endpoint) || !validKey(keys?.p256dh) || !validKey(keys?.auth)) return false;
  await pool.query(
    `INSERT INTO web_push_subscriptions (endpoint, p256dh, auth, tickers, preferences)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     ON CONFLICT (endpoint) DO UPDATE
       SET p256dh = $2, auth = $3, tickers = $4, preferences = $5::jsonb, updated_at = NOW()`,
    [endpoint, keys.p256dh, keys.auth, cleanTickers(tickers), JSON.stringify(cleanPreferences(preferences))]
  );
  return true;
}

async function removeSubscription(endpoint) {
  await pool.query("DELETE FROM web_push_subscriptions WHERE endpoint = $1", [String(endpoint || "")]);
}

async function send(row, payload) {
  const { publicKey, privateKey } = await getKeys();
  try {
    await webpush.sendNotification(
      { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
      JSON.stringify(payload),
      { vapidDetails: { subject: CONTACT, publicKey, privateKey }, TTL: 3 * 86400, timeout: 10000 }
    );
    return true;
  } catch (err) {
    // 404/410: a pessoa desinstalou ou bloqueou. O endereço não volta mais.
    if (err.statusCode === 404 || err.statusCode === 410) await removeSubscription(row.endpoint);
    else console.error(`[web-push] falha ${err.statusCode || err.message}`);
    return false;
  }
}

// messagesFor(row) devolve a lista de avisos daquele aparelho.
async function sendToAll(messagesFor) {
  const { rows } = await pool.query(
    "SELECT endpoint, p256dh, auth, tickers, preferences FROM web_push_subscriptions"
  );
  let sent = 0;
  for (const row of rows) {
    for (const payload of messagesFor(row)) {
      if (await send(row, payload)) sent++;
    }
  }
  return sent;
}

module.exports = { getKeys, saveSubscription, removeSubscription, sendToAll, isPushEndpoint, cleanTickers };
