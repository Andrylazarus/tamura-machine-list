/* Makes the site installable as a phone app (PWA): registers the service worker and shows
   a one-time "Install the app" bar on phones (Android: install button; iPhone: how to add it). */
(function () {
  var base = new URL("../", document.currentScript ? document.currentScript.src : location.href);
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () { navigator.serviceWorker.register(new URL("sw.js", base).href, { scope: base.pathname }).catch(function () {}); });
  }
  var standalone = (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
  if (standalone) { document.documentElement.classList.add("pwa"); return; }
  var KEY = "tamura-install-dismissed";
  try { var t = +localStorage.getItem(KEY); if (t && Date.now() - t < 14 * 864e5) return; } catch (e) {}
  var ua = navigator.userAgent || "";
  var ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var iosSafari = ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|GSA/.test(ua);
  var phone = window.matchMedia && matchMedia("(max-width: 900px)").matches;
  var deferred = null;

  function bar(html, onInstall) {
    if (document.getElementById("pwaBar")) return;
    var css = document.createElement("style");
    css.textContent = "#pwaBar{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:9999;display:flex;align-items:center;gap:12px;padding:12px 12px 12px 14px;border-radius:14px;background:#0f2747;color:#fff;box-shadow:0 12px 32px rgba(15,23,42,.35);font:14px/1.4 -apple-system,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto}" +
      "#pwaBar img{width:40px;height:40px;border-radius:10px;flex:none}#pwaBar .t{flex:1;min-width:0}#pwaBar b{display:block;font-size:14.5px}#pwaBar small{color:#c9d5e8;font-size:12.5px}" +
      "#pwaBar button{font:inherit;font-weight:600;border:0;border-radius:9px;padding:9px 14px;cursor:pointer}#pwaBar .go{background:#fff;color:#0f2747}#pwaBar .x{background:transparent;color:#c9d5e8;padding:8px 6px;font-size:20px;line-height:1}";
    document.head.appendChild(css);
    var el = document.createElement("div");
    el.id = "pwaBar"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", "Install the Tamura app");
    el.innerHTML = '<img src="' + new URL("icons/icon-192.png", base).href + '" alt=""><div class="t">' + html + "</div>" +
      (onInstall ? '<button class="go" type="button">Install</button>' : "") + '<button class="x" type="button" aria-label="Not now">&times;</button>';
    document.body.appendChild(el);
    el.querySelector(".x").onclick = function () { try { localStorage.setItem(KEY, Date.now()); } catch (e) {} el.remove(); };
    if (onInstall) el.querySelector(".go").onclick = onInstall;
  }
  // Android / Chrome: real install prompt
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault(); deferred = e;
    if (!phone) return;
    bar("<b>Install the Tamura app</b><small>Open it from your home screen, full screen.</small>", function () {
      deferred.prompt();
      deferred.userChoice.finally(function () { var b = document.getElementById("pwaBar"); if (b) b.remove(); deferred = null; });
    });
  });
  window.addEventListener("appinstalled", function () { var b = document.getElementById("pwaBar"); if (b) b.remove(); });
  // iPhone / iPad Safari: no prompt exists, so explain the two taps
  if (iosSafari) {
    var show = function () { bar('<b>Install the Tamura app</b><small>Tap <span aria-label="Share">Share &#x2191;&#xFE0E;</span> then <b style="display:inline">Add to Home Screen</b>.</small>'); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(show, 1200); }); else setTimeout(show, 1200);
  }
})();
