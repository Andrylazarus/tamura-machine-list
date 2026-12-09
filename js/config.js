// ===================================================================
// Fill these in from Supabase: Project Settings → API
// The "anon public" / "publishable" key is meant to be public — the database security
// rules (supabase/schema.sql) are what protect the data.
// NEVER put the "service_role" key here.
// ===================================================================
window.APP_CONFIG = {
  SUPABASE_URL: "https://zsnefzgwnuigtomouidi.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_DI3G12_SrDMDz0qfe3VzsQ_uhhh9aUi",
  APP_NAME: "Tamura Machine List",
  // Public key for the 5 pm phone notifications (supabase/push.sql). The private key is a GitHub secret.
  PUSH_PUBLIC_KEY: "BCeenhSA_509JF-ibGCePZp76VzLMuv1ck29bAafb9izimDhoZvt431F1QBTdNYUj9vHcsRrs5uqYCkfBqOCGB4",
  // Log out automatically after this many minutes without any click, tap, scroll or typing.
  // Set to 0 to switch automatic log out off.
  AUTO_LOGOUT_MINUTES: 0   // 0 = off (stay logged in). Set e.g. 60 to log out after 60 minutes without activity
};

// The calibration report, transport claim and schedule pages open for admins and for the owner account.
// OWNER_ID is the SHA-256 of that account's email (lowercase), so the address itself is not published here.
window.APP_CONFIG.OWNER_ID = "f40b7cb7749f58d5e767e5e32d98866c3fed1400f1792045447e9fdf16d09379";
window.APP_IS_OWNER = async function (email) {
  try {
    var bytes = new TextEncoder().encode(String(email || "").trim().toLowerCase());
    var buf = await crypto.subtle.digest("SHA-256", bytes);
    var hex = Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    return hex === window.APP_CONFIG.OWNER_ID;
  } catch (e) { return false; }
};

// ---------- Admin "View as": an admin can look at the site as a viewer or as sales ----------
// Pages call this with the real role and use what it returns. Only the screens change: the database
// still treats the account as admin, so changes made while viewing are made as admin.
window.APP_VIEW_ROLE = function (role) {
  window.APP_REAL_ROLE = role;
  if (role !== "admin") return role;
  var KEY = "tamura.viewAs", as = "";
  try { as = sessionStorage.getItem(KEY) || ""; } catch (e) { /* storage blocked */ }
  if (as !== "viewer" && as !== "sales") as = "";
  var put = function () {
    if (document.getElementById("viewAs")) return;
    var sel = document.createElement("div");
    sel.className = "nv-viewas"; sel.id = "viewAs"; sel.title = "See the site as another role (screens only)";
    sel.innerHTML = '<span>View as</span><select aria-label="View as"><option value="">Admin</option><option value="viewer">Viewer</option><option value="sales">Sales</option></select>';
    sel.querySelector("select").value = as;
    sel.querySelector("select").addEventListener("change", function () {
      try { if (this.value) sessionStorage.setItem(KEY, this.value); else sessionStorage.removeItem(KEY); } catch (e) { /* storage blocked */ }
      location.reload();
    });
    var inner = document.querySelector(".appbar .appbar-in"), before = inner && (inner.querySelector(".nv-sbtn") || inner.querySelector(".account"));
    if (inner) inner.insertBefore(sel, before || null);
    else { sel.classList.add("float"); document.body.appendChild(sel); }
    if (as) {
      var bar = document.createElement("div");
      bar.className = "nv-viewbar";
      bar.innerHTML = "Viewing as <b>" + (as === "sales" ? "Sales" : "Viewer") + "</b>: screens only, you still save as admin. <button type=\"button\">Back to admin</button>";
      bar.querySelector("button").addEventListener("click", function () { try { sessionStorage.removeItem(KEY); } catch (e) { /* storage blocked */ } location.reload(); });
      document.body.insertBefore(bar, document.body.firstChild);
    }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(put, 30); }); else setTimeout(put, 30);
  return as || role;
};

