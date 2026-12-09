/* Tamura Service Portal — Product trials (MIPOX trial & sales tracking, supabase/trials.sql).
   A matrix of customers × products with status, follow-up dates, history, Excel export and a printable report. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var cfg = window.APP_CONFIG || {};
  var state = { user: null, role: "", people: {}, team: [], rows: [], log: [], filter: "all", q: "", editing: null, status: "pending" };

  // Status flow and how each one counts in the report
  var STATUS = [
    { id: "pending",   label: "Pending",       group: "pending" },
    { id: "sample",    label: "Sample sent",   group: "pending" },
    { id: "running",   label: "Trial running", group: "pending" },
    { id: "good",      label: "Trial good",    group: "good" },
    { id: "ng",        label: "Trial NG",      group: "ng" },
    { id: "quotation", label: "Quotation",     group: "good" },
    { id: "po",        label: "PO closed",     group: "good" },
    { id: "lost",      label: "Lost",          group: "ng" }
  ];
  var ST = {}; STATUS.forEach(function (s) { ST[s.id] = s; });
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
        $("matrix").innerHTML = '<div class="t-empty"><b>Product trials are not set up yet.</b>Run <code>supabase/trials.sql</code> in Supabase → SQL Editor, then reload this page.</div>';
        $("tAsOf").textContent = ""; return;
      }
      state.rows = res.data || [];
      render();
      // Link from Home: ?id=<trial> opens that trial once
      var want = new URLSearchParams(location.search).get("id");
      if (want && !load._opened) { load._opened = true; var w = state.rows.find(function (x) { return x.id === want; }); if (w) openTrial(w); }
      if (state.editing && $("dlgTrial").open) { var r = state.rows.find(function (x) { return x.id === state.editing.id; }); if (r) { state.editing = r; loadLog(r.id); } }
    });
  }

  // ---------- page ----------
  var FILTERS = [
    { id: "all", label: "All" },
    { id: "pending", label: "Pending", test: function (r) { return ST[r.status].group === "pending"; } },
    { id: "good", label: "Trial good, no PO yet", test: function (r) { return r.status === "good" || r.status === "quotation"; } },
    { id: "po", label: "PO closed", test: function (r) { return r.status === "po"; } },
    { id: "ng", label: "NG / lost", test: function (r) { return ST[r.status].group === "ng"; } },
    { id: "price", label: "Price concern", test: function (r) { return r.price_concern; } },
    { id: "due", label: "Follow-up due", test: function (r) { var n = days(r.follow_up); return n != null && n <= 0; } },
    { id: "mine", label: "Mine", test: function (r) { return state.user && r.owner === state.user.id; } }
  ];
  function matches(r) {
    var f = FILTERS.find(function (x) { return x.id === state.filter; });
    if (f && f.test && !f.test(r)) return false;
    if (state.q && !(window.APP_MATCH ? window.APP_MATCH([r.customer, r.product, r.customer_pic, r.remarks, r.next_action, person(r.owner), ST[r.status].label, r.reason].join(" · "), state.q)
                                       : [r.customer, r.product, r.remarks].join(" ").toLowerCase().indexOf(state.q.toLowerCase()) >= 0)) return false;
    return true;
  }
  function counts(rows) {
    var c = { customers: customersOf(rows).length, total: rows.length, pending: 0, good: 0, ng: 0, po: 0, late: 0 };
    rows.forEach(function (r) { c[ST[r.status].group]++; if (r.status === "po") c.po++; var n = days(r.follow_up); if (n != null && n < 0 && ST[r.status].group !== "ng") c.late++; });
    return c;
  }

  function render() {
    var rows = state.rows, c = counts(rows);
    $("tAsOf").textContent = "Status as of " + fmtDate(TODAY, true) + (rows.length ? " · last change " + fmtDate(rows.reduce(function (a, r) { return r.updated_at > a ? r.updated_at : a; }, "").slice(0, 10)) : "");
    var k = function (n, label, cls, f) { return '<button class="t-kpi ' + cls + '" type="button" data-f="' + f + '"><b>' + n + "</b><span>" + label + "</span></button>"; };
    $("kpis").innerHTML = k(c.customers, "Customers", "blue", "all") + k(c.total, "Total trials", "blue", "all") + k(c.good, "Trial good", "green", "good") +
      k(c.po, "PO closed", "green2", "po") + k(c.ng, "Trial NG / lost", "red", "ng") + k(c.pending, "Pending trial", "amber", "pending");

    $("chips").innerHTML = FILTERS.map(function (f) {
      var n = f.test ? rows.filter(f.test).length : rows.length;
      return '<button class="t-chip" type="button" data-f="' + f.id + '" aria-pressed="' + (state.filter === f.id) + '">' + esc(f.label) + " <b>" + n + "</b></button>";
    }).join("");

    renderNeeds();
    renderFollowUps();
    renderMatrix();
    $("legend").innerHTML = STATUS.map(function (s) { return '<span class="st st-' + s.id + '">' + esc(s.label) + "</span>"; }).join("") +
      '<span class="lg-note">Report counts: Trial good = good + quotation + PO · NG = NG + lost · Pending = pending + sample + running</span>';
  }

  // Sum of monthly need per product (per unit): PO closed = current business, open = still to win, NG/lost left out
  function renderNeeds() {
    var with_ = state.rows.filter(function (r) { return r.monthly_qty != null && r.monthly_qty !== ""; });
    $("needBox").hidden = !with_.length;
    if (!with_.length) return;
    var sum = function (list) {
      var by = {}; list.forEach(function (r) { var u = r.monthly_unit || ""; by[u] = (by[u] || 0) + Number(r.monthly_qty); });
      var keys = Object.keys(by); return keys.length ? keys.map(function (u) { return num(by[u]) + (u ? " " + u : ""); }).join(" + ") : "–";
    };
    $("needList").innerHTML = productsOf(state.rows).map(function (p) {
      var mine = with_.filter(function (r) { return r.product === p; });
      if (!mine.length) return "";
      var po = mine.filter(function (r) { return r.status === "po"; }), open = mine.filter(function (r) { return r.status !== "po" && ST[r.status].group !== "ng"; });
      return '<div class="t-nd"><b>' + esc(p) + '</b><span class="t-nd-po"><em>PO closed</em>' + esc(sum(po)) + '</span><span class="t-nd-op"><em>Still to win</em>' + esc(sum(open)) +
        '</span><span class="t-nd-c">' + mine.length + " customer" + (mine.length > 1 ? "s" : "") + " with a monthly need</span></div>";
    }).join("");
  }

  function renderFollowUps() {
    var list = state.rows.filter(function (r) { var n = days(r.follow_up); return n != null && n <= 7 && ST[r.status].group !== "ng"; })
      .sort(function (a, b) { return a.follow_up.localeCompare(b.follow_up); });
    $("fuBox").hidden = !list.length;
    $("fuCount").textContent = list.length + " in the next 7 days" + (list.some(function (r) { return days(r.follow_up) < 0; }) ? " · some are late" : "");
    $("fuList").innerHTML = list.map(function (r) {
      var w = when(r.follow_up);
      return '<button class="t-fi" type="button" data-id="' + esc(r.id) + '"><span class="t-when ' + w.cls + '">' + esc(w.text) + "</span>" +
        '<span class="t-fm"><b>' + esc(r.customer) + " · " + esc(r.product) + '</b><span class="st st-' + r.status + '">' + esc(ST[r.status].label) + "</span>" +
        '<span class="t-fn">' + esc(r.next_action || r.remarks || "Follow up") + "</span>" +
        '<span class="t-fp">' + esc([r.customer_pic, r.owner ? "by " + person(r.owner) : ""].filter(Boolean).join(" · ")) + "</span></span></button>";
    }).join("");
  }

  function renderMatrix() {
    var rows = state.rows;
    if (!rows.length) { $("matrix").innerHTML = '<div class="t-empty"><b>No trials yet.</b>Add the first one with “+ Add trial”.</div>'; return; }
    var prods = productsOf(rows), custs = customersOf(rows), cols = "minmax(150px,1.1fr) repeat(" + prods.length + ",minmax(0,1fr))";
    var shown = custs.filter(function (cu) { return rows.some(function (r) { return r.customer === cu && matches(r); }); });
    var h = '<div class="t-row t-hrow" style="grid-template-columns:' + cols + '"><div>Customer</div>' + prods.map(function (p) { return "<div>" + esc(p) + "</div>"; }).join("") + "</div>";
    h += shown.map(function (cu) {
      var mine = rows.filter(function (r) { return r.customer === cu; });
      var c = counts(mine);
      return '<div class="t-row" style="grid-template-columns:' + cols + '"><div class="t-cu"><b>' + esc(cu) + "</b><span>" +
        [c.po ? c.po + " PO" : "", c.good - c.po ? (c.good - c.po) + " good" : "", c.pending ? c.pending + " pending" : "", c.ng ? c.ng + " NG" : ""].filter(Boolean).join(" · ") + "</span></div>" +
        prods.map(function (p) {
          var r = mine.find(function (x) { return x.product === p; });
          if (!r) return '<button class="t-cell t-add" type="button" data-new="' + esc(cu) + "|" + esc(p) + '"><span class="t-pl">' + esc(p) + "</span>+ Add</button>";
          var w = when(r.follow_up), dim = !matches(r);
          return '<button class="t-cell g-' + ST[r.status].group + (dim ? " dim" : "") + '" type="button" data-id="' + esc(r.id) + '">' +
            '<span class="t-pl">' + esc(p) + "</span>" +
            '<span class="t-top"><span class="st st-' + r.status + '">' + esc(ST[r.status].label) + "</span>" +
            (r.price_concern ? '<span class="t-tag" title="Price concern">Price</span>' : "") + (r.po_qty && r.status === "po" ? '<span class="t-qty">' + esc(r.po_qty) + "</span>" : "") + "</span>" +
            '<span class="t-rm">' + esc(r.next_action || r.remarks) + "</span>" +
            (need(r) ? '<span class="t-need">' + esc(need(r)) + "</span>" : "") +
            (w && ST[r.status].group !== "ng" ? '<span class="t-when ' + w.cls + '">Follow-up · ' + esc(w.text) + "</span>" : "") +
            "</button>";
        }).join("") + "</div>";
    }).join("");
    if (!shown.length) h += '<div class="t-empty">No trial matches this filter.</div>';
    $("matrix").innerHTML = h;
  }

  // ---------- events on the page ----------
  $("kpis").addEventListener("click", function (e) { var b = e.target.closest("[data-f]"); if (b) { state.filter = b.dataset.f; render(); } });
  $("chips").addEventListener("click", function (e) { var b = e.target.closest("[data-f]"); if (b) { state.filter = b.dataset.f; render(); } });
  var qt; $("tq").addEventListener("input", function () { var v = this.value; clearTimeout(qt); qt = setTimeout(function () { state.q = v.trim(); render(); }, 150); });
  function onOpen(e) {
    var b = e.target.closest("[data-id],[data-new]"); if (!b) return;
    if (b.dataset.id) openTrial(state.rows.find(function (r) { return r.id === b.dataset.id; }));
    else { var p = b.dataset.new.split("|"); openTrial(null, { customer: p[0], product: p[1] }); }
  }
  $("matrix").addEventListener("click", onOpen);
  $("fuList").addEventListener("click", onOpen);
  $("btnAdd").addEventListener("click", function () { openTrial(null, {}); });
  document.querySelectorAll("dialog").forEach(function (d) { d.addEventListener("click", function (e) { if (e.target.closest("[data-close]") || e.target === d) d.close(); }); });

  // ---------- trial dialog ----------
  $("fStatus").innerHTML = STATUS.map(function (s) { return '<button type="button" role="radio" class="st st-' + s.id + '" data-s="' + s.id + '">' + esc(s.label) + "</button>"; }).join("");
  function setStatus(s) {
    state.status = s;
    $("fStatus").querySelectorAll("[data-s]").forEach(function (b) { b.setAttribute("aria-checked", String(b.dataset.s === s)); });
    document.querySelector(".tr-po").hidden = !(s === "po" || s === "quotation");
    document.querySelector(".tr-reason").hidden = !(s === "ng" || s === "lost");
  }
  $("fStatus").addEventListener("click", function (e) { var b = e.target.closest("[data-s]"); if (b) setStatus(b.dataset.s); });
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
      po_qty: (state.status === "po" || state.status === "quotation") ? $("fQty").value.trim() : (r ? r.po_qty : ""),
      reason: (state.status === "ng" || state.status === "lost") ? $("fReason").value.trim() : "", price_concern: $("fPrice").checked,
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
    if (!$("needBox").hidden) h += '<div class="rp-nd"><h2>Monthly Need</h2>' + $("needList").innerHTML + "</div>";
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
