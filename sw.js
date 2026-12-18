/*
 * Service worker : reçoit les notifications « créneau libre » et ouvre le planning quand on les touche.
 * (Aucune mise en cache : le site reste toujours à jour.)
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(
    self.registration.showNotification(d.title || "Planning du locuteur", {
      body: d.body || "",
      icon: "img/icone-192.png",
      badge: "img/icone-192.png",
      tag: d.tag || undefined,
      data: { url: d.url || "./#planning" },
    })
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "./#planning", self.registration.scope).href;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((liste) => {
      const ouvert = liste.find((c) => c.url.startsWith(self.registration.scope));
      if (ouvert) {
        ouvert.postMessage({ type: "ouvrir", hash: new URL(url).hash });
        return ouvert.focus();
      }
      return self.clients.openWindow(url);
    })
  );
});