// ---------- Sales accounts (supabase/sales.sql) ----------
// Sales works like a viewer, but without Calibration report, Transport claim, Schedule and Attendance,
// and with its own Home (product trials first). Every page calls this with the logged-in role; it
// returns true when it sends the page away (the page should stop then).
window.APP_FOR_SALES = function (role) {
  if (role !== "sales") return false;
  var path = location.pathname, BLOCK = /\/(calibration|transport|schedule|attendance)\/(index\.html)?$/;
  var root = /\/(stock|daily|attendance|calibration|transport|tasks|schedule|home|search|trials|orders)\/(index\.html)?$/.test(path) ? "../" : "";
  if (BLOCK.test(path)) { location.replace(root + "home/"); return true; }
  document.body.classList.add("role-sales");
  var trim = function () {
    document.querySelectorAll(".mainnav a").forEach(function (a) { if (BLOCK.test(a.pathname)) a.hidden = true; });
    document.querySelectorAll("[data-owner]").forEach(function (el) { el.hidden = true; el.style.display = "none"; });
  };
  trim(); setTimeout(trim, 0); setTimeout(trim, 300);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(trim, 0); });
  return false;
};

// ---------- Search boxes: every word must appear somewhere ("SIIX line 3" = customer SIIX + line 3).
// Words of 1–2 letters/digits must be a whole word, so "line 3" does not match "Line 13". ----------
// "Line 3", "LINE3", "Line-3", "L3", "Ln 3" are all written as "line3" before comparing.
window.APP_NORM = function (s) { return String(s || "").toLowerCase().replace(/(^|[^a-z0-9])(?:line|ln|l)[\s._-]*(\d+)(?![0-9])/g, "$1line$2"); };
window.APP_WORDS = function (q) { var seen = {}; return window.APP_NORM(q).split(/\s+/).filter(function (w) { return w && !seen[w] && (seen[w] = 1); }).slice(0, 6); };
window.APP_HAS = function (hay, w) {   // hay already normalized
  if (w.length > 2 && !/^line\d+$/.test(w)) return hay.indexOf(w) >= 0;
  return new RegExp("(?:^|[^a-z0-9])" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![a-z0-9])").test(hay);
};
window.APP_MATCH = function (hay, q) {
  hay = window.APP_NORM(hay);
  return window.APP_WORDS(q).every(function (w) { return window.APP_HAS(hay, w); });
};

// ---------- Automatic log out (shared by every page of the site) ----------
(function () {
  var minutes = Number(window.APP_CONFIG.AUTO_LOGOUT_MINUTES) || 0;
  if (!minutes) return;
  var LIMIT = minutes * 60000, SEEN = "tml.lastActive", NOTE = "tml.autoLogout";
  var tokenKey;
  try { tokenKey = "sb-" + new URL(window.APP_CONFIG.SUPABASE_URL).hostname.split(".")[0] + "-auth-token"; } catch (e) { return; }
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function loggedIn() { return !!get(tokenKey); }
  function idleFor() { var t = Number(get(SEEN)); return t ? Date.now() - t : 0; }
  function logOut(reload) {
    try { localStorage.removeItem(tokenKey); } catch (e) {}
    set(NOTE, "1");
    if (reload) location.reload();
  }
  // Coming back after a long break (tab or browser was closed): log out before the page starts
  if (loggedIn() && idleFor() > LIMIT) logOut(false);
  if (!get(SEEN) || !loggedIn()) set(SEEN, String(Date.now()));

  var last = 0;
  function active() {
    var now = Date.now();
    if (now - last < 10000) return;
    if (loggedIn() && idleFor() > LIMIT) { logOut(true); return; }   // e.g. laptop woke from sleep
    last = now; set(SEEN, String(now));
  }
  ["pointerdown", "keydown", "wheel", "touchstart", "scroll"].forEach(function (ev) { window.addEventListener(ev, active, { passive: true, capture: true }); });
  document.addEventListener("visibilitychange", function () { if (!document.hidden && loggedIn() && idleFor() > LIMIT) logOut(true); });
  setInterval(function () { if (loggedIn() && idleFor() > LIMIT) logOut(true); }, 20000);

  // Tell the person why they are looking at the login form
  window.addEventListener("DOMContentLoaded", function () {
    if (!get(NOTE)) return;
    try { localStorage.removeItem(NOTE); } catch (e) {}
    var el = document.getElementById("loginMsg") || document.getElementById("gate-msg");
    if (el) setTimeout(function () {
      if (loggedIn()) return;
      el.textContent = "You were logged out after " + (minutes % 60 ? minutes + " minutes" : minutes === 60 ? "1 hour" : minutes / 60 + " hours") + " without activity. Log in again to continue.";
      el.hidden = false; if (el.id === "loginMsg") el.className = "msg ok";
    }, 600);
  });
})();

