/* Tamura Service Portal — Product trials (MIPOX trial & sales tracking, supabase/trials.sql).
   Customers with one row per product: a 5-step status tracker (Introduced → Sample → Trial → Result → PO), next action,
   follow-up date, track record, Excel export and a printable report. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var cfg = window.APP_CONFIG || {};
  var state = { user: null, role: "", people: {}, team: [], rows: [], log: [], filter: "all", q: "", editing: null, status: "pending" };

  // Status track: 5 steps. "quotation" and "lost" are older statuses: shown as Trial good / Trial NG.
  var STATUS = [
    { id: "pending",   label: "Introduced",    group: "pending", step: 0 },
    { id: "sample",    label: "Sample sent",   group: "pending", step: 1 },
    { id: "running",   label: "Trial running", group: "pending", step: 2 },
    { id: "good",      label: "Trial good",    group: "good",    step: 3 },
    { id: "ng",        label: "Trial NG",      group: "ng",      step: 3 },
    { id: "quotation", label: "Trial good",    group: "good",    step: 3, old: true },
    { id: "po",        label: "PO closed",     group: "good",    step: 4 },
    { id: "lost",      label: "Trial NG",      group: "ng",      step: 3, old: true }
  ];
  var ST = {}; STATUS.forEach(function (s) { ST[s.id] = s; });
  var STEPS = ["Introduced", "Sample", "Trial", "Result", "PO"];
  var REPORT_LABEL = { pending: "Pending Trial", good: "Trial Good", ng: "Trial NG" };
  var PRODUCT_ORDER = ["RF", "PL", "Eco Cleaner"];

  var VIEWS = ["viewLogin", "viewPending", "viewApp"];
  function show(id) { VIEWS.forEach(function (v) { $(v).hidden = v !== id; }); }
  function msg(el, text) { el.textContent = text; el.className = "msg err"; el.hidden = !text; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function toast(t) { var el = $("toast"); el.textContent = t; el.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(function () { el.hidden = true; }, 3500); }
  function displayName(email) {
    if (!email) return "";
    var local = email.split("@")[0].replace(/[._-]+/g, " ").replace(/\d+/g, " ").trim();
    return (local || email).split(/\s+/).map(function (w) { return w[0].toUpperCase() + w.slice(1); }).join(" ");
  }
  function person(id) { return id ? (state.people[id] || (state.user && id === state.user.id ? displayName(state.user.email) : "Former member")) : ""; }
  function isAdmin() { return state.role === "admin"; }
  function iso(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  var TODAY = iso(new Date());
  function addDays(n) { var d = new Date(); d.setDate(d.getDate() + n); return iso(d); }
  function days(s) { if (!s) return null; var p = s.split("-").map(Number), t = TODAY.split("-").map(Number); return Math.round((new Date(p[0], p[1] - 1, p[2]) - new Date(t[0], t[1] - 1, t[2])) / 864e5); }
  function fmtDate(s, long) { if (!s) return ""; var p = String(s).slice(0, 10).split("-").map(Number); return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString("en-GB", long ? { day: "numeric", month: "long", year: "numeric" } : { day: "numeric", month: "short", year: "numeric" }); }
  function when(s) {
    var n = days(s); if (n == null) return null;
    return n < 0 ? { cls: "late", text: (-n) + "d late" } : n === 0 ? { cls: "today", text: "Today" } : n === 1 ? { cls: "soon", text: "Tomorrow" } : n <= 7 ? { cls: "soon", text: "In " + n + " days" } : { cls: "", text: fmtDate(s) };
  }
  function num(n) { return Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 }); }
  function need(r) { return r.monthly_qty != null && r.monthly_qty !== "" ? num(r.monthly_qty) + (r.monthly_unit ? " " + r.monthly_unit : "") + " / month" : ""; }
  function productsOf(rows) {
    var set = {}; rows.forEach(function (r) { set[r.product] = 1; });
    return Object.keys(set).sort(function (a, b) {
      var ia = PRODUCT_ORDER.indexOf(a), ib = PRODUCT_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
  }
  function customersOf(rows) {
    var seen = {}, out = []; rows.forEach(function (r) { if (!seen[r.customer]) { seen[r.customer] = 1; out.push(r.customer); } });
    return out;
  }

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
  document.querySelectorAll("[data-logout]").forEach(function (b) { b.addEventListener("click", function () { sb.auth.signOut().then(function () { location.reload(); }); }); });
  function enter(user) {
    if (state.user && state.user.id === user.id) return;
    state.user = user;
    sb.from("profiles").select("role").eq("id", user.id).maybeSingle().then(function (res) {
      var role = res.data && res.data.role;
      if (window.APP_VIEW_ROLE) role = window.APP_VIEW_ROLE(role);   // admin "View as"
      window.APP_FOR_SALES && window.APP_FOR_SALES(role);
      if (role !== "admin" && role !== "viewer" && role !== "sales") { $("pendingEmail").textContent = user.email || ""; show("viewPending"); return; }
      state.role = role;
      $("userEmail").textContent = user.email || ""; $("userRole").textContent = role; $("userRole").className = "role " + role;
      var setOwner = function (ok) { document.querySelectorAll("[data-owner]").forEach(function (a) { a.hidden = !ok; }); };
      setOwner(role === "admin");
      if (role !== "admin" && window.APP_IS_OWNER) window.APP_IS_OWNER(user.email).then(setOwner);
      show("viewApp");
      // trial_members (sales.sql) includes sales accounts; team_members is the older list without them
      sb.rpc("trial_members").then(function (r) { return r && !r.error ? r : sb.rpc("team_members"); }).then(function (r) {
        state.team = (r && r.data) || [];
        state.team.forEach(function (m) { var nm = (m.name || "").trim(); state.people[m.id] = nm && nm.indexOf("@") < 0 ? nm : displayName(m.email); });
        $("fOwner").innerHTML = '<option value="">Nobody yet</option>' + state.team.slice().sort(function (a, b) { return person(a.id).localeCompare(person(b.id)); })
          .map(function (m) { return '<option value="' + esc(m.id) + '">' + esc(person(m.id)) + (m.id === user.id ? " (you)" : "") + "</option>"; }).join("");
        render();
      });
      load();
      try {
        sb.channel("trials").on("postgres_changes", { event: "*", schema: "public", table: "product_trials" }, function () { clearTimeout(load._t); load._t = setTimeout(load, 400); }).subscribe();
      } catch (e) { /* live updates are optional */ }
    });
  }
  show("viewLogin");
  sb.auth.getSession().then(function (r) { var s = r.data && r.data.session; if (s && s.user) enter(s.user); });
  sb.auth.onAuthStateChange(function (ev, s) {
    if (ev === "SIGNED_OUT") { state.user = null; show("viewLogin"); }
    else if (ev === "SIGNED_IN" && s && s.user) setTimeout(function () { enter(s.user); }, 0);
  });

  // ---------- data ----------
  function load() {
    return sb.from("product_trials").select("*").order("customer").then(function (res) {
      if (res.error) {
        $("list").innerHTML = '<div class="t-empty"><b>Product trials are not set up yet.</b>Run <code>supabase/trials.sql</code> in Supabase → SQL Editor, then reload this page.</div>';
        $("tAsOf").textContent = ""; return;
      }
      state.rows = res.data || [];
      render();
      loadSteps();
      // Link from Home: ?id=<trial> opens that trial once
      var want = new URLSearchParams(location.search).get("id");
      if (want && !load._opened) { load._opened = true; var w = state.rows.find(function (x) { return x.id === want; }); if (w) openTrial(w); }
      if (state.editing && $("dlgTrial").open) { var r = state.rows.find(function (x) { return x.id === state.editing.id; }); if (r) { state.editing = r; loadLog(r.id); } }
    });
  }

  // Date each trial reached each step (from the history: status changes and "trial added")
  function loadSteps() {
    sb.from("product_trial_log").select("trial_id,kind,new_status,created_at").in("kind", ["status", "created"]).order("created_at").range(0, 9999).then(function (res) {
      var m = {};
      ((res && res.data) || []).forEach(function (l) {
        var st = ST[l.new_status]; if (!st) return;
        var t = m[l.trial_id] = m[l.trial_id] || {};
        if (!t[st.step]) t[st.step] = l.created_at;
      });
      state.steps = m; render();
    });
  }

  // ---------- page ----------
  var FILTERS = {
    all:     { label: "All trials" },
    run:     { label: "In progress", test: function (r) { return ST[r.status].group === "pending"; } },
    good:    { label: "Trial good, no PO yet", test: function (r) { return r.status === "good" || r.status === "quotation"; } },
    po:      { label: "PO closed", test: function (r) { return r.status === "po"; } },
    ng:      { label: "Trial NG", test: function (r) { return ST[r.status].group === "ng"; } },
    due:     { label: "Follow-up due", test: function (r) { var n = days(r.follow_up); return n != null && n <= 0 && ST[r.status].group !== "ng"; } }
  };
  function matches(r) {
    var f = FILTERS[state.filter];
    if (f && f.test && !f.test(r)) return false;
    if (state.q && !(window.APP_MATCH ? window.APP_MATCH([r.customer, r.product, r.customer_pic, r.remarks, r.next_action, person(r.owner), ST[r.status].label].join(" · "), state.q)
                                       : [r.customer, r.product, r.remarks].join(" ").toLowerCase().indexOf(state.q.toLowerCase()) >= 0)) return false;
    return true;
  }
  function counts(rows) {
    var c = { customers: customersOf(rows).length, total: rows.length, pending: 0, good: 0, ng: 0, po: 0, due: 0 };
    rows.forEach(function (r) { c[ST[r.status].group]++; if (r.status === "po") c.po++; if (FILTERS.due.test(r)) c.due++; });
    return c;
  }

  // The 5-step tracker: done steps filled, current step marked, NG in red
  function tracker(r, big) {
    var st = ST[r.status], cur = st.step, ng = st.group === "ng", dates = (state.steps && state.steps[r.id]) || {};
    return '<ol class="trk' + (big ? " big" : "") + (ng ? " is-ng" : "") + '">' + STEPS.map(function (name, i) {
      var cls = i < cur ? "done" : i === cur ? "now" : "todo";
      var label = i === 3 && cur >= 3 ? (ng ? "NG" : "Good") : name;
      var d = dates[i] ? fmtShort(dates[i]) : "";
      return '<li class="' + cls + (i === 3 && ng && cur === 3 ? " ng" : "") + '"><span class="dot"></span><span class="lb">' + esc(label) + "</span>" + (big || d ? '<span class="dt">' + esc(d) + "</span>" : "") + "</li>";
    }).join("") + "</ol>";
  }
  function fmtShort(s) { return new Date(s).toLocaleDateString("en-GB", { day: "numeric", month: "short" }); }

  function render() {
    var rows = state.rows, c = counts(rows);
    $("tAsOf").textContent = c.customers + " customers · " + c.total + " trials · status as of " + fmtDate(TODAY, true);
    var k = function (f, n, label, cls) { return '<button class="t-kpi ' + cls + '" type="button" data-f="' + f + '" aria-pressed="' + (state.filter === f) + '"><b>' + n + "</b><span>" + label + "</span></button>"; };
    $("kpis").innerHTML = k("run", c.pending, "In progress", "amber") + k("good", c.good - c.po, "Trial good, no PO yet", "green") + k("po", c.po, "PO closed", "green2") +
      k("ng", c.ng, "Trial NG", "red") + k("due", c.due, "Follow-up due", c.due ? "red" : "blue");
    var shown = rows.filter(matches);
    $("showing").innerHTML = state.filter !== "all" || state.q ? esc(shown.length + " of " + rows.length + " · " + FILTERS[state.filter].label) + ' <button class="linkbtn" type="button" data-f="all">Show all</button>' : "";
    if (!rows.length) { $("list").innerHTML = '<div class="t-card t-empty"><b>No trials yet.</b>Add the first one with “+ Add trial”.</div>'; return; }
    if (!shown.length) { $("list").innerHTML = '<div class="t-card t-empty">No trial matches.</div>'; return; }
    var prods = productsOf(rows);
    $("list").innerHTML = customersOf(rows).filter(function (cu) { return shown.some(function (r) { return r.customer === cu; }); }).map(function (cu) {
      var mine = shown.filter(function (r) { return r.customer === cu; }).sort(function (a, b) { return prods.indexOf(a.product) - prods.indexOf(b.product); });
      var missing = state.filter === "all" && !state.q ? prods.filter(function (p) { return !rows.some(function (r) { return r.customer === cu && r.product === p; }); }) : [];
      return '<section class="t-card t-cust"><header class="t-ch"><h2>' + esc(cu) + "</h2>" +
        missing.map(function (p) { return '<button class="t-addp" type="button" data-new="' + esc(cu) + "|" + esc(p) + '">+ ' + esc(p) + "</button>"; }).join("") + "</header>" +
        mine.map(function (r) {
          var w = when(r.follow_up), g = ST[r.status].group;
          return '<button class="t-tr" type="button" data-id="' + esc(r.id) + '"><span class="t-prod">' + esc(r.product) +
            (r.price_concern ? '<span class="t-tag" title="Customer says the price is high">Price</span>' : "") + "</span>" + tracker(r) +
            '<span class="t-next"><span class="t-na">' + esc(r.next_action || r.remarks || "") + "</span>" +
            '<span class="t-meta">' + [w && g !== "ng" ? '<span class="t-when ' + w.cls + '">Follow-up ' + esc(/^\d/.test(w.text) && w.text.indexOf("late") < 0 ? w.text : w.text.toLowerCase()) + "</span>" : "", r.po_qty && r.status === "po" ? "<span>PO " + esc(r.po_qty) + "</span>" : "",
              need(r) ? "<span>" + esc(need(r)) + "</span>" : "", r.customer_pic ? "<span>" + esc(r.customer_pic) + "</span>" : "", r.owner ? "<span>by " + esc(person(r.owner)) + "</span>" : ""].filter(Boolean).join("") + "</span></span></button>";
        }).join("") + "</section>";
    }).join("");
  }

  // Monthly need per product, for the printed report
  function needsHtml() {
    var with_ = state.rows.filter(function (r) { return r.monthly_qty != null && r.monthly_qty !== ""; });
    if (!with_.length) return "";
    var sum = function (list) {
      var by = {}; list.forEach(function (r) { var u = r.monthly_unit || ""; by[u] = (by[u] || 0) + Number(r.monthly_qty); });
      var keys = Object.keys(by); return keys.length ? keys.map(function (u) { return num(by[u]) + (u ? " " + u : ""); }).join(" + ") : "–";
    };
    return productsOf(state.rows).map(function (p) {
      var mine = with_.filter(function (r) { return r.product === p; }); if (!mine.length) return "";
      var po = mine.filter(function (r) { return r.status === "po"; }), open = mine.filter(function (r) { return r.status !== "po" && ST[r.status].group !== "ng"; });
      return '<div class="t-nd"><b>' + esc(p) + '</b><span class="t-nd-po"><em>PO closed</em>' + esc(sum(po)) + '</span><span class="t-nd-op"><em>Still to win</em>' + esc(sum(open)) + "</span></div>";
    }).join("");
  }

  // ---------- events on the page ----------
  function setFilter(e) { var b = e.target.closest("[data-f]"); if (!b) return; state.filter = state.filter === b.dataset.f ? "all" : b.dataset.f; render(); }
  $("kpis").addEventListener("click", setFilter);
  $("showing").addEventListener("click", function (e) { if (e.target.closest("[data-f]")) { state.filter = "all"; state.q = ""; $("tq").value = ""; render(); } });
  var qt; $("tq").addEventListener("input", function () { var v = this.value; clearTimeout(qt); qt = setTimeout(function () { state.q = v.trim(); render(); }, 150); });
  $("list").addEventListener("click", function (e) {
    var b = e.target.closest("[data-id],[data-new]"); if (!b) return;
    if (b.dataset.id) openTrial(state.rows.find(function (r) { return r.id === b.dataset.id; }));
    else { var p = b.dataset.new.split("|"); openTrial(null, { customer: p[0], product: p[1] }); }
  });
  $("btnAdd").addEventListener("click", function () { openTrial(null, {}); });
  document.querySelectorAll("dialog").forEach(function (d) { d.addEventListener("click", function (e) { if (e.target.closest("[data-close]") || e.target === d) d.close(); }); });

  // ---------- trial dialog ----------
  // Big tracker in the dialog: tap a step to set the status; the Result step has Good and NG
  function drawTrack() {
    var r = { id: state.editing ? state.editing.id : "", status: state.status };
    var btn = function (id, label) { return '<button type="button" role="radio" aria-checked="' + (state.status === id || (ST[state.status].old && ST[state.status].group === ST[id].group && ST[id].step === 3)) + '" data-s="' + id + '" class="tb tb-' + id + '">' + label + "</button>"; };
    $("fTrack").innerHTML = tracker(r, true) + '<div class="tr-set"><span>Set status:</span>' + btn("pending", "Introduced") + btn("sample", "Sample sent") + btn("running", "Trial running") +
      btn("good", "Trial good") + btn("ng", "Trial NG") + btn("po", "PO closed") + "</div>";
  }
  function setStatus(s) {
    state.status = s;
    drawTrack();
    document.querySelector(".tr-po").hidden = s !== "po";
    document.querySelector(".tr-reason").hidden = ST[s].group !== "ng";
  }
  $("fTrack").addEventListener("click", function (e) { var b = e.target.closest("[data-s]"); if (b) setStatus(b.dataset.s); });
  $("fQuick").addEventListener("click", function (e) { var b = e.target.closest("[data-d]"); if (!b) return; var n = +b.dataset.d; $("fFollow").value = n ? addDays(n) : ""; });

  function openTrial(r, preset) {
    state.editing = r || null;
    var nw = !r;
    $("trNew").hidden = !nw;
    $("trTitle").textContent = nw ? "Add trial" : r.customer + " · " + r.product;
    $("custList").innerHTML = customersOf(state.rows).map(function (c) { return '<option value="' + esc(c) + '">'; }).join("");
    $("prodList").innerHTML = productsOf(state.rows).concat(PRODUCT_ORDER).filter(function (v, i, a) { return a.indexOf(v) === i; }).map(function (c) { return '<option value="' + esc(c) + '">'; }).join("");
    $("fCustomer").value = nw ? (preset.customer || "") : r.customer;
    $("fProduct").value = nw ? (preset.product || "") : r.product;
    setStatus(nw ? "pending" : r.status);
    $("fRemarks").value = nw ? "" : r.remarks; $("fNext").value = nw ? "" : r.next_action;
    $("fFollow").value = nw ? "" : (r.follow_up || ""); $("fOwner").value = nw ? (state.user ? state.user.id : "") : (r.owner || "");
    $("fMonthly").value = nw || r.monthly_qty == null ? "" : r.monthly_qty; $("fUnit").value = nw ? "" : (r.monthly_unit || "");
    $("fPic").value = nw ? "" : r.customer_pic; $("fQty").value = nw ? "" : r.po_qty; $("fReason").value = nw ? "" : r.reason;
    $("fPrice").checked = !nw && r.price_concern;
    $("trHist").hidden = nw; $("histList").innerHTML = ""; $("fNote").value = "";
    $("trMeta").textContent = nw ? "" : "Added " + fmtDate(r.created_at) + (r.created_by ? " by " + person(r.created_by) : "") + " · last change " + fmtDate(r.updated_at) + (r.updated_by ? " by " + person(r.updated_by) : "");
    $("trDel").innerHTML = !nw && isAdmin() ? '<button class="btn danger" type="button" id="btnDel">Delete</button>' : "";
    if (!$("dlgTrial").open) $("dlgTrial").showModal();
    $("dlgTrial").querySelector(".dlg-body").scrollTop = 0;
    if (nw) setTimeout(function () { $(preset.customer ? (preset.product ? "fRemarks" : "fProduct") : "fCustomer").focus(); }, 30);
    else loadLog(r.id);
  }

  function loadLog(id) {
    sb.from("product_trial_log").select("*").eq("trial_id", id).order("created_at", { ascending: false }).limit(100).then(function (res) {
      if (!state.editing || state.editing.id !== id) return;
      var list = (res && res.data) || [];
      $("histList").innerHTML = list.length ? list.map(function (l) {
        var what = l.kind === "created" ? "Trial added" + (l.new_status ? " as " + (ST[l.new_status] ? ST[l.new_status].label : l.new_status) : "")
          : l.kind === "status" ? 'Status: <span class="st st-' + esc(l.old_status) + '">' + esc(ST[l.old_status] ? ST[l.old_status].label : l.old_status) + '</span> → <span class="st st-' + esc(l.new_status) + '">' + esc(ST[l.new_status] ? ST[l.new_status].label : l.new_status) + "</span>"
          : l.kind === "note" ? "Note" : "Updated";
        return '<li class="h-' + esc(l.kind) + '"><div class="h-top"><b>' + what + '</b><span>' + esc((l.created_by ? person(l.created_by) + " · " : "") + new Date(l.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })) + "</span></div>" +
          (l.body ? '<p>' + esc(l.body) + "</p>" : "") +
          (l.kind === "note" && (l.created_by === (state.user && state.user.id) || isAdmin()) ? '<button class="linkbtn" type="button" data-delnote="' + l.id + '">Delete</button>' : "") + "</li>";
      }).join("") : '<li class="h-none">No history yet.</li>';
    });
  }
  $("btnNote").addEventListener("click", function () {
    var t = $("fNote").value.trim(); if (!t || !state.editing) return;
    var b = this; b.disabled = true;
    sb.from("product_trial_log").insert({ trial_id: state.editing.id, kind: "note", body: t, created_by: state.user.id }).then(function (res) {
      if (res.error) { toast("Could not add the note: " + res.error.message); return; }
      $("fNote").value = ""; loadLog(state.editing.id); toast("Note added");
    }).finally(function () { b.disabled = false; });
  });
  $("histList").addEventListener("click", function (e) {
    var b = e.target.closest("[data-delnote]"); if (!b) return;
    sb.from("product_trial_log").delete().eq("id", b.dataset.delnote).then(function (res) { if (res.error) toast("Could not delete: " + res.error.message); else loadLog(state.editing.id); });
  });

  $("trForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var r = state.editing;
    var row = {
      status: state.status, remarks: $("fRemarks").value.trim(), next_action: $("fNext").value.trim(),
      follow_up: $("fFollow").value || null, owner: $("fOwner").value || null, customer_pic: $("fPic").value.trim(),
      po_qty: state.status === "po" ? $("fQty").value.trim() : (r ? r.po_qty : ""),
      reason: ST[state.status].group === "ng" ? $("fReason").value.trim() : "", price_concern: $("fPrice").checked,
      monthly_qty: $("fMonthly").value === "" ? null : Number($("fMonthly").value), monthly_unit: $("fUnit").value.trim()
    };
    if (row.monthly_qty != null && !(row.monthly_qty >= 0)) { toast("Monthly need must be a number."); return; }
    if (!r) {
      row.customer = $("fCustomer").value.trim(); row.product = $("fProduct").value.trim();
      if (!row.customer || !row.product) { toast("Customer and product are required."); return; }
      var same = state.rows.find(function (x) { return x.customer.toLowerCase() === row.customer.toLowerCase() && x.product.toLowerCase() === row.product.toLowerCase(); });
      if (same) { toast("This customer already has a " + same.product + " trial: it is opened instead."); openTrial(same); return; }
      row.created_by = state.user.id;
    }
    var b = $("btnSave"); b.disabled = true;
    var q = r ? sb.from("product_trials").update(row).eq("id", r.id).select().single() : sb.from("product_trials").insert(row).select().single();
    q.then(function (res) {
      if (res.error) { toast("Could not save: " + res.error.message); return; }
      $("dlgTrial").close(); toast(r ? "Trial updated" : "Trial added"); load();
    }).finally(function () { b.disabled = false; });
  });
  $("trDel").addEventListener("click", function (e) {
    if (e.target.id === "btnDel") $("trDel").innerHTML = '<span class="confirm">Delete this trial and its history? <button class="btn danger solid" type="button" id="btnDelYes">Delete</button><button class="btn" type="button" id="btnDelNo">Keep</button></span>';
    if (e.target.id === "btnDelNo") $("trDel").innerHTML = '<button class="btn danger" type="button" id="btnDel">Delete</button>';
    if (e.target.id === "btnDelYes" && state.editing) {
      sb.from("product_trials").delete().eq("id", state.editing.id).then(function (res) {
        if (res.error) { toast("Could not delete: " + res.error.message); return; }
        $("dlgTrial").close(); toast("Trial deleted"); load();
      });
    }
  });

  // ---------- Excel ----------
  $("btnExport").addEventListener("click", function () {
    if (typeof XLSX === "undefined") { toast("The Excel tool did not load. Check your internet connection and reload."); return; }
    var data = sortedRows().map(function (r) {
      return { Customer: r.customer, Product: r.product, "Trial status": REPORT_LABEL[ST[r.status].group], Detail: ST[r.status].label,
        "Remarks / description": r.remarks, "Action plan & next steps": r.next_action, "Monthly need": r.monthly_qty == null ? "" : Number(r.monthly_qty), "Unit": r.monthly_unit || "", "Customer PIC": r.customer_pic, "Follow-up by": person(r.owner),
        "Next follow-up": r.follow_up || "", "Price concern": r.price_concern ? "Yes" : "", "PO quantity": r.po_qty, "Reason (NG / lost)": r.reason,
        "Last change": fmtDate(r.updated_at) };
    });
    var ws = XLSX.utils.json_to_sheet(data);
    ws["!cols"] = [22, 12, 14, 14, 50, 44, 12, 8, 18, 16, 14, 12, 12, 26, 14].map(function (w) { return { wch: w }; });
    var wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "Product trials");
    XLSX.writeFile(wb, "MIPOX Product Trials " + TODAY + ".xlsx");
  });
  function sortedRows() {
    var custs = customersOf(state.rows), prods = productsOf(state.rows);
    return state.rows.slice().sort(function (a, b) { return custs.indexOf(a.customer) - custs.indexOf(b.customer) || prods.indexOf(a.product) - prods.indexOf(b.product); });
  }

  // ---------- printable report (same layout as the monthly report) ----------
  var HKEY = "tamura.trials.highlights";
  $("btnPrint").addEventListener("click", function () {
    try { $("rpHigh").value = localStorage.getItem(HKEY) || ""; } catch (e) { /* storage blocked */ }
    $("dlgReport").showModal();
  });
  $("btnDoPrint").addEventListener("click", function () {
    var hl = $("rpHigh").value;
    try { localStorage.setItem(HKEY, hl); } catch (e) { /* storage blocked */ }
    var rows = sortedRows(), c = counts(rows);
    var h = '<div class="rp-h"><h1>' + esc($("rpName").value || "Product trials") + " (" + TODAY.slice(0, 4) + ')</h1><p>Status update as of ' + esc(fmtDate(TODAY, true)) + "</p></div>" +
      '<div class="rp-k"><div class="b"><b>' + c.customers + '</b>Customers</div><div class="b"><b>' + c.total + '</b>Total Trials</div><div class="g"><b>' + c.good +
      '</b>Trial Good</div><div class="r"><b>' + c.ng + '</b>Trial NG</div><div class="a"><b>' + c.pending + "</b>Pending Trial</div></div>";
    var lines = hl.split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
    var nh = needsHtml(); if (nh) h += '<div class="rp-nd"><h2>Monthly Need</h2>' + nh + "</div>";
    if (lines.length) h += '<div class="rp-hl"><h2>Key Highlights</h2><ul>' + lines.map(function (l) {
      var m = l.match(/^([^:]{1,40}):\s*(.*)$/); return "<li>" + (m ? "<b>" + esc(m[1]) + ":</b> " + esc(m[2]) : esc(l)) + "</li>";
    }).join("") + "</ul></div>";
    h += '<table class="rp-t"><colgroup><col style="width:13%"><col style="width:9%"><col style="width:12%"><col style="width:10%"><col style="width:30%"><col style="width:26%"></colgroup><thead><tr><th>Customer</th><th>Product</th><th>Trial Status</th><th>Monthly Need</th><th>Remarks / Description</th><th>Action Plan &amp; Next Steps</th></tr></thead>';
    customersOf(rows).forEach(function (cu, ci) {
      var mine = rows.filter(function (r) { return r.customer === cu; });
      h += '<tbody class="' + (ci % 2 ? "alt" : "") + '">' + mine.map(function (r, i) {
        var g = ST[r.status].group;
        return "<tr>" + (i === 0 ? '<td class="cu" rowspan="' + mine.length + '">' + esc(cu) + "</td>" : "") + '<td class="pr">' + esc(r.product) + '</td><td class="s s-' + g + '">' + esc(REPORT_LABEL[g]) +
          (r.status === "po" ? '<small>PO closed' + (r.po_qty ? " · " + esc(r.po_qty) : "") + "</small>" : r.status !== "good" && r.status !== "pending" && r.status !== "ng" ? "<small>" + esc(ST[r.status].label) + "</small>" : "") +
          "</td><td class=\"mn\">" + esc(need(r).replace(" / month", "")) + "</td><td>" + esc(r.remarks) + "</td><td>" + esc(r.next_action) + (r.follow_up && g !== "ng" ? '<small>Follow-up ' + esc(fmtDate(r.follow_up)) + (r.customer_pic ? " · " + esc(r.customer_pic) : "") + "</small>" : "") + "</td></tr>";
      }).join("") + "</tbody>";
    });
    h += '</table><p class="rp-f">PT. Tamura Trade Indonesia | MIPOX Trial &amp; Sales Tracking | Updated ' + esc(fmtDate(TODAY)) + "</p>";
    $("report").innerHTML = h;
    $("dlgReport").close();
    setTimeout(function () { window.print(); }, 60);
  });
})();
