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
    schedule: '<path d="M8 3v4M16 3v4M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/>'
  };
  function keyOf(href) { var m = String(href || "").match(/(home|stock|daily|attendance|calibration|transport|tasks|schedule)\/?$/); return m ? m[1] : "machines"; }
  function svg(k) { return '<svg class="nv-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICON[k] || ICON.home) + '</svg>'; }

  window.addEventListener("DOMContentLoaded", function () {
    var bar = document.querySelector(".appbar"), inner = bar && bar.querySelector(".appbar-in"), nav = bar && bar.querySelector(".mainnav");
    if (!inner || !nav) return;
    document.body.classList.add("nv2");

    // Icons in front of every section link
    nav.querySelectorAll("a").forEach(function (a) {
      if (a.querySelector(".nv-i")) return;
      a.insertAdjacentHTML("afterbegin", svg(keyOf(a.pathname || a.getAttribute("href"))));
      var t = document.createElement("span"); t.className = "nv-t";
      Array.prototype.slice.call(a.childNodes).forEach(function (n) { if (n.nodeType === 3 && n.textContent.trim()) { t.textContent = n.textContent.trim(); a.replaceChild(t, n); } });
    });

    // Page name beside the logo (phone)
    var cur = nav.querySelector('a[aria-current="page"] .nv-t');
    var logo = inner.querySelector(".logo");
    if (logo && cur) { var pt = document.createElement("span"); pt.className = "nv-page"; pt.textContent = cur.textContent; logo.insertAdjacentElement("afterend", pt); }

    // Account: avatar button with a menu (email, role, Users, Log out)
    var acct = inner.querySelector(".account");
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
