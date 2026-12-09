/* "Reminder at 5 pm": turns Web Push on or off for this phone/computer (supabase/push.sql).
   Home calls TPush.init(sb, element). The notification itself is sent by scripts/push-reminder.mjs. */
(function () {
  "use strict";
  var KEY = (window.APP_CONFIG || {}).PUSH_PUBLIC_KEY;
  var ua = navigator.userAgent || "";
  var ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var standalone = (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
  var supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  var BELL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';

  function b64(s) {
    var pad = "=".repeat((4 - (s.length % 4)) % 4), raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
    var out = new Uint8Array(raw.length); for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i); return out;
  }
  function reg() { return navigator.serviceWorker.ready; }

  function init(sb, el, opt) {
    if (!el || !KEY) return;
    var DESC = opt && opt.sales ? "One notification at 17:00 (Mon–Sat): today's Daily Report if still empty, your product trial follow-ups and your tickets due tomorrow or late."
      : "One notification at 17:00 (Mon–Sat): today's Daily Report if still empty, and your tickets with work date tomorrow or already late.";
    function paint(mode, note) {
      el.hidden = false;
      var on = mode === "on";
      el.className = "pushcard" + (on ? " on" : "");
      var btn = mode === "off" ? '<button class="btn primary" type="button" data-push="on">Turn on</button>'
        : on ? '<button class="btn" type="button" data-push="off">Turn off</button>' : "";
      var text = on ? "<b>Reminder at 5 pm is on</b><span>for this device. " + DESC.replace(/^One notification/, "You get one notification") + "</span>"
        : mode === "ios" ? "<b>Reminder at 5 pm</b><span>On iPhone, first install the app: in Safari tap Share ↑ then Add to Home Screen. Open Tamura from the home screen and turn it on here.</span>"
        : mode === "blocked" ? "<b>Notifications are blocked</b><span>Allow notifications for this site in the phone or browser settings, then reload this page.</span>"
        : "<b>Reminder at 5 pm</b><span>" + DESC + "</span>";
      el.innerHTML = '<span class="pc-i">' + BELL + '</span><div class="pc-t">' + text + (note ? '<em>' + note + "</em>" : "") + "</div>" + btn;
    }
    if (!supported) { if (ios && !standalone) paint("ios"); return; }
    if (Notification.permission === "denied") { paint("blocked"); return; }
    var shown = false, first = function (m) { if (!shown) { shown = true; paint(m); } };
    setTimeout(function () { first("off"); }, 3000);   // service worker still starting: show the button anyway
    reg().then(function (r) { return r.pushManager.getSubscription(); }).then(function (s) { if (s) { shown = true; paint("on"); } else first("off"); }, function () { first("off"); });

    el.addEventListener("click", function (e) {
      var b = e.target.closest("[data-push]"); if (!b) return;
      b.disabled = true;
      if (b.dataset.push === "on") {
        Notification.requestPermission().then(function (p) {
          if (p !== "granted") throw new Error(p === "denied" ? "blocked" : "Notifications were not allowed.");
          return reg();
        }).then(function (r) {
          return r.pushManager.getSubscription().then(function (old) { return old || r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(KEY) }); })
            .then(function (s) {
              var j = s.toJSON();
              return sb.rpc("save_push_subscription", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_ua: ua.slice(0, 200) }).then(function (res) {
                if (res && res.error) { s.unsubscribe(); throw new Error(/function|schema/i.test(res.error.message) ? "Not set up yet: run supabase/push.sql in Supabase." : res.error.message); }
                return r.showNotification("Reminder at 5 pm is on", { body: "You will get your daily reminder at 17:00 on this device.", icon: "../icons/icon-192.png", tag: "tamura-push-on" });
              });
            });
        }).then(function () { paint("on"); }, function (err) {
          if (err && err.message === "blocked") paint("blocked"); else paint("off", err && err.message ? String(err.message) : "Could not turn it on.");
        });
      } else {
        reg().then(function (r) { return r.pushManager.getSubscription(); }).then(function (s) {
          if (!s) return;
          return sb.rpc("remove_push_subscription", { p_endpoint: s.endpoint }).then(function () { return s.unsubscribe(); });
        }).then(function () { paint("off"); }, function () { paint("off"); });
      }
    });
  }
  window.TPush = { init: init };
})();
