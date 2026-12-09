/* Tamura Service Portal — Home: one-page overview of machines, calibration, tasks, field activity and stock */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var cfg = window.APP_CONFIG || {};
  var state = { user: null, role: null, people: {} };

  var VIEWS = ["viewLogin", "viewPending", "viewApp"];
  function show(id) { VIEWS.forEach(function (v) { $(v).hidden = v !== id; }); }
  function msg(el, text) { el.textContent = text; el.className = "msg err"; el.hidden = !text; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function n(x) { return Number(x || 0).toLocaleString("en-US"); }

  // ---------- dates (local time, Asia/Jakarta for the team) ----------
  function ymd(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  var TODAY = ymd(new Date());
  function dayDiff(s) { if (!s) return null; var p = String(s).slice(0, 10).split("-").map(Number); var t = new Date(); t.setHours(0, 0, 0, 0); return Math.round((new Date(p[0], p[1] - 1, p[2]) - t) / 86400000); }
  function fmtDate(s) { var p = String(s).slice(0, 10).split("-").map(Number); return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); }
  function fmtShort(s) { var p = String(s).slice(0, 10).split("-").map(Number); return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString("en-GB", { day: "numeric", month: "short" }); }
  function hm(t) { return t ? String(t).slice(0, 5) : ""; }
  function rel(d) { if (d == null) return ""; if (d === 0) return "today"; if (d === 1) return "tomorrow"; if (d === -1) return "yesterday"; return d < 0 ? (-d) + " days ago" : "in " + d + " days"; }

  // ---------- people ----------
  function displayName(email) {
    if (!email) return "";
    var local = email.split("@")[0].replace(/[._-]+/g, " ").replace(/\d+/g, " ").trim();
    return (local || email).split(/\s+/).map(function (w) { return w[0].toUpperCase() + w.slice(1); }).join(" ");
  }
  function person(id) {
    if (!id) return "";
    var nm = state.people[id];
    if (nm) return nm.indexOf("@") > 0 || nm.indexOf(".") > 0 || /\d/.test(nm) ? displayName(nm) : nm;
    return state.user && id === state.user.id ? displayName(state.user.email) : "Former member";
  }
  function initials(s) { return (s || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join(""); }

  if (!window.supabase || !window.supabase.createClient || !cfg.SUPABASE_URL) {
    show("viewLogin"); msg($("loginMsg"), "The login service did not load. Check your internet connection and reload the page."); return;
  }
  var sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  // ---------- login ----------
  $("loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var b = $("btnLogin"); b.disabled = true; msg($("loginMsg"), "");
    sb.auth.signInWithPassword({ email: $("loginEmail").value.trim(), password: $("loginPassword").value }).then(function (res) {
      if (res.error) msg($("loginMsg"), res.error.message === "Invalid login credentials" ? "Wrong email or password." : res.error.message);
      else if (res.data && res.data.user) enter(res.data.user);
    }).finally(function () { b.disabled = false; });
  });
  document.querySelectorAll("[data-logout]").forEach(function (b) {
    b.addEventListener("click", function () { sb.auth.signOut().then(function () { location.reload(); }); });
  });
  function enter(user) {
    if (state.user && state.user.id === user.id) return;
    state.user = user;
    sb.from("profiles").select("role,email").eq("id", user.id).maybeSingle().then(function (res) {
      var role = res.data && res.data.role;
      if (window.APP_VIEW_ROLE) role = window.APP_VIEW_ROLE(role);   // admin "View as"
      if (role === "sales") { enterSales(user, role); return; }
      if (role !== "admin" && role !== "viewer") { $("pendingEmail").textContent = user.email || ""; show("viewPending"); return; }
      state.role = role;
      $("userEmail").textContent = user.email || "";
      $("userRole").textContent = role; $("userRole").className = "role " + role;
      var setOwner = function (ok) { document.querySelectorAll("[data-owner]").forEach(function (a) { a.hidden = !ok; }); };
      setOwner(role === "admin");
      if (role !== "admin" && window.APP_IS_OWNER) window.APP_IS_OWNER(user.email).then(setOwner);
      show("viewApp"); load();
      if (window.TPush) window.TPush.init(sb, $("pushCard"));
    });
  }
  show("viewLogin");
  sb.auth.getSession().then(function (r) { var s = r.data && r.data.session; if (s && s.user) enter(s.user); });
  sb.auth.onAuthStateChange(function (ev, s) {
    if (ev === "SIGNED_OUT") { state.user = null; show("viewLogin"); }
    else if (ev === "SIGNED_IN" && s && s.user) setTimeout(function () { enter(s.user); }, 0);
  });

  // ---------- data ----------
  function rows(res) { return res && !res.error ? (res.data || []) : null; }
  function load() {
    var now = new Date();
    var hr = now.getHours();
    $("today").textContent = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    return Promise.all([
      sb.rpc("people"),
      sb.from("machines").select("id,customer,brand,kind,model,serial,line,next_cal,status").range(0, 9999),
      sb.from("tasks").select("id,num,kind,title,status,priority,due,customer,assignee,assignee_label").range(0, 4999),
      sb.from("stock_items").select("id,kind,brand,model,name,part_no,qty,min_qty,unit").range(0, 9999),
      sb.from("daily_reports").select("*").eq("report_date", TODAY).order("start_time", { ascending: true, nullsFirst: false })
    ]).then(function (out) {
      var pp = rows(out[0]); if (pp) pp.forEach(function (u) { state.people[u.id] = u.name; });
      var first = (person(state.user.id) || "").split(" ")[0];
      $("greet").textContent = (hr < 11 ? "Good morning" : hr < 15 ? "Good afternoon" : hr < 18 ? "Good evening" : "Good evening") + (first ? ", " + first : "");
      var machines = rows(out[1]), tasks = rows(out[2]), stock = rows(out[3]), daily = rows(out[4]);
      var missing = [];
      if (!machines) missing.push("machines");
      renderMachines(machines || []);
      renderTasks(tasks); renderStock(stock); renderDaily(daily);
      $("banner").hidden = !missing.length;
      if (missing.length) $("banner").textContent = "Could not load " + missing.join(", ") + ". Check your connection and reload the page.";
      $("updated").textContent = "Updated " + new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) + " · refreshes when you come back to this tab";
    });
  }
  document.addEventListener("visibilitychange", function () { if (!document.hidden && state.role) (state.role === "sales" ? loadSales : load)(); });

  // ---------- Home for sales accounts: product trials only (supabase/sales.sql) ----------
  function enterSales(user, role) {
    state.role = role;
    window.APP_FOR_SALES && window.APP_FOR_SALES(role);
    $("userEmail").textContent = user.email || "";
    $("userRole").textContent = role; $("userRole").className = "role " + role;
    $("salesHome").hidden = false;
    var eb = document.querySelector(".hero .eyebrow"); if (eb) eb.textContent = "PT. Tamura Trade Indonesia · Sales";
    show("viewApp"); loadSales();
    if (window.TPush) window.TPush.init(sb, $("pushCard"), { sales: true });
  }
  var SG = { pending: "pending", sample: "pending", running: "pending", good: "good", quotation: "good", po: "good", ng: "ng", lost: "ng" };
  function loadSales() {
    var now = new Date(), hr = now.getHours();
    $("today").textContent = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    return Promise.all([
      sb.rpc("trial_members"),
      sb.from("product_trials").select("id,customer,product,status,next_action,remarks,customer_pic,owner,follow_up,monthly_qty,monthly_unit").order("follow_up", { ascending: true, nullsFirst: false }),
      sb.from("tasks").select("id,status,assignee,created_by,kind,due").neq("status", "done").range(0, 4999)
    ]).then(function (out) {
      (rows(out[0]) || []).forEach(function (m) { var nm = (m.name || "").trim(); state.people[m.id] = nm || displayName(m.email); });
      var first = (person(state.user.id) || "").split(" ")[0];
      $("greet").textContent = (hr < 11 ? "Good morning" : hr < 15 ? "Good afternoon" : "Good evening") + (first ? ", " + first : "");
      var list = rows(out[1]);
      if (!list) { $("banner").hidden = false; $("banner").textContent = "Product trials are not available yet. Ask the admin to run supabase/trials.sql and supabase/sales.sql."; return; }
      $("banner").hidden = true;
      var c = { cust: {}, total: list.length, good: 0, po: 0, ng: 0, pending: 0, late: 0 };
      list.forEach(function (r) { c.cust[r.customer] = 1; c[SG[r.status] || "pending"]++; if (r.status === "po") c.po++; });
      var k = function (v, label, cls, hint) { return '<a class="kpi ' + cls + '" href="../trials/"><span class="k">' + label + '</span><span class="v">' + v + '</span><span class="h">' + hint + "</span></a>"; };
      var due = list.filter(function (r) { return r.follow_up && SG[r.status] !== "ng" && dd(r.follow_up) <= 7; }).sort(function (a, b) { return a.follow_up.localeCompare(b.follow_up); });
      var late = due.filter(function (r) { return dd(r.follow_up) < 0; }).length;
      $("sKpis").innerHTML = k(Object.keys(c.cust).length, "Customers", "", c.total + " trials") + k(c.good, "Trial good", "ok", c.po + " with PO closed") +
        k(c.pending, "Pending trial", "warn", "still to win") + k(c.ng, "Trial NG / lost", "bad", "&nbsp;") + k(due.length, "Follow-ups this week", late ? "bad" : "", late ? late + " late" : "&nbsp;");
      var tk = (rows(out[2]) || []).filter(function (t) { return t.kind !== "activity" && (t.assignee === state.user.id || t.created_by === state.user.id); });
      if (rows(out[2])) $("sKpis").insertAdjacentHTML("beforeend", '<a class="kpi" href="../tasks/"><span class="k">My open tickets</span><span class="v">' + tk.length + '</span><span class="h">' +
        (tk.filter(function (t) { return t.due && dd(t.due) < 0; }).length ? tk.filter(function (t) { return t.due && dd(t.due) < 0; }).length + " past work date" : "assigned to or made by you") + "</span></a>");
      $("sFollow").innerHTML = due.length ? due.map(function (r) {
        var n = dd(r.follow_up), w = n < 0 ? ["late", (-n) + "d late"] : n === 0 ? ["today", "Today"] : n === 1 ? ["soon", "Tomorrow"] : ["soon", "In " + n + " days"];
        return '<a class="s-fu' + (r.owner === state.user.id ? " mine" : "") + '" href="../trials/?id=' + encodeURIComponent(r.id) + '"><span class="w ' + w[0] + '">' + w[1] + '</span><span class="t"><b>' + esc(r.customer) + " · " + esc(r.product) + "</b>" +
          esc(r.next_action || r.remarks || "Follow up") + "<span>" + esc([r.customer_pic, r.owner ? "by " + person(r.owner) : ""].filter(Boolean).join(" · ")) + "</span></span></a>";
      }).join("") : '<p class="s-empty">No follow-ups in the next 7 days. Set a next follow-up date on each open trial.</p>';
      var prods = {}; list.forEach(function (r) { if (r.monthly_qty == null || r.monthly_qty === "") return; var p = prods[r.product] = prods[r.product] || { po: {}, op: {} }; var u = r.monthly_unit || "";
        if (r.status === "po") p.po[u] = (p.po[u] || 0) + Number(r.monthly_qty); else if (SG[r.status] !== "ng") p.op[u] = (p.op[u] || 0) + Number(r.monthly_qty); });
      var fmt = function (o) { var ks = Object.keys(o); return ks.length ? ks.map(function (u) { return Number(o[u]).toLocaleString("en-US", { maximumFractionDigits: 2 }) + (u ? " " + u : ""); }).join(" + ") : "–"; };
      var names = Object.keys(prods);
      $("sNeed").innerHTML = names.length ? names.map(function (p) { return '<div class="s-nd"><b>' + esc(p) + '</b><span class="po"><small>PO closed</small>' + esc(fmt(prods[p].po)) + '</span><span class="op"><small>Still to win</small>' + esc(fmt(prods[p].op)) + "</span></div>"; }).join("")
        : '<p class="s-empty">No monthly need filled in yet.</p>';
      $("updated").textContent = "Updated " + new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) + " · refreshes when you come back to this tab";
    });
  }
  function dd(s) { var p = s.split("-").map(Number), t = new Date(); return Math.round((new Date(p[0], p[1] - 1, p[2]) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5); }

  // ---------- machines & calibration ----------
  function renderMachines(all) {
    var list = all.filter(function (m) { return m.status !== "pending"; });
    var pending = all.length - list.length;
    var customers = new Set(list.map(function (m) { return (m.customer || "").trim().toLowerCase(); }).filter(Boolean));
    $("kMach").textContent = n(list.length);
    $("kMachH").textContent = "at " + n(customers.size) + " customers";
    var over = [], due = [];
    list.forEach(function (m) { var d = dayDiff(m.next_cal); if (d == null) return; if (d < 0) over.push(m); else if (d <= 30) due.push(m); });
    $("kOver").textContent = n(over.length);
    $("kDue").textContent = n(due.length);
    $("pendingBar").hidden = !(state.role === "admin" && pending);
    if (pending) $("pendingText").textContent = pending + (pending === 1 ? " new machine is" : " new machines are") + " waiting for your approval.";

    var soon = over.concat(due).sort(function (a, b) { return a.next_cal < b.next_cal ? -1 : 1; }).slice(0, 7);
    $("calList").innerHTML = soon.length ? '<ul class="rows">' + soon.map(function (m) {
      var d = dayDiff(m.next_cal), late = d < 0;
      return '<li class="r"><div class="r-main"><b>' + esc(m.customer || "–") + '</b><span>' + esc([m.brand, m.kind, m.model].filter(Boolean).join(" · ") || "Machine") + (m.serial ? ' <span class="mono">' + esc(m.serial) + '</span>' : "") + '</span></div>' +
        '<div class="r-side"><span class="pill ' + (late ? "bad" : "warn") + '">' + (late ? "Overdue" : "Due") + '</span><span class="r-date">' + esc(fmtShort(m.next_cal)) + ' · ' + rel(d) + '</span></div></li>';
    }).join("") + '</ul>' + (over.length + due.length > soon.length ? '<p class="p-foot">+ ' + (over.length + due.length - soon.length) + ' more on the Machines page</p>' : "")
      : empty("No calibration due in the next 30 days.", "ok");

    var by = {};
    list.forEach(function (m) { var b = (m.brand || "").trim() || "No brand"; by[b] = (by[b] || 0) + 1; });
    var brands = Object.keys(by).map(function (k) { return [k, by[k]]; }).sort(function (a, b) { return b[1] - a[1]; });
    var top = brands.slice(0, 6), rest = brands.slice(6).reduce(function (s, x) { return s + x[1]; }, 0);
    if (rest) top.push(["Other brands", rest]);
    var max = top.reduce(function (s, x) { return Math.max(s, x[1]); }, 0) || 1;
    $("brandNote").textContent = brands.length ? brands.length + (brands.length === 1 ? " brand" : " brands") : "";
    $("brandList").innerHTML = top.length ? '<ul class="bars" role="list">' + top.map(function (x) {
      var pct = Math.round(x[1] / list.length * 100);
      return '<li title="' + esc(x[0]) + ': ' + x[1] + ' machines (' + pct + '%)"><span class="b-l">' + esc(x[0]) + '</span><span class="b-t"><span class="b-f" style="width:' + Math.max(2, x[1] / max * 100) + '%"></span></span><span class="b-v">' + n(x[1]) + '</span></li>';
    }).join("") + '</ul>' : empty("No machines yet.");
  }

  // ---------- tasks ----------
  var PRI = { high: 0, medium: 1, low: 2 }, PRI_L = { high: "High", medium: "Medium", low: "Low" };
  var ST_L = { todo: "To do", progress: "In progress", waiting: "Waiting", done: "Done" };
  function code(t) { return "TSK-" + String(t.num || 0).padStart(3, "0"); }
  function renderTasks(tasks) {
    if (!tasks) { $("kTask").textContent = "–"; $("taskList").innerHTML = empty("Team tasks could not be loaded."); return; }
    var open = tasks.filter(function (t) { return t.kind !== "activity" && t.status !== "done"; });
    var overdue = open.filter(function (t) { var d = dayDiff(t.due); return d != null && d < 0; });
    var mine = open.filter(function (t) { return t.assignee === state.user.id; });
    $("kTask").textContent = n(open.length);
    $("kTaskH").innerHTML = overdue.length ? '<span class="t-bad">' + overdue.length + ' overdue</span> · ' + mine.length + ' assigned to you' : mine.length + " assigned to you";
    // Overdue first, then nearest due date, then priority; at most 6
    var list = open.slice().sort(function (a, b) {
      var ad = a.due || "9999", bd = b.due || "9999";
      if (ad !== bd) return ad < bd ? -1 : 1;
      return (PRI[a.priority] || 1) - (PRI[b.priority] || 1);
    }).slice(0, 6);
    $("taskList").innerHTML = list.length ? '<ul class="rows">' + list.map(function (t) {
      var d = dayDiff(t.due), who = t.assignee ? person(t.assignee) : (t.assignee_label || "Unassigned");
      var dueCls = d == null ? "none" : d < 0 ? "bad" : d <= 2 ? "warn" : "none";
      var dueTxt = d == null ? "No due date" : d < 0 ? "Overdue " + (-d) + "d" : d === 0 ? "Due today" : "Due " + fmtShort(t.due);
      return '<li><a class="r link pri-' + esc(t.priority || "medium") + '" href="../tasks/?task=' + code(t) + '">' +
        '<div class="r-main"><span class="r-top"><span class="mono">' + code(t) + '</span><span class="st st-' + esc(t.status) + '">' + esc(ST_L[t.status] || t.status) + '</span></span>' +
        '<b>' + esc(t.title) + '</b><span>' + esc([t.customer, who + (t.assignee === state.user.id ? " (you)" : "")].filter(Boolean).join(" · ")) + '</span></div>' +
        '<div class="r-side"><span class="pill ' + dueCls + '">' + dueTxt + '</span><span class="r-date">' + (PRI_L[t.priority] || "Medium") + ' priority</span></div></a></li>';
    }).join("") + '</ul>' + (open.length > list.length ? '<p class="p-foot">+ ' + (open.length - list.length) + ' more open tasks</p>' : "")
      : empty("No open tasks. Nice work.", "ok");
  }

  // ---------- stock ----------
  function renderStock(stock) {
    if (!stock) { $("kStock").textContent = "–"; $("stockList").innerHTML = empty("Stock could not be loaded."); return; }
    var outs = stock.filter(function (s) { return Number(s.qty) === 0; });
    var low = stock.filter(function (s) { return Number(s.qty) > 0 && Number(s.min_qty) > 0 && Number(s.qty) <= Number(s.min_qty); });
    $("kStock").textContent = n(outs.length + low.length);
    $("kStockH").textContent = outs.length + " out · " + low.length + " low, of " + n(stock.length) + " items";
    var list = outs.concat(low).sort(function (a, b) { return (Number(a.qty) - Number(a.min_qty)) - (Number(b.qty) - Number(b.min_qty)); }).slice(0, 6);
    $("stockList").innerHTML = list.length ? '<ul class="rows">' + list.map(function (s) {
      var out = Number(s.qty) === 0;
      return '<li class="r"><div class="r-main"><b>' + esc(s.name) + '</b><span>' + esc([s.brand, s.model].filter(Boolean).join(" · ")) + (s.part_no ? ' <span class="mono">' + esc(s.part_no) + '</span>' : "") + '</span></div>' +
        '<div class="r-side"><span class="pill ' + (out ? "bad" : "warn") + '">' + (out ? "Out of stock" : "Low") + '</span><span class="r-date">' + n(s.qty) + " " + esc(s.unit || "pcs") + (Number(s.min_qty) ? " · min " + n(s.min_qty) : "") + '</span></div></li>';
    }).join("") + '</ul>' : empty("Everything is in stock.", "ok");
  }

  // ---------- daily report: today ----------
  var DST = { done: ["ok", "Done"], ongoing: ["warn", "Ongoing"], pending: ["none", "Pending"] };
  function renderDaily(daily) {
    if (!daily) { $("dayList").innerHTML = empty("The daily report could not be loaded."); return; }
    daily = daily.filter(function (r) { return (r.report_kind || "day") === "day"; });
    if (!daily.length) {
      $("dayList").innerHTML = empty("No activity has been reported yet today.", null, '<a class="btn" href="../daily/">Add today\'s activity</a>');
      return;
    }
    var engineers = new Set(daily.map(function (r) { return r.created_by; }));
    var custs = new Set(daily.map(function (r) { return (r.customer || "").trim(); }).filter(Boolean));
    $("dayList").innerHTML = '<p class="p-sum">' + engineers.size + (engineers.size === 1 ? " engineer" : " engineers") + ' · ' + daily.length + (daily.length === 1 ? " activity" : " activities") + (custs.size ? ' · ' + custs.size + (custs.size === 1 ? " customer" : " customers") : "") + '</p>' +
      '<ul class="rows">' + daily.slice(0, 8).map(function (r) {
        var name = person(r.created_by) || "Someone", st = DST[r.status] || DST.done;
        var time = r.start_time ? hm(r.start_time) + (r.end_time ? "–" + hm(r.end_time) : "") : "";
        return '<li class="r"><span class="ava" aria-hidden="true">' + esc(initials(name)) + '</span><div class="r-main"><b>' + esc(name) + (r.customer ? ' <span class="at">at</span> ' + esc(r.customer) : "") + '</b>' +
          '<span>' + esc([r.activity_type, r.machine].filter(Boolean).join(" · ")) + (r.description ? (r.activity_type || r.machine ? " — " : "") + esc(String(r.description).slice(0, 140)) : "") + '</span></div>' +
          '<div class="r-side"><span class="pill ' + st[0] + '">' + st[1] + '</span>' + (time ? '<span class="r-date mono">' + time + '</span>' : "") + '</div></li>';
      }).join("") + '</ul>' + (daily.length > 8 ? '<p class="p-foot">+ ' + (daily.length - 8) + ' more on the Daily report</p>' : "");
  }

  function empty(text, kind, extra) {
    return '<div class="empty' + (kind ? " " + kind : "") + '">' + (kind === "ok" ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/></svg>' : "") + '<span>' + esc(text) + '</span>' + (extra || "") + '</div>';
  }
})();