// ---------- Back + Home bar on every section (not on Home itself) ----------
(function () {
  var path = location.pathname.replace(/index\.html$/, "");
  var m = path.match(/\/(stock|daily|attendance|calibration|transport|tasks|schedule|home|search|trials|orders)\/$/);
  var section = m ? m[1] : "machines";
  if (section === "home") return;
  var NAMES = { machines: "Machines", stock: "Stock", daily: "Daily report", attendance: "Attendance", calibration: "Calibration report", transport: "Transport claim", tasks: "Team tasks", schedule: "Schedule", search: "Search", trials: "Product trials", orders: "Orders" };
  var home = section === "machines" ? "home/" : "../home/";
  function goBack() {
    var sameSite = false;
    try { sameSite = !!document.referrer && new URL(document.referrer).origin === location.origin && document.referrer !== location.href; } catch (e) {}
    if (sameSite && history.length > 1) history.back(); else location.href = home;
  }
  window.addEventListener("DOMContentLoaded", function () {
    var css = document.createElement("style");
    css.textContent =
      ".pagenav{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;line-height:1.2}" +
      ".pagenav .pn-b{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:8px;border:1px solid rgba(128,140,160,.35);background:transparent;color:inherit;font:inherit;font-weight:600;text-decoration:none;cursor:pointer;white-space:nowrap}" +
      ".pagenav .pn-b:hover{border-color:currentColor}" +
      ".pagenav .pn-b svg{width:15px;height:15px;flex:none}" +
      ".pagenav .pn-c{opacity:.65;white-space:nowrap}.pagenav .pn-c b{opacity:1;font-weight:600}" +
      ".bar > .pagenav{margin-right:6px}" +
      ".pageband{background:var(--surface);border-bottom:1px solid var(--line);box-shadow:var(--shadow-1)}" +
      ".pageband-in{max-width:1560px;margin:0 auto;padding:14px max(20px,env(safe-area-inset-right,0px)) 20px max(20px,env(safe-area-inset-left,0px));display:flex;flex-direction:column;gap:14px}" +
      ".pageband .pagenav{padding-bottom:12px;border-bottom:1px solid var(--line-2)}" +
      ".pageband .pn-b{background:var(--surface-2);border-color:var(--line);color:var(--fg);padding:5px 11px;font-size:12.5px}" +
      ".pageband .pn-b:hover{border-color:var(--accent);color:var(--accent)}" +
      ".pageband .pn-c{color:var(--muted);opacity:1;margin-left:4px}.pageband .pn-c b{color:var(--fg)}" +
      ".pageband .pagehead{align-items:center;gap:16px}" +
      ".pageband .brand{gap:4px}" +
      ".pageband .eyebrow{color:var(--accent);font-weight:500}" +
      ".pageband h1{font-size:clamp(22px,2.4vw,28px)}" +
      ".pageband .lede{margin-top:0}" +
      "@media (max-width:720px){.pageband-in{padding:10px max(12px,env(safe-area-inset-right,0px)) 14px max(12px,env(safe-area-inset-left,0px));gap:10px}.pageband .pagenav{padding-bottom:10px}.pageband .pagehead{align-items:stretch}}" +
      "@media (max-width:720px){.pagenav .pn-b{padding:8px 12px;min-height:38px}.pagenav .pn-c{display:none}}" +
      "@media print{.pagenav{display:none!important}}";
    document.head.appendChild(css);
    var nav = document.createElement("nav");
    nav.className = "pagenav"; nav.setAttribute("aria-label", "Page navigation");
    nav.innerHTML =
      '<button type="button" class="pn-b" data-pn="back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>Back</button>' +
      '<a class="pn-b" href="' + home + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-7 9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/></svg>Home</a>' +
      '<span class="pn-c">Home &nbsp;›&nbsp; <b>' + NAMES[section] + '</b></span>';
    nav.querySelector('[data-pn="back"]').addEventListener("click", goBack);
    // Put it at the top of the page content: the calibration builder's toolbar, otherwise the main .wrap
    // Pages with the dark app bar (Machines, Stock, Daily report, Attendance): one clean header band
    // under the app bar holding Back / Home, the page title and the page actions
    var head = document.querySelector("#viewApp .pagehead"), appbar = document.querySelector("#viewApp .appbar");
    if (head && appbar) {
      var band = document.createElement("section");
      band.className = "pageband";
      var inner = document.createElement("div");
      inner.className = "pageband-in";
      inner.appendChild(nav); inner.appendChild(head);
      band.appendChild(inner);
      appbar.parentNode.insertBefore(band, appbar.nextSibling);
      return;
    }
    var spot = section === "calibration" ? document.querySelector(".bar") : (document.querySelector("#viewApp .wrap") || document.querySelector(".wrap"));
    if (spot) spot.insertBefore(nav, spot.firstChild);
  });
})();

