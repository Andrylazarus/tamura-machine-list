/* Tamura Daily Report — each engineer's activities, day by day (Supabase auth + database) */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var cfg = window.APP_CONFIG || {};
  var ST_LABEL = { done: "Done", ongoing: "Ongoing", pending: "Pending" }, ST_PILL = { done: "ok", ongoing: "warn", pending: "none" };
  var FACETS = [{ k: "by", label: "Engineer" }, { k: "customer", label: "Customer" }, { k: "type", label: "Type of activity" }, { k: "status", label: "Status" }];
  var KIND_LABEL = { day: "Daily", week: "Weekly" };
  var NCOLS = 10;

  var state = { docs: new Map(), q: "", group: "date", range: "last7", from: "", to: "", shut: new Set(), shutFacet: {},
                sel: { by: new Set(), kind: new Set(), customer: new Set(), type: new Set(), status: new Set() },
                people: {}, machines: [], role: null, user: null, ready: false, channel: null, view: "day" };
  function isAdmin() { return state.role === "admin"; }
  function canEdit(m) { return isAdmin() || (!!m && !!state.user && m.by === state.user.id); }

  var VIEWS = ["viewLogin", "viewPending", "viewApp"];
  function show(id) { VIEWS.forEach(function (v) { $(v).hidden = v !== id; }); }
  function msg(el, text, kind) { el.textContent = text; el.className = "msg " + (kind || "err"); el.hidden = !text; }
  function toast(t) { var el = $("toast"); el.textContent = t; el.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(function () { el.hidden = true; }, 3500); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function natural(a, b) { return String(a || "").localeCompare(String(b || ""), undefined, { numeric: true, sensitivity: "base" }); }
  function errText(err) {
    var m = (err && (err.message || err.details)) || String(err);
    if (/report_kind/.test(m)) return "Weekly reports are not switched on yet. An admin has to run supabase/daily.sql again in the Supabase SQL Editor.";
    if (err && (err.code === "42501" || /row-level security|permission/i.test(m))) return isAdmin()
      ? "Saving for another engineer is not switched on yet. Run supabase/daily.sql again in the Supabase SQL Editor."
      : "You don't have permission for this. You can only change your own activities.";
    return m;
  }

  // ---------- dates (always the person's local calendar day) ----------
  function iso(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function parse(s) { var p = String(s).split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function fmtDay(s) { return parse(s).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }); }
  function fmtShort(s) { return parse(s).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }); }
  function bounds() {
    var t = new Date(), today = iso(t), r = state.range;
    if (r === "today") return [today, today];
    if (r === "week") { var mon = addDays(t, -((t.getDay() + 6) % 7)); return [iso(mon), iso(addDays(mon, 6))]; }
    if (r === "last7") return [iso(addDays(t, -6)), today];
    if (r === "last30") return [iso(addDays(t, -29)), today];
    if (r === "month") return [iso(new Date(t.getFullYear(), t.getMonth(), 1)), iso(new Date(t.getFullYear(), t.getMonth() + 1, 0))];
    if (r === "lastmonth") return [iso(new Date(t.getFullYear(), t.getMonth() - 1, 1)), iso(new Date(t.getFullYear(), t.getMonth(), 0))];
    var a = state.from || today, b = state.to || a; return a <= b ? [a, b] : [b, a];
  }
  function hours(m) {
    if (!m.start || !m.end) return 0;
    var a = m.start.split(":"), b = m.end.split(":"), mins = (+b[0] * 60 + +b[1]) - (+a[0] * 60 + +a[1]);
    if (mins < 0) mins += 1440;   // finished after midnight
    return mins / 60;
  }
  function fmtHours(h) { return h ? (Math.round(h * 10) / 10) + " h" : ""; }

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
      if (window.APP_FOR_SALES && window.APP_FOR_SALES(role)) return;   // sales: no calibration report, transport, schedule, attendance
      if (role !== "admin" && role !== "viewer" && role !== "sales") { $("pendingEmail").textContent = user.email || ""; show("viewPending"); return; }
      state.role = role;
      $("userEmail").textContent = user.email || "";
      $("userRole").textContent = role; $("userRole").className = "role " + role;
      document.querySelectorAll("[data-owner]").forEach(function (a) { a.hidden = !isAdmin(); });
      if (!isAdmin() && window.APP_IS_OWNER) window.APP_IS_OWNER(user.email).then(function (ok) {
        document.querySelectorAll("[data-owner]").forEach(function (a) { a.hidden = !ok; });
      });
      show("viewApp"); loadLookups(); load(); subscribe();
    });
  }
  show("viewLogin");
  sb.auth.getSession().then(function (r) { var s = r.data && r.data.session; if (s && s.user) enter(s.user); });
  sb.auth.onAuthStateChange(function (ev, s) {
    if (ev === "SIGNED_OUT") { state.user = null; show("viewLogin"); }
    else if (ev === "SIGNED_IN" && s && s.user) setTimeout(function () { enter(s.user); }, 0);
  });

  // ---------- data ----------
  function fromRow(r) {
    return { _id: r.id, date: r.report_date, start: (r.start_time || "").slice(0, 5), end: (r.end_time || "").slice(0, 5),
      customer: r.customer || "", location: r.location || "", type: r.activity_type || "", machine: r.machine || "",
      problem: r.problem || "", description: r.description || "", status: ST_LABEL[r.status] ? r.status : "done", next: r.next_action || "",
      by: r.created_by || "", updatedAt: r.updated_at, kind: r.report_kind === "week" ? "week" : "day",
      photos: Array.isArray(r.photos) ? r.photos.filter(function (p) { return typeof p === "string"; }) : [],
      taskId: r.task_id || "" };
  }
  // A weekly entry covers Monday (its date) to Sunday; it shows when that week overlaps the period
  function weekEnd(m) { return iso(addDays(parse(m.date), 6)); }
  function inRange(m, b) { return m.kind === "week" ? (m.date <= b[1] && weekEnd(m) >= b[0]) : (m.date >= b[0] && m.date <= b[1]); }
  function weekText(d, long) { var a = parse(d), e = addDays(a, 6), o = { day: "numeric", month: "short" }; return a.toLocaleDateString("en-GB", long ? { weekday: "short", day: "numeric", month: "short" } : o) + " – " + e.toLocaleDateString("en-GB", long ? { weekday: "short", day: "numeric", month: "short", year: "numeric" } : o); }
  function sortKey(m) { return m.date + (m.kind === "week" ? "W" : ""); }
  // Names for the Engineer column, and customers / machines from the Machine List as suggestions
  // ---------- link an activity to a Team Task (needs supabase/daily-task-link.sql) ----------
  state.tasks = []; state.taskLink = false;
  var TASK_TYPE = { "Calibration": "Calibration", "Training": "Training", "Machine programming": "Programming", "Repair / troubleshooting": "Troubleshooting", "Customer visit": "Service / repair", "Admin": "Office work", "Report": "Office work" };
  function taskCode(t) { return "TSK-" + String(t.num || 0).padStart(3, "0"); }
  function taskById(id) { for (var i = 0; i < state.tasks.length; i++) if (state.tasks[i].id === id) return state.tasks[i]; return null; }
  function loadTasks() {
    return Promise.all([
      sb.from("daily_reports").select("task_id").limit(1),
      sb.from("tasks").select("id,num,title,details,customer,category,status,assignee,kind").eq("kind", "task").order("num", { ascending: false }).range(0, 1999)
    ]).then(function (r) {
      state.taskLink = !r[0].error && !r[1].error;
      state.tasks = r[1].error ? [] : (r[1].data || []);
      $("e_tlinkSet").hidden = !state.taskLink;
      if (state.docs && state.docs.size) render();
    }, function () { state.taskLink = false; });
  }
  function taskOptions(engineer, current) {
    var open = state.tasks.filter(function (t) { return t.status !== "done" || t.id === current; });
    var mine = open.filter(function (t) { return t.assignee === engineer; }), rest = open.filter(function (t) { return t.assignee !== engineer; });
    var opt = function (t) { return '<option value="' + esc(t.id) + '">' + esc(taskCode(t) + " · " + t.title + (t.customer ? " — " + t.customer : "") + (t.status === "done" ? " (done)" : "")) + '</option>'; };
    return '<option value="">Choose a Team Task…</option>' +
      (mine.length ? '<optgroup label="Assigned to ' + esc(engineer === (state.user && state.user.id) ? "me" : who(engineer)) + '">' + mine.map(opt).join("") + '</optgroup>' : '') +
      (rest.length ? '<optgroup label="Other open tasks">' + rest.map(opt).join("") + '</optgroup>' : '') +
      (!open.length ? '<option value="" disabled>No open tasks</option>' : '');
  }
  function tlinkHtml() {
    return '<div class="tlink-seg" role="radiogroup" aria-label="Activity source">' +
        '<button type="button" role="radio" data-tm="own" aria-checked="true"><b>Write my own</b><small>Activity not in Team Task</small></button>' +
        '<button type="button" role="radio" data-tm="task" aria-checked="false"><b>From Team Task</b><small>Link it to a ticket</small></button></div>' +
      '<select data-x="task" aria-label="Team Task" hidden></select>' +
      '<label class="tlink-post" hidden><input type="checkbox" data-x="post"> Also add this to the ticket as an update (the team gets an email)</label>';
  }
  function engineerNow() { return isAdmin() && $("e_by").value ? $("e_by").value : (editing ? editing.by : state.user.id); }
  function setupTlink(box, taskId, enabled) {
    box.innerHTML = tlinkHtml();
    var sel = box.querySelector("[data-x=task]");
    sel.innerHTML = taskOptions(engineerNow(), taskId);
    setTlinkMode(box, taskId ? "task" : "own");
    sel.value = taskId || "";
    box.querySelectorAll("button,select,input").forEach(function (el) { el.disabled = !enabled; });
  }
  function setTlinkMode(box, mode) {
    box.querySelectorAll("[data-tm]").forEach(function (b) { b.setAttribute("aria-checked", String(b.dataset.tm === mode)); });
    box.querySelector("[data-x=task]").hidden = mode !== "task";
    box.querySelector(".tlink-post").hidden = mode !== "task";
    box.dataset.mode = mode;
  }
  function tlinkValue(box) { return box && box.dataset.mode === "task" ? box.querySelector("[data-x=task]").value : ""; }
  // Picking a task fills customer and problem from the task, and the type when it is still empty
  function fillFromTask(box, t) {
    var x = box.closest(".xact"), f = function (k) { return x ? x.querySelector("[data-x=" + k + "]") : $("e_" + k); };
    if (t.customer) { f("customer").value = t.customer; if (!x) machineList(); }
    if (!f("type").value && TASK_TYPE[t.category]) f("type").value = TASK_TYPE[t.category];
    if (t.details) f("problem").value = t.details.slice(0, 2000);   // Problem follows the linked task
    var d = f("description"); if (d && !d.value) d.placeholder = "What did you do on " + taskCode(t) + " (" + t.title + ")?";
  }
  $("editForm").addEventListener("click", function (e) {
    var b = e.target.closest("[data-tm]"); if (!b || b.disabled) return;
    var box = b.closest("[data-x=tlink]"); setTlinkMode(box, b.dataset.tm);
    if (b.dataset.tm === "task") setTimeout(function () { box.querySelector("[data-x=task]").focus(); }, 30);
  });
  $("editForm").addEventListener("change", function (e) {
    if (e.target.matches("[data-x=task]")) { var t = taskById(e.target.value); if (t) fillFromTask(e.target.closest("[data-x=tlink]"), t); }
  });
  $("e_by").addEventListener("change", function () {
    document.querySelectorAll("#dlgEdit [data-x=tlink]").forEach(function (box) {
      var sel = box.querySelector("[data-x=task]"); if (!sel) return; var v = sel.value; sel.innerHTML = taskOptions(engineerNow(), v); sel.value = v;
    });
  });
  // After saving: post the activity to the linked ticket's discussion when asked (task_notes → ticket email)
  function postToTickets(saved, posts) {
    var notes = [];
    saved.forEach(function (r, i) {
      if (!posts[i] || !r.task_id) return;
      var st = ST_LABEL[r.status] || "";
      var head = (r.report_kind === "week" ? "Weekly report, " + weekText(r.report_date) : "Daily report, " + fmtShort(r.report_date)) +
        (r.created_by && state.user && r.created_by !== state.user.id ? " (" + who(r.created_by) + ")" : "") + (st ? " · " + st : "");
      var body = head + "\n" + (r.problem ? "Problem: " + r.problem + "\n" : "") + "What was done: " + r.description + (r.next_action ? "\nNext action: " + r.next_action : "");
      notes.push({ task_id: r.task_id, body: body.slice(0, 2000) });
    });
    if (!notes.length) return Promise.resolve(0);
    return sb.from("task_notes").insert(notes).then(function (res) { if (res.error) { toast("Saved, but could not add it to the ticket: " + errText(res.error)); return -1; } return notes.length; });
  }

  function loadLookups() {
    loadTasks();
    sb.rpc("people").then(function (pp) {
      if (!pp.error) return (pp.data || []).map(function (u) { return { id: u.id, name: u.name }; });
      // people() comes with supabase/permissions.sql; without it, take the names from the task board's member list
      return sb.rpc("team_members").then(function (tm) {
        return tm.error ? [] : (tm.data || []).map(function (u) {
          var n = String(u.email || "").split("@")[0].replace(/[._-]+/g, " ").trim();
          return { id: u.id, name: n.replace(/\b[a-z]/g, function (ch) { return ch.toUpperCase(); }) };
        });
      });
    }).then(function (list) {
      if (!list.length) return;
      var p = {}; list.forEach(function (u) { if (u.name) p[u.id] = u.name; }); state.people = p;
      if (state.ready) { render(); todayBar(); }
    });
    sb.from("machines").select("customer,location,brand,model,serial").range(0, 4999).then(function (res) {
      if (res.error) return; state.machines = res.data || []; fillLists();
    });
  }
  var loadSeq = 0;
  function load() {
    var b = bounds(), seq = ++loadSeq;
    return sb.from("daily_reports").select("*").gte("report_date", iso(addDays(parse(b[0]), -6))).lte("report_date", b[1]).order("report_date", { ascending: false }).range(0, 4999).then(function (res) {
      if (seq !== loadSeq) return;
      state.ready = true;
      if (res.error) {
        $("banner").hidden = false;
        $("banner").textContent = /relation|does not exist|schema cache/i.test(res.error.message)
          ? "The daily report is not set up yet. Run supabase/daily.sql once in the Supabase SQL Editor, then reload this page."
          : "Could not load the daily report: " + res.error.message;
        $("btnAdd").hidden = true; render(); return;
      }
      $("banner").hidden = true; $("btnAdd").hidden = false;
      var m = new Map(); res.data.forEach(function (r) { var o = fromRow(r); if (inRange(o, b)) m.set(o._id, o); });
      state.docs = m; render(); todayBar();
    });
  }
  // For the admin: who has and hasn't written anything today
  function todayBar() {
    var bar = $("todayBar");
    if (!isAdmin()) { bar.hidden = true; return; }
    var today = iso(new Date());
    sb.from("daily_reports").select("created_by").eq("report_date", today).then(function (res) {
      if (res.error) { bar.hidden = true; return; }
      var ids = Object.keys(state.people); if (!ids.length) { bar.hidden = true; return; }
      var done = {}; (res.data || []).forEach(function (r) { done[r.created_by] = 1; });
      var missing = ids.filter(function (id) { return !done[id]; }).map(function (id) { return state.people[id]; }).sort(natural);
      bar.hidden = false;
      bar.textContent = "Today: " + (ids.length - missing.length) + " of " + ids.length + " accounts have reported." + (missing.length ? " Not yet: " + missing.join(", ") + "." : "");
    });
  }
  var reloadTimer;
  function subscribe() {
    if (state.channel) return;
    state.channel = sb.channel("daily-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "daily_reports" }, function () { clearTimeout(reloadTimer); reloadTimer = setTimeout(load, 600); })
      .subscribe();
  }

  // ---------- helpers ----------
  // Daily and weekly entries are shown on separate tabs
  function all() { return Array.from(state.docs.values()).filter(function (m) { return m.kind === state.view; }); }
  function who(id) { if (!id) return "Former user"; return state.people[id] || (state.user && id === state.user.id ? "You" : "Unknown user"); }
  function fval(m, k) { return (m[k] || "").trim(); }
  function flabel(k, v) { return k === "by" ? who(v) : k === "status" ? ST_LABEL[v] : k === "kind" ? KIND_LABEL[v] : (v || "Not set"); }
  function matches(m, skip) {
    for (var i = 0; i < FACETS.length; i++) { var k = FACETS[i].k, s = state.sel[k]; if (k !== skip && s.size && !s.has(fval(m, k))) return false; }
    var q = state.q.trim().toLowerCase();
    if (q && !window.APP_MATCH([m.problem, m.description, m.customer, m.location, m.machine, m.type, m.next, who(m.by)].join(" · "), q)) return false;
    return true;
  }
  function filtered() { return all().filter(function (m) { return matches(m); }); }
  function options(arr) { return arr.map(function (v) { return '<option value="' + esc(v) + '">'; }).join(""); }
  function distinct(arr) { var o = {}; arr.forEach(function (v) { v = String(v || "").trim(); if (v) o[v] = 1; }); return Object.keys(o).sort(natural); }
  function fillLists() {
    var docs = all();
    $("custList").innerHTML = options(distinct(state.machines.map(function (x) { return x.customer; }).concat(docs.map(function (d) { return d.customer; }), ["Office"])));
    $("locList").innerHTML = options(distinct(state.machines.map(function (x) { return x.location; }).concat(docs.map(function (d) { return d.location; }))));
    machineList();
  }
  // Machines of the chosen customer first; all machines when no customer is typed
  function machineList() {
    var c = $("e_customer").value.trim().toLowerCase();
    var ms = state.machines.filter(function (x) { return !c || String(x.customer || "").toLowerCase() === c; });
    $("machList").innerHTML = options(distinct(ms.map(function (x) { return [x.brand, x.model, x.serial].filter(Boolean).join(" "); })).slice(0, 400));
  }
  $("e_customer").addEventListener("input", machineList);

  try { var pv = JSON.parse(localStorage.getItem("tml.daily") || "null"); if (pv) { if (pv.group != null) state.group = pv.group; if (pv.range && pv.range !== "custom") state.range = pv.range; } } catch (e) {}
  function savePrefs() { try { localStorage.setItem("tml.daily", JSON.stringify({ group: state.group, range: state.range, view: state.view })); } catch (e) {} }
  // Link from Search: ?date=YYYY-MM-DD shows that day, ?q= fills the search box
  (function () {
    var u = new URLSearchParams(location.search), dt = u.get("date"), uq = u.get("q");
    if (dt && /^\d{4}-\d{2}-\d{2}$/.test(dt)) { state.range = "custom"; state.from = state.to = dt; $("customRange").hidden = false; $("fFrom").value = $("fTo").value = dt; }
    if (uq) { state.q = uq; $("q").value = uq; }
  })();
  $("fGroup").value = state.group; $("fRange").value = state.range;

  // ---------- render ----------
  function renderFacets(list) {
    var html = "";
    FACETS.forEach(function (f) {
      var k = f.k, sel = state.sel[k], counts = {}, vals = {};
      list.forEach(function (m) { vals[fval(m, k)] = 1; if (matches(m, k)) { var v = fval(m, k); counts[v] = (counts[v] || 0) + 1; } });
      var keys = Object.keys(vals).sort(function (a, b) { return (a === "") - (b === "") || natural(flabel(k, a), flabel(k, b)); });
      if (!keys.length) return;
      html += '<details class="facet" data-f="' + k + '"' + (state.shutFacet[k] ? '' : ' open') + '><summary><span>' + f.label + (sel.size ? '<span class="sel">' + sel.size + ' selected</span>' : '') + '</span></summary><div class="facet-list">';
      keys.forEach(function (v) {
        var n = counts[v] || 0;
        html += '<label class="opt' + (n ? '' : ' zero') + '"><input type="checkbox" data-f="' + k + '" data-v="' + esc(v) + '"' + (sel.has(v) ? ' checked' : '') + '><span class="t">' + esc(flabel(k, v)) + '</span><span class="n">' + n + '</span></label>';
      });
      html += '</div></details>';
    });
    $("facetBody").innerHTML = html;
  }
  function rowHtml(m) {
    var time = m.start ? m.start + (m.end ? "–" + m.end : "") : "", h = fmtHours(hours(m)), dash = '<span class="muted">—</span>';
    return '<tr class="row" data-id="' + esc(m._id) + '" tabindex="0">' +
      '<td class="c-kind"><div class="kinds">' + (m.type ? '<span class="kind">' + esc(m.type) + '</span>' : dash) + (function (t) { return t ? '<a class="tsk-link" href="../tasks/?task=' + encodeURIComponent(t.id) + '" title="' + esc(t.title) + '">' + esc(taskCode(t)) + '</a>' : ''; })(m.taskId && taskById(m.taskId)) + '</div></td>' +
      '<td data-l="Date" class="nw m-only">' + (m.kind === "week" ? '<span class="pill wk">Weekly</span><div class="sub">' + esc(weekText(m.date)) + '</div>' : esc(fmtShort(m.date))) + '</td>' +
      '<td data-l="Engineer" class="nw">' + esc(who(m.by)) + '</td>' +
      '<td data-l="Time" class="nw c-when"><div class="d-only when-date">' + esc(fmtShort(m.date)) + '</div><span class="mono">' + esc(time) + '</span>' + (h ? '<div class="sub">' + h + '</div>' : '') + '</td>' +
      '<td data-l="Customer">' + (m.customer ? '<div class="cust">' + esc(m.customer) + '</div>' : dash) + (m.location ? '<div class="sub">' + esc(m.location) + '</div>' : '') + (m.machine ? '<div class="d-only mach">' + esc(m.machine) + '</div>' : '') + '</td>' +
      '<td data-l="Machine" class="m-only">' + esc(m.machine) + '</td>' +
      '<td data-l="Problem" class="c-problem">' + (m.problem ? '<div class="desc">' + esc(m.problem) + '</div>' : '') + '</td>' +
      '<td data-l="What was done" class="c-action"><div class="desc">' + esc(m.description) + '</div>' + (m.photos.length ? '<div class="sub pcount">📷 ' + m.photos.length + (m.photos.length === 1 ? ' photo' : ' photos') + (function (t) { return t ? ' · ' + fmtSize(t) : ''; })(m.photos.reduce(function (t, p) { return t + photoBytes(p); }, 0)) + '</div>' : '') + (m.next ? '<div class="d-only nextline"><b>Next:</b> ' + esc(m.next) + '</div>' : '') + '</td>' +
      '<td data-l="Status" class="nw"><span class="pill ' + ST_PILL[m.status] + '">' + ST_LABEL[m.status] + '</span></td>' +
      '<td data-l="Next action" class="c-pc m-only">' + (m.next ? '<span class="note">' + esc(m.next) + '</span>' : '') + '</td></tr>';
  }
  function render() {
    var list = all(), b = bounds();
    FACETS.forEach(function (f) { if (f.k === "status" || f.k === "kind") return; var have = {}; list.forEach(function (m) { have[fval(m, f.k)] = 1; }); state.sel[f.k].forEach(function (v) { if (!have[v]) state.sel[f.k].delete(v); }); });
    var rows = filtered();
    var days = {}, people = {}, hrs = 0, open = 0;
    rows.forEach(function (m) { days[m.date] = 1; people[m.by] = 1; hrs += hours(m); if (m.status !== "done") open++; });
    $("sCount").textContent = rows.length;
    $("sCountH").textContent = b[0] === b[1] ? fmtShort(b[0]) : fmtShort(b[0]) + " – " + fmtShort(b[1]);
    $("sDaysK").textContent = "Engineers reporting"; $("sDays").textContent = Object.keys(people).length; $("sDaysH").textContent = (state.view === "week" ? "in " : "on ") + Object.keys(days).length + (state.view === "week" ? (Object.keys(days).length === 1 ? " week" : " weeks") : (Object.keys(days).length === 1 ? " day" : " days"));
    var nd = 0, nw = 0; state.docs.forEach(function (m) { if (m.kind === "week") nw++; else nd++; });
    $("tabDayN").textContent = nd; $("tabWeekN").textContent = nw;
    $("tabDay").setAttribute("aria-selected", String(state.view === "day")); $("tabWeek").setAttribute("aria-selected", String(state.view === "week"));
    $("sHours").textContent = hrs ? Math.round(hrs * 10) / 10 : 0; $("sOpen").textContent = open;
    $("statOpen").classList.toggle("active", state.sel.status.size === 2 && state.sel.status.has("ongoing") && state.sel.status.has("pending"));
    $("lede").textContent = isAdmin() ? "Every engineer's activities. Everyone on the team can read them." : "Every engineer's activities. You can edit only your own.";

    renderFacets(list); fillLists();
    var chips = "";
    FACETS.forEach(function (f) { state.sel[f.k].forEach(function (v) { chips += '<button class="chip" type="button" data-f="' + f.k + '" data-v="' + esc(v) + '"><small>' + f.label + '</small>' + esc(flabel(f.k, v)) + '<b aria-hidden="true">×</b></button>'; }); });
    if (state.q.trim()) chips += '<button class="chip" type="button" data-f="q"><small>Search</small>' + esc(state.q.trim()) + '<b aria-hidden="true">×</b></button>';
    $("chips").innerHTML = chips; $("chips").hidden = !chips; $("btnClear").hidden = !chips;
    var nsel = FACETS.reduce(function (n, f) { return n + state.sel[f.k].size; }, 0);
    $("fCount").hidden = !nsel; $("fCount").textContent = nsel;

    var g = state.group;
    function gval(m) { return g === "date" ? sortKey(m) : fval(m, g); }
    rows.sort(function (a, c) {
      if (g && g !== "date") { var ga = flabel(g, gval(a)), gc = flabel(g, gval(c)), gr = (gval(a) === "") - (gval(c) === "") || natural(ga, gc); if (gr) return gr; }
      var ka = sortKey(a), kc = sortKey(c);
      return (ka < kc ? 1 : ka > kc ? -1 : 0) || natural(who(a.by), who(c.by)) || natural(a.start || "99", c.start || "99");
    });
    var html = "";
    if (!g) rows.forEach(function (m) { html += rowHtml(m); });
    else {
      var groups = [], cur = null;
      rows.forEach(function (m) { var v = gval(m); if (!cur || cur.v !== v) { cur = { v: v, items: [] }; groups.push(cur); } cur.items.push(m); });
      groups.forEach(function (gr) {
        var gid = g + "|" + gr.v, shut = state.shut.has(gid), gh = 0, gp = {};
        gr.items.forEach(function (m) { gh += hours(m); gp[m.by] = 1; });
        html += '<tr class="grp' + (shut ? ' shut' : '') + '" data-g="' + esc(gid) + '" tabindex="0"><td colspan="' + NCOLS + '"><div class="grp-in"><span class="car"></span><strong>' + esc(g === "date" ? (/W$/.test(gr.v) ? "Weekly report · " + weekText(gr.v.slice(0, 10), true) : fmtDay(gr.v)) : flabel(g, gr.v)) + '</strong>' +
          '<span class="n">' + gr.items.length + (gr.items.length === 1 ? ' activity' : ' activities') + (gh ? ' · ' + fmtHours(gh) : '') + (g !== "by" ? ' · ' + Object.keys(gp).length + (Object.keys(gp).length === 1 ? ' engineer' : ' engineers') : '') + '</span></div></td></tr>';
        if (!shut) gr.items.forEach(function (m) { html += rowHtml(m); });
      });
    }
    $("rows").innerHTML = html;
    $("count").textContent = rows.length === list.length ? list.length + (list.length === 1 ? " activity" : " activities") : rows.length + " of " + list.length + " activities";
    var empty = $("empty");
    if (!state.ready) empty.hidden = false;
    else if (!list.length) { empty.hidden = false; $("emptyTitle").textContent = "Nothing reported in this period"; $("emptyText").textContent = "Add an activity, or choose another period under Filters."; }
    else if (!rows.length) { empty.hidden = false; $("emptyTitle").textContent = "No activities match"; $("emptyText").textContent = "Clear the search or remove a filter."; }
    else empty.hidden = true;
  }

  // ---------- list events ----------
  $("fRange").addEventListener("change", function () {
    state.range = this.value; $("customRange").hidden = state.range !== "custom";
    if (state.range === "custom") { var b = bounds(); $("fFrom").value = state.from = state.from || b[0]; $("fTo").value = state.to = state.to || b[1]; }
    savePrefs(); load();
  });
  $("fFrom").addEventListener("change", function () { state.from = this.value; load(); });
  $("fTo").addEventListener("change", function () { state.to = this.value; load(); });
  $("facetBody").addEventListener("change", function (e) {
    var b = e.target; if (b.type !== "checkbox" || !b.dataset.f) return;
    var s = state.sel[b.dataset.f]; if (b.checked) s.add(b.dataset.v); else s.delete(b.dataset.v); render();
  });
  $("facetBody").addEventListener("toggle", function (e) { var d = e.target; if (d.dataset && d.dataset.f) state.shutFacet[d.dataset.f] = !d.open; }, true);
  $("btnClear").addEventListener("click", function () { FACETS.forEach(function (f) { state.sel[f.k].clear(); }); state.q = ""; $("q").value = ""; render(); });
  $("chips").addEventListener("click", function (e) {
    var b = e.target.closest(".chip"); if (!b) return;
    if (b.dataset.f === "q") { state.q = ""; $("q").value = ""; } else state.sel[b.dataset.f].delete(b.dataset.v);
    render();
  });
  $("statOpen").addEventListener("click", function () {
    var on = this.classList.contains("active"); state.sel.status.clear();
    if (!on) { state.sel.status.add("ongoing"); state.sel.status.add("pending"); }
    render();
  });
  function setView(v) { state.view = "day"; FACETS.forEach(function (f) { state.sel[f.k].clear(); }); savePrefs(); render(); }
  $("tabDay").addEventListener("click", function () { setView("day"); });
  $("tabWeek").addEventListener("click", function () { setView("week"); });
  $("fGroup").addEventListener("change", function () { state.group = this.value; savePrefs(); render(); });
  var qt; $("q").addEventListener("input", function () { var v = this.value; clearTimeout(qt); qt = setTimeout(function () { state.q = v; render(); }, 120); });
  function rowAction(e) {
    var gr = e.target.closest("tr.grp");
    if (gr) { var id = gr.dataset.g; if (state.shut.has(id)) state.shut.delete(id); else state.shut.add(id); render(); return; }
    if (e.target.closest("a.tsk-link")) return;
    var tr = e.target.closest("tr[data-id]"); if (tr) openEdit(tr.dataset.id);
  }
  $("rows").addEventListener("click", rowAction);
  $("rows").addEventListener("keydown", function (e) { if (e.key === "Enter") rowAction(e); });
  function drawer(open) { $("facets").classList.toggle("open", open); $("scrim").hidden = !open; }
  $("btnFacets").addEventListener("click", function () { drawer(true); });
  $("btnFacetsClose").addEventListener("click", function () { drawer(false); });
  $("scrim").addEventListener("click", function () { drawer(false); });
  $("dlgEdit").addEventListener("click", function (e) { if (e.target.closest("[data-close]") || e.target === this) this.close(); });

  // ---------- add / edit ----------
  var editing = null, MAP = { date: "date", start: "start", end: "end", customer: "customer", location: "location", machine: "machine", type: "type", status: "status", problem: "problem", description: "description", next: "next" };
  // Daily or weekly entry
  var kind = "day";
  function mondayOf(d) { return addDays(d, -((d.getDay() + 6) % 7)); }
  function fillWeeks(keep) {
    var mon = mondayOf(new Date()), html = "", have = false;
    for (var i = -1; i < 12; i++) {
      var a = iso(addDays(mon, -7 * i)); if (a === keep) have = true;
      html += '<option value="' + a + '">' + (i === 0 ? "This week: " : i === 1 ? "Last week: " : i === -1 ? "Next week: " : "") + weekText(a, true) + '</option>';
    }
    if (keep && !have) html += '<option value="' + keep + '">' + weekText(keep, true) + '</option>';
    $("e_week").innerHTML = html;
  }
  function setKind(k) {
    kind = k;
    Array.prototype.forEach.call($("kindSeg").children, function (b) { b.setAttribute("aria-checked", String(b.dataset.kind === k)); });
    $("editForm").classList.toggle("is-week", k === "week");
    $("e_dateL").hidden = k === "week"; $("e_weekL").hidden = k !== "week";
    if (!editing) $("editMeta").textContent = k === "week" ? "Saved under your name for the whole week. Add one entry for each job you did that week." : "This is saved under your name. Add one entry for each job or visit of the day.";
    $("btnMoreAct").lastChild.textContent = k === "week" ? "Add another job this week" : "Add another activity";
    $("moreHelp").textContent = k === "week" ? "Did more than one job this week? Add each one here and save them all together." : "Did more than one job this day? Add each one here and save them all together.";
    syncSaveLabel(); syncByMeta();
  }
  $("kindSeg").addEventListener("click", function (e) { var b = e.target.closest("[data-kind]"); if (b && !editing) setKind(b.dataset.kind); });
  function openEdit(id) {
    var m = id ? state.docs.get(id) : null; editing = m;
    var ok = m ? canEdit(m) : true, b = bounds(), today = iso(new Date());
    var preset = { date: today >= b[0] && today <= b[1] ? today : b[1], status: "done", customer: state.sel.customer.size === 1 ? Array.from(state.sel.customer)[0] : "" };
    Object.keys(MAP).forEach(function (f) { var el = $("e_" + f); el.value = m ? m[f] : (preset[f] || ""); el.disabled = !ok; });
    machineList();
    $("editTitle").textContent = m ? (isAdmin() || m.by !== state.user.id ? who(m.by) + " · " : "") + fmtShort(m.date) : "Add activity";
    $("editMeta").textContent = m ? ((m.updatedAt ? "Last changed " + new Date(m.updatedAt).toLocaleString("en-GB") + ". " : "") + (ok ? "" : "View only: you can edit your own activities.")) : "This is saved under your name. Add one entry for each job or visit of the day.";
    $("btnSave").hidden = !ok;
    fillWeeks(m && m.kind === "week" ? m.date : ""); $("e_week").value = m && m.kind === "week" ? m.date : iso(mondayOf(new Date())); $("e_week").disabled = !ok;
    $("kindSeg").hidden = true; setKind(m ? m.kind : "day");   // weekly reports are no longer offered
    if (m && m.kind === "week") $("editTitle").textContent = (isAdmin() || m.by !== state.user.id ? who(m.by) + " · " : "") + "Week " + weekText(m.date);
    fillEngineers(m); photoField($("e_photos"), m ? m.photos : [], ok);
    $("e_description").placeholder = "e.g. Replaced projection lamp, ran calibration, result OK";
    if (state.taskLink) setupTlink(document.querySelector("#e_tlinkSet [data-x=tlink]"), m ? m.taskId : "", ok);
    $("extraActs").innerHTML = ""; $("moreActs").hidden = !!m; syncSaveLabel();
    $("delArea").innerHTML = (m && ok) ? '<button class="btn danger" type="button" id="btnDel">Delete</button>' : '';
    $("dlgEdit").showModal();
    if (!m) setTimeout(function () { $("e_customer").focus(); }, 30);
  }
  $("btnAdd").addEventListener("click", function () { openEdit(null); });

  // Admins choose whose activity it is (default: themselves); everyone else always writes their own
  function fillEngineers(m) {
    var adm = isAdmin();
    $("e_byL").hidden = !adm;
    if (!adm) return;
    var cur = m ? m.by : (state.sel.by.size === 1 ? Array.from(state.sel.by)[0] : state.user.id);
    var ids = Object.keys(state.people);
    if (ids.indexOf(state.user.id) < 0) ids.push(state.user.id);
    if (cur && ids.indexOf(cur) < 0) ids.push(cur);
    ids.sort(function (a, b) { return natural(who(a), who(b)); });
    $("e_by").innerHTML = ids.map(function (id) { return '<option value="' + esc(id) + '">' + esc(who(id) + (id === state.user.id ? " (me)" : "")) + '</option>'; }).join("");
    $("e_by").value = cur || state.user.id;
    syncByMeta();
  }
  function syncByMeta() {
    if (editing || !isAdmin()) return;
    var mine = $("e_by").value === state.user.id;
    $("editMeta").textContent = mine ? (kind === "week" ? "Saved under your name for the whole week." : "This is saved under your name. Add one entry for each job or visit of the day.")
                                     : "Saved under " + who($("e_by").value) + "'s name. They can see and edit it too.";
  }
  $("e_by").addEventListener("change", syncByMeta);

  // ---------- more than one activity in one go (new entries only) ----------
  function syncSaveLabel() {
    var n = $("extraActs").children.length;
    $("btnSave").textContent = n ? "Save " + (n + 1) + " activities" : kind === "week" ? "Save weekly report" : "Save activity";
    Array.prototype.forEach.call($("extraActs").children, function (el, i) { el.querySelector(".xact-n").textContent = "Activity " + (i + 2); });
  }
  $("btnMoreAct").addEventListener("click", function () {
    var prev = $("extraActs").lastElementChild, val = function (sel, main) { return prev ? prev.querySelector(sel).value : $(main).value; };
    var el = document.createElement("section"); el.className = "xact";
    el.innerHTML =
      '<div class="xact-head"><strong class="xact-n"></strong><button class="x" type="button" data-x="del" aria-label="Remove this activity" title="Remove this activity">×</button></div>' +
      '<fieldset>' +
        (state.taskLink ? '<div class="wide tlink" data-x="tlink"></div>' : '') +
        '<label>Start<input type="time" data-x="start" value="' + esc(val("[data-x=end]", "e_end")) + '"></label>' +
        '<label>End<input type="time" data-x="end"></label>' +
        '<label>Customer<input data-x="customer" list="custList" autocomplete="off" maxlength="160" value="' + esc(val("[data-x=customer]", "e_customer")) + '"></label>' +
        '<label>Location<input data-x="location" list="locList" autocomplete="off" maxlength="160" value="' + esc(val("[data-x=location]", "e_location")) + '"></label>' +
        '<label>Machine<input data-x="machine" list="machList" autocomplete="off" maxlength="200" placeholder="Brand, model, serial"></label>' +
        '<label>Type of activity<input data-x="type" list="typeList" autocomplete="off" maxlength="60" placeholder="Service, Calibration…"></label>' +
        '<label>Status<select data-x="status"><option value="done">Done</option><option value="ongoing">Ongoing</option><option value="pending">Pending</option></select></label>' +
        '<label class="wide">Problem<textarea data-x="problem" rows="2" maxlength="2000"></textarea></label>' +
        '<label class="wide"><span class="req">What was done</span><textarea data-x="description" rows="3" maxlength="4000"></textarea></label>' +
        '<label class="wide">Next action<textarea data-x="next" rows="2" maxlength="2000"></textarea></label>' +
        '<div class="wide photofield" data-x="photos"></div>' +
      '</fieldset>';
    $("extraActs").appendChild(el); photoField(el.querySelector("[data-x=photos]"), [], true); syncSaveLabel();
    if (state.taskLink) setupTlink(el.querySelector("[data-x=tlink]"), "", true);
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    setTimeout(function () { el.querySelector("[data-x=machine]").focus(); }, 60);
  });
  $("extraActs").addEventListener("click", function (e) {
    var b = e.target.closest("[data-x=del]"); if (!b) return; b.closest(".xact").remove(); syncSaveLabel();
  });
  $("delArea").addEventListener("click", function (e) {
    if (e.target.id === "btnDel") $("delArea").innerHTML = '<span class="confirm">Delete this activity? <button class="btn danger solid" type="button" id="btnDelYes">Delete</button><button class="btn" type="button" id="btnDelNo">Keep</button></span>';
    if (e.target.id === "btnDelNo") $("delArea").innerHTML = '<button class="btn danger" type="button" id="btnDel">Delete</button>';
    if (e.target.id === "btnDelYes") sb.from("daily_reports").delete().eq("id", editing._id).then(function (res) {
      if (res.error) { toast("Could not delete: " + errText(res.error)); return; }
      removePhotos(editing.photos);
      state.docs.delete(editing._id); render(); todayBar(); $("dlgEdit").close(); toast("Activity deleted");
    });
  });
  $("editForm").addEventListener("submit", function (e) {
    e.preventDefault();
    if (editing && !canEdit(editing)) return;
    var v = function (id) { return $("e_" + id).value.trim(); }, wk = kind === "week";
    if (!wk && !v("date")) { toast("Choose the date."); return; }
    if (wk && !$("e_week").value) { toast("Choose the week."); return; }
    var mainLink = document.querySelector("#e_tlinkSet [data-x=tlink]");
    if (state.taskLink && mainLink.dataset.mode === "task" && !tlinkValue(mainLink)) { toast("Choose the Team Task, or pick Write my own."); mainLink.querySelector("[data-x=task]").focus(); return; }
    if (!v("description")) { toast("Write what was done."); return; }
    var row = { report_date: wk ? $("e_week").value : v("date"), start_time: wk ? null : v("start") || null, end_time: wk ? null : v("end") || null, customer: v("customer"), location: v("location"), machine: v("machine"),
                activity_type: v("type"), status: v("status") || "done", description: v("description"), next_action: v("next") };
    // Problem is sent only when filled in (or changed), so saving also works before daily.sql is run again
    if (v("problem") || (editing && editing.problem)) row.problem = v("problem");
    if (wk) row.report_kind = "week";     // daily entries leave it out, so they also work before daily.sql is re-run
    // An admin's choice of engineer; sent only when it is someone else (or changed), so own entries work as before
    var byPick = isAdmin() && $("e_by").value ? $("e_by").value : "";
    if (byPick && (editing ? byPick !== editing.by : byPick !== state.user.id)) row.created_by = byPick;
    var posts = [false];
    if (state.taskLink) {
      var tid = tlinkValue(mainLink);
      if (tid || (editing && editing.taskId)) row.task_id = tid || null;
      posts[0] = !!tid && mainLink.querySelector("[data-x=post]").checked;
    }
    var rowsToAdd = [row];
    if (!editing) {
      var blocks = $("extraActs").querySelectorAll(".xact");
      for (var i = 0; i < blocks.length; i++) {
        var x = function (k) { return blocks[i].querySelector("[data-x=" + k + "]").value.trim(); };
        var xl = blocks[i].querySelector("[data-x=tlink]");
        if (xl && xl.dataset.mode === "task" && !tlinkValue(xl)) { toast("Choose the Team Task for activity " + (i + 2) + ", or pick Write my own."); xl.querySelector("[data-x=task]").focus(); return; }
        if (!x("description")) { toast("Write what was done for activity " + (i + 2) + ", or remove it."); blocks[i].querySelector("[data-x=description]").focus(); return; }
        var extra = { report_date: row.report_date, start_time: wk ? null : x("start") || null, end_time: wk ? null : x("end") || null, customer: x("customer"), location: x("location"), machine: x("machine"),
                         activity_type: x("type"), status: x("status") || "done", description: x("description"), next_action: x("next") };
        if (x("problem")) extra.problem = x("problem");
        if (wk) extra.report_kind = "week";
        if (row.created_by) extra.created_by = row.created_by;
        if (xl && tlinkValue(xl)) extra.task_id = tlinkValue(xl);
        posts.push(!!(xl && tlinkValue(xl) && xl.querySelector("[data-x=post]").checked));
        rowsToAdd.push(extra);
      }
    }
    // Photos: one field per activity, in the same order as rowsToAdd
    var fields = [$("e_photos")._photos];
    if (!editing) Array.prototype.forEach.call($("extraActs").querySelectorAll(".xact [data-x=photos]"), function (f) { fields.push(f._photos); });
    var btn = $("btnSave"), label = btn.textContent, uploaded = [];
    btn.disabled = true;
    var pending = fields.reduce(function (n, f) { return n + (f ? f.add.length : 0); }, 0);
    if (pending) btn.textContent = "Uploading " + pending + (pending === 1 ? " photo…" : " photos…");
    fields.reduce(function (p, f, i) {
      return p.then(function () {
        if (!f) return;
        return uploadPhotos(f).then(function (paths) {
          uploaded = uploaded.concat(paths.added);
          if (paths.all.length || (editing && editing.photos.length)) rowsToAdd[i].photos = paths.all;
        });
      });
    }, Promise.resolve()).then(function () {
      btn.textContent = label;
      return editing ? sb.from("daily_reports").update(row).eq("id", editing._id).select() : sb.from("daily_reports").insert(rowsToAdd).select();
    }).then(function (res) {
      if (res.error) { removePhotos(uploaded); toast("Could not save: " + errText(res.error)); return; }
      if (editing && fields[0]) removePhotos(fields[0].removed);
      var b = bounds(), list = res.data || [], inside = true;
      list.forEach(function (r) { var o = fromRow(r); if (inRange(o, b)) state.docs.set(o._id, o); else { state.docs.delete(o._id); inside = false; } });
      render(); todayBar(); $("dlgEdit").close();
      var msgText = !inside ? "Saved. It is outside the period shown, so change the period to see it."
                    : editing ? "Activity updated" : list.length > 1 ? list.length + " activities added" : "Activity added";
      toast(msgText);
      return postToTickets(list, posts).then(function (n) { if (n > 0) toast(msgText + " · added to the ticket" + (n > 1 ? "s" : "")); });
    }).catch(function (err) {
      removePhotos(uploaded);
      toast("Could not save: " + photoErr(err));
    }).finally(function () { btn.disabled = false; btn.textContent = label; });
  });

  // ---------- photos (Supabase Storage, bucket "daily-photos") ----------
  var MAX_PHOTOS = 3, BUCKET = "daily-photos", signed = {};
  function photoErr(err) {
    var m = (err && (err.message || err.error)) || String(err);
    if (/bucket not found|not found|photos/i.test(m) && !/read/i.test(m)) return "Photos are not switched on yet. An admin has to run supabase/daily-photos.sql in the Supabase SQL Editor.";
    return m;
  }
  // Shrink a phone photo to under 100 KB: start at 1280 px on the long side, lower the JPEG quality step by
  // step, and if that is not enough, make the picture smaller (1024, 860, 720 px) and try again
  var TARGET_BYTES = 100 * 1024;
  function compress(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var sizes = [1280, 1024, 860, 720], qualities = [0.72, 0.62, 0.52, 0.44], best = null;
        function encode(si, qi) {
          var k = Math.min(1, sizes[si] / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement("canvas");
          c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
          var g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
          c.toBlob(function (b) {
            if (!b) { if (best) res(best); else rej(new Error("Could not read that photo.")); return; }
            if (!best || b.size < best.size) best = b;
            if (b.size <= TARGET_BYTES) { res(b); return; }
            if (qi + 1 < qualities.length) encode(si, qi + 1);
            else if (si + 1 < sizes.length) encode(si + 1, 1);
            else res(best);
          }, "image/jpeg", qualities[qi]);
        }
        encode(0, 0);
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error("That file is not a photo this browser can read.")); };
      img.src = url;
    });
  }
  // Photos are in a public bucket: each one has a fixed link
  function photoUrl(p) { if (!signed[p]) signed[p] = sb.storage.from(BUCKET).getPublicUrl(p).data.publicUrl; return signed[p]; }
  // The size is part of the file name (…-245760.jpg), so it shows without downloading the photo
  function photoBytes(p) { var m = /-(\d+)\.jpg$/.exec(p); return m ? +m[1] : 0; }
  function fmtSize(b) { return b >= 1048576 ? (Math.round(b / 104857.6) / 10) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB"; }
  // A photo field: shows the saved photos, lets you add (up to 3 in all) and remove them
  function photoField(box, existing, editable) {
    var st = { keep: (existing || []).slice(), add: [], removed: [] };
    box._photos = editable ? st : null;
    box.hidden = !editable && !st.keep.length;
    function draw() {
      var n = st.keep.length + st.add.length, total = st.keep.reduce(function (t, p) { return t + photoBytes(p); }, 0) + st.add.reduce(function (t, a) { return t + a.blob.size; }, 0);
      var html = '<span class="plabel">Photos <small>' + (editable ? "up to " + MAX_PHOTOS : "") + (total ? " · " + fmtSize(total) + " in all" : "") + '</small></span><div class="pgrid">';
      st.keep.forEach(function (p, i) {
        var u = photoUrl(p), sz = photoBytes(p);
        html += '<div class="pthumb"><a href="' + esc(u) + '" target="_blank" rel="noopener"><img src="' + esc(u) + '" alt="Photo ' + (i + 1) + '"></a>' +
                (sz ? '<span class="psize">' + fmtSize(sz) + '</span>' : '') +
                (editable ? '<button type="button" class="pdel" data-keep="' + i + '" aria-label="Remove photo">×</button>' : '') + '</div>';
      });
      st.add.forEach(function (a, i) {
        html += '<div class="pthumb new"><img src="' + a.url + '" alt="New photo ' + (i + 1) + '"><span class="psize">' + fmtSize(a.blob.size) + (a.orig ? ' <s>' + fmtSize(a.orig) + '</s>' : '') + '</span><button type="button" class="pdel" data-add="' + i + '" aria-label="Remove photo">×</button></div>';
      });
      if (editable && n < MAX_PHOTOS) html += '<button type="button" class="padd"><span>📷</span>Add photo</button>';
      html += '</div><input type="file" accept="image/*" multiple hidden>';
      box.innerHTML = html;
    }
    box.onclick = function (e) {
      var d = e.target.closest(".pdel");
      if (d) {
        if (d.dataset.keep != null) st.removed.push(st.keep.splice(+d.dataset.keep, 1)[0]);
        else { var a = st.add.splice(+d.dataset.add, 1)[0]; URL.revokeObjectURL(a.url); }
        draw(); return;
      }
      if (e.target.closest(".padd")) box.querySelector("input[type=file]").click();
    };
    box.onchange = function (e) {
      if (e.target.type !== "file") return;
      var files = Array.prototype.slice.call(e.target.files || []), room = MAX_PHOTOS - st.keep.length - st.add.length;
      if (files.length > room) toast("Up to " + MAX_PHOTOS + " photos per activity. Only the first " + room + " were added.");
      files.slice(0, room).reduce(function (p, f) {
        return p.then(function () { return compress(f).then(function (b) { st.add.push({ blob: b, url: URL.createObjectURL(b), orig: f.size > b.size ? f.size : 0 }); draw(); }); });
      }, Promise.resolve()).catch(function (err) { toast(err.message || String(err)); });
    };
    draw();
  }
  function uploadPhotos(st) {
    var me = state.user.id, added = [];
    return st.add.reduce(function (p, a) {
      return p.then(function () {
        var path = me + "/" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + "-" + a.blob.size + ".jpg";
        return sb.storage.from(BUCKET).upload(path, a.blob, { contentType: "image/jpeg", upsert: false }).then(function (res) {
          if (res.error) throw res.error;
          added.push(path);
        });
      });
    }, Promise.resolve()).then(function () { return { added: added, all: st.keep.concat(added) }; },
                               function (err) { removePhotos(added); throw err; });
  }
  function removePhotos(paths) { if (paths && paths.length) sb.storage.from(BUCKET).remove(paths).then(function () {}, function () {}); }

  // ---------- export ----------
  // A formatted workbook (ExcelJS): report header, styled table, totals, sign-off block and a per-engineer summary.
  // If that library did not load, the plain export below is used instead.
  var INK = "FF111A27", BLUE = "FF1F56C9", LINE = "FFD9DFE8", SOFT = "FFF4F6F9", MUTED = "FF5D6B7E";
  var ST_FILL = { done: "FFDDF1E7", ongoing: "FFFBEFD4", pending: "FFE9EDF2" }, ST_INK = { done: "FF18774D", ongoing: "FF8F5600", pending: "FF5D6B7E" };
  function exportRows() {
    var rows = filtered();
    rows.sort(function (a, c) { return natural(sortKey(a), sortKey(c)) || natural(who(a.by), who(c.by)) || natural(a.start || "99", c.start || "99"); });
    return rows;
  }
  function fileName() { var b = bounds(); return "Tamura_Daily_Report_" + b[0] + (b[0] === b[1] ? "" : "_to_" + b[1]) + ".xlsx"; }
  function longDate(s) { return parse(s).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }); }
  function xlDate(s) { var p = String(s).split("-"); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
  function filterNote() {
    var parts = [];
    FACETS.forEach(function (f) { var s = state.sel[f.k]; if (s.size) parts.push(f.label + ": " + Array.from(s).map(function (v) { return flabel(f.k, v); }).join(", ")); });
    if (state.q.trim()) parts.push('Search: "' + state.q.trim() + '"');
    return parts.length ? parts.join("  |  ") : "All engineers, customers and activity types";
  }
  // Photos for the Excel file: downloaded from Storage and shrunk to small JPEGs, so the file stays light
  function exportPhotos(rows) {
    var paths = []; rows.forEach(function (m) { paths = paths.concat(m.photos || []); });
    var out = {};
    if (!paths.length) return Promise.resolve(out);
    toast("Adding " + paths.length + (paths.length === 1 ? " photo" : " photos") + " to the Excel file…");
    return paths.reduce(function (p, path) {
      return p.then(function () {
        return sb.storage.from(BUCKET).download(path).then(function (res) {
          if (res.error || !res.data) return;
          return new Promise(function (done) {
            var url = URL.createObjectURL(res.data), img = new Image();
            img.onload = function () {
              var k = Math.min(1, 360 / img.naturalHeight, 480 / img.naturalWidth), c = document.createElement("canvas");
              c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
              c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
              out[path] = { data: c.toDataURL("image/jpeg", 0.72).split(",")[1], w: c.width, h: c.height };
              URL.revokeObjectURL(url); done();
            };
            img.onerror = function () { URL.revokeObjectURL(url); done(); };
            img.src = url;
          });
        }, function () {});
      });
    }, Promise.resolve()).then(function () { return out; });
  }
  function styledExport(rows, pics) {
    pics = pics || {};
    var hasPics = rows.some(function (m) { return (m.photos || []).some(function (p) { return pics[p]; }); });
    var b = bounds(), me = who(state.user.id), now = new Date();
    var wb = new ExcelJS.Workbook();
    wb.creator = me; wb.created = now; wb.title = "Daily Activity Report";
    var thin = { style: "thin", color: { argb: LINE } }, box = { top: thin, left: thin, bottom: thin, right: thin };
    function fill(argb) { return { type: "pattern", pattern: "solid", fgColor: { argb: argb } }; }
    function titleBlock(ws, lastCol, subtitle) {
      ws.mergeCells(1, 1, 1, lastCol); ws.mergeCells(2, 1, 2, lastCol); ws.mergeCells(3, 1, 3, lastCol); ws.mergeCells(4, 1, 4, lastCol);
      var c1 = ws.getCell(1, 1); c1.value = "PT. TAMURA TRADE INDONESIA"; c1.font = { name: "Calibri", size: 11, bold: true, color: { argb: BLUE } };
      var c2 = ws.getCell(2, 1); c2.value = subtitle; c2.font = { name: "Calibri", size: 20, bold: true, color: { argb: INK } };
      var c3 = ws.getCell(3, 1); c3.value = "Period: " + (b[0] === b[1] ? longDate(b[0]) : longDate(b[0]) + " to " + longDate(b[1])) + "     |     " + filterNote();
      c3.font = { name: "Calibri", size: 11, color: { argb: INK } };
      var c4 = ws.getCell(4, 1); c4.value = "Exported " + now.toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }) + " by " + me;
      c4.font = { name: "Calibri", size: 10, italic: true, color: { argb: MUTED } };
      ws.getRow(1).height = 18; ws.getRow(2).height = 30; ws.getRow(3).height = 18; ws.getRow(4).height = 16; ws.getRow(5).height = 8;
      [1, 2, 3, 4].forEach(function (r) { ws.getCell(r, 1).alignment = { vertical: "middle", horizontal: "left" }; });
    }
    function headRow(ws, r, labels) {
      var row = ws.getRow(r); row.height = 24;
      labels.forEach(function (t, i) {
        var c = row.getCell(i + 1); c.value = t;
        c.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
        c.fill = fill(INK); c.border = box; c.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      });
    }
    var page = { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0,
                 margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.3, footer: 0.3 } };

    // ----- Sheet 1: the activities -----
    // Laid out to print on A4 landscape: 12 compact columns (time in one cell, location under the customer),
    // photos on their own sheet, coloured column sections and one band per day.
    var HEAD = ["No", "Date", "Engineer", "Time", "Customer", "Type", "Machine", "Problem", "What was done", "Status", "Next action"];
    var WID = [4.5, 11, 13, 11.5, 16, 14.5, 15, 26, 33, 9.5, 21];
    var SECT = [
      { from: 1, to: 4, label: "WHEN & WHO", dark: "FF1F56C9", tint: "FFF1F5FD" },
      { from: 5, to: 7, label: "CUSTOMER & MACHINE", dark: "FF0F766E", tint: "FFEFF7F6" },
      { from: 8, to: 8, label: "PROBLEM", dark: "FFB42318", tint: "FFFDF2F1" },
      { from: 9, to: 9, label: "WHAT WAS DONE", dark: "FF18774D", tint: "FFF0F8F3" },
      { from: 10, to: 11, label: "STATUS & NEXT ACTION", dark: "FFB45309", tint: "FFFEF7EC" }
    ];
    var C_CUST = 5, C_PROB = 8, C_DONE = 9, C_ST = 10, C_NEXT = 11;
    function sectOf(col) { for (var q = 0; q < SECT.length; q++) if (col >= SECT[q].from && col <= SECT[q].to) return SECT[q]; return SECT[0]; }
    var N = HEAD.length, HR = 7, FS = 11;
    var a4 = { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
               margins: { left: 0.25, right: 0.25, top: 0.4, bottom: 0.5, header: 0.2, footer: 0.25 } };
    var ws = wb.addWorksheet("Daily report", { views: [{ state: "frozen", ySplit: HR, showGridLines: false }], pageSetup: a4 });
    ws.columns = WID.map(function (w) { return { width: w }; });
    titleBlock(ws, N, "Daily Activity Report");
    var white = { style: "thin", color: { argb: "FFFFFFFF" } };
    ws.getRow(HR - 1).height = 20;
    SECT.forEach(function (sx) {
      if (sx.to > sx.from) ws.mergeCells(HR - 1, sx.from, HR - 1, sx.to);
      var c = ws.getCell(HR - 1, sx.from); c.value = sx.label;
      c.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
      c.fill = fill(sx.dark); c.alignment = { vertical: "middle", horizontal: "center" };
      c.border = { left: white, right: white };
    });
    headRow(ws, HR, HEAD);
    for (var hc = 1; hc <= N; hc++) {
      var hcell = ws.getRow(HR).getCell(hc), sx = sectOf(hc);
      hcell.fill = fill(sx.tint); hcell.font = { name: "Calibri", size: FS, bold: true, color: { argb: sx.dark } };
      hcell.border = { top: thin, left: thin, right: thin, bottom: { style: "medium", color: { argb: sx.dark } } };
    }
    function rowsNeeded(text, width) { // rough wrap estimate so the printed row is tall enough
      if (!text) return 1; var per = Math.max(1, Math.floor(width * 1.15));
      return String(text).split("\n").reduce(function (n, part) { return n + Math.max(1, Math.ceil(part.length / per)); }, 0);
    }
    var total = 0, r = HR, lastDay = null, withPics = [];
    rows.forEach(function (m, i) {
      var dayKey = sortKey(m);
      if (dayKey !== lastDay) {
        lastDay = dayKey;
        var same = rows.filter(function (o) { return sortKey(o) === dayKey; }), dh = same.reduce(function (t, o) { return t + hours(o); }, 0);
        r++;
        ws.mergeCells(r, 1, r, N);
        var bc = ws.getCell(r, 1);
        bc.value = (m.kind === "week" ? "Weekly report · " + weekText(m.date) : parse(m.date).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })) +
                   "     " + same.length + (same.length === 1 ? " activity" : " activities");
        bc.font = { name: "Calibri", size: FS, bold: true, color: { argb: "FFFFFFFF" } };
        bc.fill = fill("FF27364B"); bc.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
        ws.getRow(r).height = 20;
      }
      r++;
      var h = hours(m); total += h;
      var nPics = (m.photos || []).filter(function (p) { return pics[p]; }).length;
      if (nPics) withPics.push({ no: i + 1, m: m });
      var done = m.description + (nPics ? "\n(" + nPics + (nPics === 1 ? " photo" : " photos") + ", see Photos sheet)" : "");
      var time = m.start || m.end ? (m.start || "?") + "–" + (m.end || "?") : null;
      var vals = [i + 1, m.kind === "week" ? weekText(m.date) : xlDate(m.date), who(m.by), time, null, m.type, m.machine, m.problem, done, ST_LABEL[m.status], m.next];
      var row = ws.getRow(r);
      vals.forEach(function (v, k) {
        var c = row.getCell(k + 1); c.value = (v === "" || v == null) ? null : v;
        c.font = { name: "Calibri", size: FS, color: { argb: INK } };
        c.border = box;
        c.alignment = { vertical: "top", wrapText: true, horizontal: (k === 0 || k === 3) ? "center" : "left" };
        c.fill = fill(sectOf(k + 1).tint);
      });
      var cust = row.getCell(C_CUST), parts = [];
      if (m.customer) parts.push({ text: m.customer, font: { name: "Calibri", size: FS, bold: true, color: { argb: INK } } });
      if (m.location) parts.push({ text: (m.customer ? "\n" : "") + m.location, font: { name: "Calibri", size: FS - 1, color: { argb: MUTED } } });
      cust.value = parts.length ? { richText: parts } : null;
      row.getCell(3).font = { name: "Calibri", size: FS, bold: true, color: { argb: INK } };
      if (m.problem) row.getCell(C_PROB).font = { name: "Calibri", size: FS, color: { argb: "FFB42318" } };
      if (m.next) row.getCell(C_NEXT).font = { name: "Calibri", size: FS, color: { argb: "FF8F4A00" } };
      row.getCell(2).numFmt = "ddd dd mmm";
      var sc = row.getCell(C_ST); sc.fill = fill(ST_FILL[m.status]); sc.font = { name: "Calibri", size: FS, bold: true, color: { argb: ST_INK[m.status] } };
      sc.alignment = { vertical: "top", horizontal: "center", wrapText: true };
      var need = Math.max(rowsNeeded(m.problem, WID[C_PROB - 1]), rowsNeeded(done, WID[C_DONE - 1]), rowsNeeded(m.next, WID[C_NEXT - 1]),
                          rowsNeeded(m.machine, WID[6]), rowsNeeded(m.type, WID[5]), (m.customer && m.location) ? 2 : rowsNeeded(m.customer, WID[4]));
      row.height = Math.max(18, need * 15 + 4);
    });
    r++;
    var tr = ws.getRow(r); tr.height = 22;
    ws.mergeCells(r, 1, r, 4);
    for (var k = 1; k <= N; k++) { var tc = tr.getCell(k); tc.fill = fill("FFE3EBFB"); tc.border = box; tc.font = { name: "Calibri", size: FS, bold: true, color: { argb: INK } }; tc.alignment = { vertical: "middle", horizontal: "left" }; }
    tr.getCell(1).value = "Total: " + rows.length + (rows.length === 1 ? " activity" : " activities"); tr.getCell(1).alignment = { vertical: "middle", horizontal: "right" };
    // sign-off
    r += 3;
    [[2, "Prepared by", me], [8, "Approved by", ""]].forEach(function (sg) {
      var c = ws.getCell(r, sg[0]); c.value = sg[1]; c.font = { name: "Calibri", size: FS, color: { argb: MUTED } };
      ws.mergeCells(r + 4, sg[0], r + 4, sg[0] + 2);
      var n = ws.getCell(r + 4, sg[0]); n.value = sg[2] || null; n.font = { name: "Calibri", size: FS, bold: true, color: { argb: INK } };
      n.border = { top: { style: "thin", color: { argb: INK } } }; n.alignment = { horizontal: "left", vertical: "top" };
      var d = ws.getCell(r + 5, sg[0]); d.value = "Date:"; d.font = { name: "Calibri", size: 10, color: { argb: MUTED } };
    });
    ws.autoFilter = { from: { row: HR, column: 1 }, to: { row: HR, column: N } };
    ws.pageSetup.printArea = "A1:" + String.fromCharCode(64 + N) + (r + 5);
    ws.pageSetup.printTitlesRow = (HR - 1) + ":" + HR;
    ws.headerFooter.oddFooter = "&L&9PT. Tamura Trade Indonesia - Daily Activity Report&R&9Page &P of &N";

    // ----- Photos sheet: the activity photos, so the main sheet stays printable -----
    if (withPics.length) {
      var PIC_H = 150, PIC_W = 200, GAP = 8;
      var wsP = wb.addWorksheet("Photos", { views: [{ state: "frozen", ySplit: HR, showGridLines: false }], pageSetup: a4 });
      var PW = [5, 13, 14, 20, 30, Math.ceil((3 * (PIC_W + GAP) + 8) / 7)];
      wsP.columns = PW.map(function (w) { return { width: w }; });
      titleBlock(wsP, 6, "Daily Activity Report: Photos");
      headRow(wsP, HR, ["No", "Date", "Engineer", "Customer", "What was done", "Photos"]);
      var colPx = PW[5] * 7 + 5, rp = HR;
      withPics.forEach(function (it, j) {
        rp++;
        var m = it.m, row = wsP.getRow(rp);
        [it.no, m.kind === "week" ? weekText(m.date) : xlDate(m.date), who(m.by), m.customer + (m.location ? "\n" + m.location : ""), m.description, null].forEach(function (v, k) {
          var c = row.getCell(k + 1); c.value = v === "" ? null : v; c.border = box;
          c.font = { name: "Calibri", size: FS, color: { argb: INK } };
          c.alignment = { vertical: "top", wrapText: true, horizontal: k === 0 ? "center" : "left" };
          if (j % 2 === 1) c.fill = fill(SOFT);
        });
        row.getCell(2).numFmt = "ddd dd mmm yyyy";
        var x = 6;
        (m.photos || []).forEach(function (p) {
          var im = pics[p]; if (!im) return;
          var hgt = PIC_H, wid = Math.round(im.w * PIC_H / im.h); if (wid > PIC_W) { wid = PIC_W; hgt = Math.round(im.h * PIC_W / im.w); }
          var id = wb.addImage({ base64: im.data, extension: "jpeg" });
          wsP.addImage(id, { tl: { col: 5 + x / colPx, row: rp - 1 + 0.05 }, ext: { width: wid, height: hgt }, editAs: "oneCell" });
          x += wid + GAP;
        });
        row.height = (PIC_H + 12) * 0.75;
      });
      wsP.pageSetup.printTitlesRow = HR + ":" + HR;
      wsP.headerFooter.oddFooter = "&L&9PT. Tamura Trade Indonesia - Daily Activity Report&R&9Page &P of &N";
    }

    // ----- Sheet 2: summary per engineer -----
    var HEAD2 = ["No", "Engineer", "Activities", "Days reported", "Hours", "Done", "Ongoing", "Pending", "Customers visited"], N2 = HEAD2.length;
    var ws2 = wb.addWorksheet("Summary", { views: [{ state: "frozen", ySplit: HR, showGridLines: false }], pageSetup: a4 });
    ws2.columns = [5, 24, 12, 14, 10, 10, 10, 10, 60].map(function (w) { return { width: w }; });
    titleBlock(ws2, N2, "Daily Activity Report: Summary per Engineer");
    headRow(ws2, HR, HEAD2);
    [[6, "FF18774D"], [7, "FFB45309"], [8, "FF5D6B7E"]].forEach(function (z) { ws2.getRow(HR).getCell(z[0]).fill = fill(z[1]); });
    for (var hk = 1; hk <= 5; hk++) ws2.getRow(HR).getCell(hk).fill = fill(BLUE);
    ws2.getRow(HR).getCell(9).fill = fill("FF0F766E");
    var per = {};
    rows.forEach(function (m) {
      var p = per[m.by] || (per[m.by] = { name: who(m.by), n: 0, days: {}, h: 0, done: 0, ongoing: 0, pending: 0, cust: {} });
      p.n++; p.days[m.date] = 1; p.h += hours(m); p[m.status]++; if (m.customer) p.cust[m.customer] = 1;
    });
    var list = Object.keys(per).map(function (id) { return per[id]; }).sort(function (a, c) { return natural(a.name, c.name); });
    var r2 = HR, sum = { n: 0, h: 0, done: 0, ongoing: 0, pending: 0 };
    list.forEach(function (p, i) {
      r2++;
      var vals = [i + 1, p.name, p.n, Object.keys(p.days).length, Math.round(p.h * 100) / 100, p.done, p.ongoing, p.pending, Object.keys(p.cust).sort(natural).join(", ")];
      var row = ws2.getRow(r2);
      vals.forEach(function (v, k) {
        var c = row.getCell(k + 1); c.value = v === "" ? null : v;
        c.font = { name: "Calibri", size: 10.5, color: { argb: INK } }; c.border = box;
        c.alignment = { vertical: "top", wrapText: true, horizontal: (k === 1 || k === 8) ? "left" : "center" };
        if (i % 2 === 1) c.fill = fill(SOFT);
      });
      [[6, "done"], [7, "ongoing"], [8, "pending"]].forEach(function (z) { var c = row.getCell(z[0]); if (c.value) { c.fill = fill(ST_FILL[z[1]]); c.font = { name: "Calibri", size: 10.5, bold: true, color: { argb: ST_INK[z[1]] } }; } });
      row.getCell(5).numFmt = "0.0";
      sum.n += p.n; sum.h += p.h; sum.done += p.done; sum.ongoing += p.ongoing; sum.pending += p.pending;
    });
    r2++;
    var t2 = ws2.getRow(r2); t2.height = 22;
    [null, "Total", sum.n, null, Math.round(sum.h * 100) / 100, sum.done, sum.ongoing, sum.pending, null].forEach(function (v, k) {
      var c = t2.getCell(k + 1); c.value = v; c.fill = fill("FFE3EBFB"); c.border = box;
      c.font = { name: "Calibri", size: 11, bold: true, color: { argb: INK } }; c.alignment = { vertical: "middle", horizontal: k === 1 ? "left" : "center" };
    });
    t2.getCell(5).numFmt = "0.0";
    ws2.pageSetup.printTitlesRow = HR + ":" + HR;
    ws2.headerFooter.oddFooter = "&L&8PT. Tamura Trade Indonesia - Daily Activity Report&R&8Page &P of &N";

    return wb.xlsx.writeBuffer().then(function (buf) {
      var blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = fileName();
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    });
  }
  function plainExport(rows) {
    var aoa = [["Date", "Engineer", "Start", "End", "Hours", "Customer", "Location", "Type", "Machine", "Problem", "What was done", "Status", "Next action", "Photos"]];
    rows.forEach(function (m) { var h = hours(m); aoa.push([m.kind === "week" ? "Week " + m.date + " to " + weekEnd(m) : m.date, who(m.by), m.start, m.end, h ? Math.round(h * 100) / 100 : "", m.customer, m.location, m.type, m.machine, m.problem, m.description, ST_LABEL[m.status], m.next, (m.photos || []).length || ""]); });
    var ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [11, 18, 7, 7, 7, 24, 18, 20, 28, 40, 60, 10, 36].map(function (w) { return { wch: w }; });
    var wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "Daily report");
    XLSX.writeFile(wb, fileName());
  }
  $("btnExport").addEventListener("click", function () {
    var rows = exportRows(); if (!rows.length) { toast("Nothing to export with the current period and filters."); return; }
    var btn = this;
    function fallback(err) {
      if (err && window.console) console.warn("Formatted export failed, using the plain one:", err);
      if (typeof XLSX === "undefined") { toast("The Excel library did not load. Reload the page."); return; }
      plainExport(rows);
    }
    if (typeof ExcelJS === "undefined") { fallback(); return; }
    btn.disabled = true;
    exportPhotos(rows).catch(function () { return {}; }).then(function (pics) { return styledExport(rows, pics); }).catch(fallback).finally(function () { btn.disabled = false; });
  });

  render();
})();
