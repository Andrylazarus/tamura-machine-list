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
  // Log out automatically after this many minutes without any click, tap, scroll or typing.
  // Set to 0 to switch automatic log out off.
  AUTO_LOGOUT_MINUTES: 60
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
  var m = path.match(/\/(stock|daily|attendance|calibration|transport|tasks|schedule|home)\/$/);
  var section = m ? m[1] : "machines";
  if (section === "home") return;
  var NAMES = { machines: "Machines", stock: "Stock", daily: "Daily report", attendance: "Attendance", calibration: "Calibration report", transport: "Transport claim", tasks: "Team tasks", schedule: "Schedule" };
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
    var spot = section === "calibration" ? document.querySelector(".bar") : (document.querySelector("#viewApp .wrap") || document.querySelector(".wrap"));
    if (spot) spot.insertBefore(nav, spot.firstChild);
  });
})();