// ---------- App bar (header) on Home, Machines, Stock, Daily report, Attendance ----------
// Desktop: section links with icons, account menu behind the avatar. Phone: logo + page name + menu button.
(function () {
  var ICON = {
    home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
    machines: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    stock: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8M12 13v8"/>',
    daily: '<path d="M9 4h6M8 4H6a1 1 0 0 0-1 1v15a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-2"/><path d="M9 11h6M9 15h4"/>',
    attendance: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
    calibration: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    transport: '<path d="M3 16V7a1 1 0 0 1 1-1h10v10M14 9h4l3 4v3h-7"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/>',
    tasks: '<path d="M9 11l3 3 8-8"/><path d="M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h11"/>',
    trials: '<path d="M9 3h6M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3"/><path d="M7 15h10"/>',
    orders: '<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 13h8M9 17h6"/>',
    schedule: '<path d="M8 3v4M16 3v4M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/>'
  };
  function keyOf(href) { var m = String(href || "").match(/(home|stock|daily|attendance|calibration|transport|tasks|schedule|trials|orders)\/?$/); return m ? m[1] : "machines"; }
var NV_CSS = "body.nv2 .appbar{background:linear-gradient(180deg,#121c2b,var(--bar));box-shadow:0 1px 0 var(--bar-line),0 6px 18px rgba(8,13,22,.18)}\nbody.nv2 .appbar-in{min-height:60px;gap:18px}\nbody.nv2 .logo{padding-right:16px;border-right:1px solid var(--bar-line);height:32px}\nbody.nv2 .mark{box-shadow:inset 0 0 0 1px rgba(255,255,255,.15),0 2px 6px rgba(31,86,201,.45)}\nbody.nv2 .mainnav{align-self:center;gap:4px}\nbody.nv2 .mainnav a{gap:8px;height:36px;padding:0 12px;border:0;border-radius:8px;font-size:13.5px;color:var(--bar-muted);transition:background .15s,color .15s}\nbody.nv2 .mainnav a:hover{background:rgba(255,255,255,.06);color:var(--bar-fg)}\nbody.nv2 .mainnav a[aria-current=\"page\"]{background:rgba(122,162,255,.16);color:#fff;box-shadow:inset 0 0 0 1px rgba(122,162,255,.28)}\nbody.nv2 .mainnav a[aria-current=\"page\"] .nv-i{color:#9db8ff}\nbody.nv2 .nv-i{width:17px;height:17px;flex:none;opacity:.9}\nbody.nv2 .mainnav .beta{margin-left:0}\nbody.nv2 .nv-page,body.nv2 .nv-burger{display:none}\nbody.nv2 .nv-hide{display:none!important}\nbody.nv2 .account{position:relative;gap:0}\n.nv-ava{display:inline-flex;align-items:center;gap:6px;padding:3px 8px 3px 3px;border-radius:999px;border:1px solid var(--bar-line);background:rgba(255,255,255,.04);color:var(--bar-fg)}\n.nv-ava:hover,.nv-ava[aria-expanded=\"true\"]{border-color:var(--bar-muted);background:rgba(255,255,255,.08)}\n.nv-ini{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,#3b6fe0,#1f56c9);color:#fff;font-size:12px;font-weight:700;letter-spacing:.02em}\n.nv-ini.lg{width:40px;height:40px;font-size:14px;flex:none}\n.nv-car{width:14px;height:14px;color:var(--bar-muted)}\n.nv-sbtn{display:inline-flex;align-items:center;gap:8px;height:36px;padding:0 12px;margin-left:auto;border-radius:9px;border:1px solid var(--bar-line);background:rgba(255,255,255,.04);color:var(--bar-muted);font-size:13.5px;font-weight:500;text-decoration:none;flex:none}\n.nv-sbtn:hover,.nv-sbtn[aria-current=\"page\"]{color:#fff;background:rgba(255,255,255,.08);border-color:var(--bar-muted)}\n.nv-sbtn svg{width:17px;height:17px}\nbody.nv2 .nv-sbtn + .account{margin-left:10px}\nbody.nv2 .mainnav a{flex:none}\nbody.nv2 .mainnav{min-width:0;overflow:hidden}\nbody.nv2 .mainnav.nv-tight a .nv-t,body.nv2 .mainnav.nv-tight a .beta{display:none}\nbody.nv2 .mainnav.nv-tight a{padding:0 10px}\nbody.nv2 .mainnav.nv-tight a[aria-current=\"page\"] .nv-t{display:inline}\n.nv-viewas{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;height:36px;padding:0 4px 0 10px;margin-left:auto;margin-right:8px;border-radius:9px;border:1px dashed var(--bar-muted);color:var(--bar-muted);font-size:12px;font-weight:600;flex:none}\n.nv-viewas select{height:28px;border:0;border-radius:6px;background:rgba(255,255,255,.08);color:#fff;font:inherit;font-size:13px;padding:0 6px;cursor:pointer}\n.nv-viewas select option{color:#111}\n.nv-viewas + .nv-sbtn{margin-left:0}\n.nv-viewas.float{position:fixed;right:12px;bottom:12px;z-index:60;background:#0f2747;color:#cbd5e1}\n.nv-viewbar{position:sticky;top:0;z-index:70;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:center;padding:7px 12px;background:#e08a00;color:#1a1200;font-size:13px}\n.nv-viewbar button{border:1px solid #1a1200;background:transparent;border-radius:6px;padding:2px 10px;font:inherit;font-weight:600;cursor:pointer}\n.nv-menu{position:absolute;right:0;top:calc(100% + 10px);width:264px;background:var(--surface);color:var(--fg);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow);overflow:hidden;z-index:40}\n.nv-mh{display:flex;align-items:center;gap:12px;padding:14px;border-bottom:1px solid var(--line-2);background:var(--surface-2)}\n.nv-mt{display:grid;gap:2px;min-width:0}\n.nv-mail{font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.nv-role{font-size:12px;color:var(--muted)}\n.nv-mi{display:grid;padding:6px}\n.nv-menu .nv-item{display:flex;align-items:center;width:100%;text-align:left;background:none;border:0;border-radius:8px;color:var(--fg);padding:10px 10px;font-size:13.5px;font-weight:500}\n.nv-menu .nv-item:hover{background:var(--surface-2)}\n.nv-menu .nv-item.out{color:var(--bad)}\n.nv-menu .nv-item[hidden]{display:none!important}\n@media (max-width:1100px) and (min-width:721px){body.nv2 .mainnav a .nv-t{display:none}body.nv2 .mainnav a .beta{display:none}body.nv2 .mainnav a{padding:0 10px}body.nv2 .mainnav a[aria-current=\"page\"] .nv-t{display:inline}}\n@media (max-width:720px){\n  body.nv2 .appbar-in{flex-wrap:nowrap;min-height:56px;padding-top:0;gap:10px}\n  body.nv2 .logo{border-right:0;padding-right:0}\n  body.nv2 .nv-burger{display:grid;place-items:center;width:40px;height:40px;border-radius:10px;border:1px solid var(--bar-line);background:rgba(255,255,255,.04);color:var(--bar-fg);flex:none}\n  body.nv2 .nv-burger svg{width:20px;height:20px}\n  body.nv2 .nv-page{display:block;font-weight:600;font-size:16px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:1}\n  body.nv2 .mainnav{display:none;position:absolute;left:0;right:0;top:100%;height:auto;margin:0;flex-direction:column;gap:2px;padding:8px max(12px,env(safe-area-inset-left,0px)) 12px;background:var(--bar);border-bottom:1px solid var(--bar-line);box-shadow:0 18px 30px rgba(8,13,22,.35);overflow:visible}\n  body.nv2 .appbar.nv-open .mainnav{display:flex}\n  body.nv2 .mainnav a{height:46px;padding:0 12px!important;font-size:15px}\n  body.nv2 .mainnav a .nv-t{display:inline}\n  body.nv2 .account{margin-left:0}\n  .nv-car{display:none}\n  .nv-sbtn{width:40px;height:40px;padding:0;justify-content:center;border-radius:10px;color:var(--bar-fg)}\n  .nv-sbtn span{display:none}\n  .nv-viewas span{display:none}\n  .nv-viewas{padding:0 2px;margin-right:4px}\n  body.nv2 .nv-sbtn + .account{margin-left:0}\n  .nv-ava{padding:3px;border:0;background:none}\n  .nv-menu{position:fixed;right:10px;left:auto;top:62px;width:min(300px,calc(100vw - 20px))}\n}";
  function svg(k) { return '<svg class="nv-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICON[k] || ICON.home) + '</svg>'; }

  window.addEventListener("DOMContentLoaded", function () {
    var bar = document.querySelector(".appbar"), inner = bar && bar.querySelector(".appbar-in"), nav = bar && bar.querySelector(".mainnav");
    if (!inner || !nav) return;
    // Header styles live here with the script, so the two always arrive together (no stale-cache mix)
    var st = document.createElement("style"); st.id = "nv2-css"; st.textContent = NV_CSS; document.head.appendChild(st);
    document.body.classList.add("nv2");

    // Product trials link on every page (added here so each page's own nav needs no change)
    if (!Array.prototype.some.call(nav.querySelectorAll("a"), function (a) { return /\/trials\/(index\.html)?$/.test(a.pathname); })) {
      var tl = document.createElement("a"), tk = nav.querySelector('a[href$="tasks/"]');
      tl.href = (/\/(stock|daily|attendance|calibration|transport|tasks|schedule|home|search|trials|orders)\/(index\.html)?$/.test(location.pathname) ? "../" : "") + "trials/";
      tl.textContent = "Product trials";
      if (tk && tk.nextSibling) nav.insertBefore(tl, tk.nextSibling); else nav.appendChild(tl);
    }
    if (!Array.prototype.some.call(nav.querySelectorAll("a"), function (a) { return /\/orders\/(index\.html)?$/.test(a.pathname); })) {
      var ol = document.createElement("a"), trl = Array.prototype.find.call(nav.querySelectorAll("a"), function (a) { return /\/trials\/(index\.html)?$/.test(a.pathname); });
      ol.href = (/\/(stock|daily|attendance|calibration|transport|tasks|schedule|home|search|trials|orders)\/(index\.html)?$/.test(location.pathname) ? "../" : "") + "orders/";
      ol.textContent = "Orders";
      if (trl && trl.nextSibling) nav.insertBefore(ol, trl.nextSibling); else nav.appendChild(ol);
    }

    // Icons in front of every section link
    nav.querySelectorAll("a").forEach(function (a) {
      if (a.querySelector(".nv-i")) return;
      a.insertAdjacentHTML("afterbegin", svg(keyOf(a.pathname || a.getAttribute("href"))));
      var t = document.createElement("span"); t.className = "nv-t";
      Array.prototype.slice.call(a.childNodes).forEach(function (n) { if (n.nodeType === 3 && n.textContent.trim()) { t.textContent = n.textContent.trim(); a.replaceChild(t, n); if (!a.title) a.title = t.textContent; } });
    });

    // Too many links for the width (admin sees the most): show icons only, the current page keeps its name
    var fit = function () {
      nav.classList.remove("nv-tight");
      if (window.innerWidth > 720 && nav.scrollWidth > nav.clientWidth + 2) nav.classList.add("nv-tight");
    };
    setTimeout(fit, 0); setTimeout(fit, 400); window.addEventListener("resize", function () { clearTimeout(fit._t); fit._t = setTimeout(fit, 120); });

    // Page name beside the logo (phone)
    var cur = nav.querySelector('a[aria-current="page"] .nv-t');
    var logo = inner.querySelector(".logo");
    var curT = cur ? cur.textContent : (/\/search\/(index\.html)?$/.test(location.pathname) ? "Search" : "");
    if (logo && curT) { var pt = document.createElement("span"); pt.className = "nv-page"; pt.textContent = curT; logo.insertAdjacentElement("afterend", pt); }

    // Search button on every page (opens /search/)
    var acct = inner.querySelector(".account");
    if (!inner.querySelector(".nv-sbtn")) {
      var onSearch = /\/search\/(index\.html)?$/.test(location.pathname);
      var root = /\/(stock|daily|attendance|calibration|transport|tasks|schedule|home|search|trials|orders)\/(index\.html)?$/.test(location.pathname) ? "../" : "";
      var sl = document.createElement("a");
      sl.className = "nv-sbtn"; sl.href = root + "search/"; sl.title = "Search everything (tickets, daily report, machines, stock)";
      if (onSearch) sl.setAttribute("aria-current", "page");
      sl.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><span>Search</span>';
      inner.insertBefore(sl, acct || null);
    }

    // Account: avatar button with a menu (email, role, Users, Log out)
    if (acct) {
      var email = acct.querySelector("#userEmail"), role = acct.querySelector("#userRole");
      var btn = document.createElement("button");
      btn.type = "button"; btn.className = "nv-ava"; btn.setAttribute("aria-haspopup", "menu"); btn.setAttribute("aria-expanded", "false"); btn.title = "Account";
      btn.innerHTML = '<span class="nv-ini">·</span><svg class="nv-car" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
      var menu = document.createElement("div");
      menu.className = "nv-menu"; menu.setAttribute("role", "menu"); menu.hidden = true;
      var headEl = document.createElement("div"); headEl.className = "nv-mh";
      headEl.innerHTML = '<span class="nv-ini lg">·</span><div class="nv-mt"><b class="nv-mail"></b><span class="nv-role"></span></div>';
      menu.appendChild(headEl);
      var items = document.createElement("div"); items.className = "nv-mi";
      acct.querySelectorAll("button").forEach(function (b) {
        if (b === btn) return;
        b.classList.add("nv-item");
        if (b.hasAttribute("data-logout")) b.classList.add("out");
        items.appendChild(b);
      });
      menu.appendChild(items);
      var who = acct.querySelector(".who"); if (who) who.classList.add("nv-hide");
      acct.appendChild(btn); acct.appendChild(menu);
      function sync() {
        var e = (email && email.textContent || "").trim(), r = (role && role.textContent || "").trim();
        var local = e.split("@")[0].replace(/[._-]+/g, " ").replace(/\d+/g, " ").trim();
        var ini = local ? local.split(/\s+/).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join("") : "·";
        menu.querySelectorAll(".nv-ini").forEach(function (x) { x.textContent = ini; });
        btn.querySelector(".nv-ini").textContent = ini;
        menu.querySelector(".nv-mail").textContent = e;
        menu.querySelector(".nv-role").textContent = r ? r.charAt(0).toUpperCase() + r.slice(1) : "";
        btn.setAttribute("aria-label", "Account " + e);
      }
      sync();
      if (email && window.MutationObserver) new MutationObserver(sync).observe(email, { childList: true, characterData: true, subtree: true });
      if (role && window.MutationObserver) new MutationObserver(sync).observe(role, { childList: true, characterData: true, subtree: true });
      function openMenu(on) { menu.hidden = !on; btn.setAttribute("aria-expanded", String(on)); if (on) closeNav(); }
      btn.addEventListener("click", function (e) { e.stopPropagation(); openMenu(menu.hidden); });
      menu.addEventListener("click", function (e) { if (e.target.closest("button")) openMenu(false); });
      document.addEventListener("click", function (e) { if (!menu.hidden && !menu.contains(e.target)) openMenu(false); });
      document.addEventListener("keydown", function (e) { if (e.key === "Escape") openMenu(false); });
    }

    // Phone: menu button opens the section list as a panel under the header
    var mb = document.createElement("button");
    mb.type = "button"; mb.className = "nv-burger"; mb.setAttribute("aria-label", "Menu"); mb.setAttribute("aria-expanded", "false");
    mb.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
    inner.insertBefore(mb, inner.firstChild);
    function closeNav() { bar.classList.remove("nv-open"); mb.setAttribute("aria-expanded", "false"); }
    mb.addEventListener("click", function (e) { e.stopPropagation(); var on = !bar.classList.contains("nv-open"); bar.classList.toggle("nv-open", on); mb.setAttribute("aria-expanded", String(on)); });
    document.addEventListener("click", function (e) { if (bar.classList.contains("nv-open") && !nav.contains(e.target)) closeNav(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeNav(); });
  });
})();
