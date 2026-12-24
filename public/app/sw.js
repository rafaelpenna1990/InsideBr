// Só cuida dos avisos. Não guarda páginas em cache, pra uma versão nova do
// app nunca ficar presa na antiga.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data.json();
  } catch {
    // aviso sem conteúdo legível: mostra o texto padrão
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "InsideBR", {
      body: data.body || "Há novidade no Radar.",
      icon: "icon-192.png",
      badge: "icon-192.png",
      tag: data.ticker || "resumo",
      data: { ticker: data.ticker || null },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { ticker } = event.notification.data || {};
  const url = new URL(ticker ? `./?empresa=${ticker}` : "./", self.registration.scope).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => w.url.startsWith(self.registration.scope));
      if (!open) return self.clients.openWindow(url);
      if (ticker) open.postMessage({ type: "abrir-empresa", ticker });
      return open.focus();
    })
  );
});
