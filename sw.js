/* Tamura Service Portal: service worker (makes the site installable as an app).
   Pages and files from this site: network first, so pushes to GitHub show up at once;
   the last copy is used only when the phone is offline. Supabase and other sites are never cached. */
const CACHE = "tamura-v1";
const CORE = ["./home/", "./manifest.webmanifest", "./icons/icon-192.png", "./styles.css"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // Supabase, CDNs: straight to the network
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok && res.type === "basic") { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit ||
      (req.mode === "navigate"
        ? new Response('<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title><body style="font:16px system-ui,sans-serif;padding:32px;color:#1a1f2b"><h2>You are offline</h2><p>Connect to the internet and try again.</p><button onclick="location.reload()" style="font:inherit;padding:10px 18px;border-radius:8px;border:0;background:#1f56c9;color:#fff">Try again</button></body>', { headers: { "Content-Type": "text/html; charset=utf-8" } })
        : Response.error())))
  );
});

// ---------- 5 pm reminder (Web Push, scripts/push-reminder.mjs) ----------
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "Tamura", {
    body: d.body || "", tag: d.tag || "tamura", renotify: true,
    icon: new URL("icons/icon-192.png", self.registration.scope).href,
    badge: new URL("icons/icon-192.png", self.registration.scope).href,
    data: { url: new URL(d.url || "home/", self.registration.scope).href }
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if (c.url.startsWith(self.registration.scope) && "navigate" in c) return c.navigate(url).then((w) => (w || c).focus());
    return self.clients.openWindow(url);
  }));
});
