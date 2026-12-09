/* Tamura Service Portal — Orders: PO beli (to suppliers) and PO jual (from customers), linked to Stocks (supabase/orders.sql).
   Receive adds to stock, Deliver takes out of stock; both through order_move() so stock and history always agree.
   Admin and sales create and change orders and see prices; viewers see orders without prices. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var cfg = window.APP_CONFIG || {};
  var state = { user: null, role: "", people: {}, orders: [], lines: [], prices: {}, stock: [], tab: "sell", filter: "open", q: "",
                editing: null, draftLines: [], ready: false };

  // Status per kind, in order
  var FLOW = {
    buy:  [["draft", "Draft"], ["ordered", "Ordered"], ["partial", "Partly received"], ["received", "Received"]],
    sell: [["draft", "Draft"], ["confirmed", "Confirmed"], ["partial", "Partly delivered"], ["delivered", "Delivered"], ["invoiced", "Invoiced"], ["paid", "Paid"]]
  };
  var LABEL = { draft: "Draft", ordered: "Ordered", confirmed: "Confirmed", partial: "Partial", received: "Received", delivered: "Delivered", invoiced: "Invoiced", paid: "Paid", cancelled: "Cancelled" };
  var OPEN = { draft: 1, ordered: 1, confirmed: 1, partial: 1 };
  var KIND_LABEL = { part: "Spare part", machine: "Machine", product: "Product" };

  var VIEWS = ["viewLogin", "viewPending", "viewApp"];
  function show(id) { VIEWS.forEach(function (v) { $(v).hidden = v !== id; }); }
  function msg(el, text) { el.textContent = text; el.className = "msg err"; el.hidden = !text; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function toast(t) { var el = $("toast"); el.textContent = t; el.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(function () { el.hidden = true; }, 4000); }
  function displayName(email) {
    if (!email) return "";
    var local = email.split("@")[0].replace(/[._-]+/g, " ").replace(/\d+/g, " ").trim();
    return (local || email).split(/\s+/).map(function (w) { return w[0].toUpperCase() + w.slice(1); }).join(" ");
  }
  function person(id) { return id ? (state.people[id] || (state.user && id === state.user.id ? displayName(state.user.email) : "")) : ""; }
  function iso(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  var TODAY = iso(new Date());
  function fmtDate(s) { if (!s) return ""; var p = String(s).slice(0, 10).split("-").map(Number); return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); }
  function money(n) { return "Rp " + Number(n || 0).toLocaleString("id-ID", { maximumFractionDigits: 0 }); }
  function canEdit() { return state.role === "admin" || state.role === "sales"; }   // also the only ones who see prices
  function stockOf(id) { return state.stock.find(function (s) { return s.id === id; }); }
  function itemName(s) { return s ? s.name + (s.brand ? " · " + s.brand : "") + (s.part_no ? " · " + s.part_no : "") : "(removed item)"; }
  function linesOf(o) { return state.lines.filter(function (l) { return l.order_id === o.id; }).sort(function (a, b) { return a.sort - b.sort; }); }
  function total(o) { return linesOf(o).reduce(function (t, l) { return t + l.qty * (state.prices[l.id] || 0); }, 0); }
  function errText(e) { var m = (e && (e.message || e.details)) || String(e); return /row-level security|permission/i.test(m) ? "Only admin and sales can change orders." : m; }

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
      if (window.APP_VIEW_ROLE) role = window.APP_VIEW_ROLE(role);
      if (window.APP_FOR_SALES && window.APP_FOR_SALES(role)) return;
      if (role !== "admin" && role !== "viewer" && role !== "sales") { $("pendingEmail").textContent = user.email || ""; show("viewPending"); return; }
      state.role = role;
      $("userEmail").textContent = user.email || ""; $("userRole").textContent = role; $("userRole").className = "role " + role;
      var setOwner = function (ok) { document.querySelectorAll("[data-owner]").forEach(function (a) { a.hidden = !ok; }); };
      setOwner(role === "admin");
      if (role !== "admin" && window.APP_IS_OWNER) window.APP_IS_OWNER(user.email).then(setOwner);
      $("btnNewBuy").hidden = $("btnNewSell").hidden = !canEdit();
      show("viewApp");
      sb.rpc("team_members").then(function (r) { ((r && r.data) || []).forEach(function (m) { state.people[m.id] = displayName(m.email); }); });
      load().then(openFromUrl);
      try { sb.channel("orders").on("postgres_changes", { event: "*", schema: "public", table: "orders" }, function () { clearTimeout(load._t); load._t = setTimeout(load, 500); }).subscribe(); } catch (e) { /* optional */ }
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
    return Promise.all([
      sb.from("orders").select("*").order("order_date", { ascending: false }).range(0, 4999),
      sb.from("order_lines").select("*").range(0, 19999),
      canEdit() ? sb.from("order_prices").select("*").range(0, 19999) : Promise.resolve({ data: [] }),
      sb.from("stock_items").select("id,kind,name,brand,model,part_no,qty,unit").order("name").range(0, 4999)
    ]).then(function (r) {
      if (r[0].error) {
        $("list").innerHTML = '<div class="t-empty"><b>Orders are not set up yet.</b>Run <code>supabase/orders.sql</code> in Supabase → SQL Editor, then reload this page.</div>';
        $("oSub").textContent = ""; return;
      }
      state.orders = r[0].data || []; state.lines = r[1].data || []; state.stock = r[3].data || [];
      state.prices = {}; ((r[2] && r[2].data) || []).forEach(function (p) { state.prices[p.line_id] = Number(p.unit_price) || 0; });
      state.ready = true;
      render();
    });
  }
  function openFromUrl() {
    var u = new URLSearchParams(location.search);
    if (u.get("id")) { var o = state.orders.find(function (x) { return x.id === u.get("id"); }); if (o) { state.tab = o.kind; render(); openOrder(o); } }
    else if (u.get("new") && canEdit()) { state.tab = u.get("new") === "buy" ? "buy" : "sell"; render(); openOrder(null, state.tab, { party: u.get("party") || "", trial: u.get("trial") || "", stock: u.get("stock") || "" }); }
  }

  // ---------- list ----------
  function doneOf(o) { var ls = linesOf(o), q = 0, d = 0; ls.forEach(function (l) { q += l.qty; d += l.done_qty; }); return { q: q, d: d }; }
  function matches(o) {
    if (o.kind !== state.tab) return false;
    if (state.filter === "open" && !OPEN[o.status]) return false;
    if (state.filter === "bill" && !(o.status === "delivered" || o.status === "invoiced")) return false;
    if (state.filter === "late" && !(OPEN[o.status] && o.expected_date && o.expected_date < TODAY)) return false;
    if (state.q) {
      var hay = [o.number, o.party, o.invoice_no, o.notes, LABEL[o.status]].concat(linesOf(o).map(function (l) { return itemName(stockOf(l.stock_id)); })).join(" · ");
      if (!(window.APP_MATCH ? window.APP_MATCH(hay, state.q) : hay.toLowerCase().indexOf(state.q.toLowerCase()) >= 0)) return false;
    }
    return true;
  }
  function render() {
    var mine = state.orders.filter(function (o) { return o.kind === state.tab; });
    var sell = state.tab === "sell";
    $("nSell").textContent = state.orders.filter(function (o) { return o.kind === "sell" && OPEN[o.status]; }).length || "";
    $("nBuy").textContent = state.orders.filter(function (o) { return o.kind === "buy" && OPEN[o.status]; }).length || "";
    document.querySelectorAll(".o-tab").forEach(function (b) { b.setAttribute("aria-selected", String(b.dataset.k === state.tab)); });
    $("oSub").textContent = state.orders.length + " orders · " + state.stock.length + " stock items" + (canEdit() ? "" : " · prices are visible to admin and sales");
    var open = mine.filter(function (o) { return OPEN[o.status]; }), late = open.filter(function (o) { return o.expected_date && o.expected_date < TODAY; });
    var bill = mine.filter(function (o) { return o.status === "delivered" || o.status === "invoiced"; });
    var k = function (f, n, label, cls, sub) { return '<button class="t-kpi ' + cls + '" type="button" data-f="' + f + '" aria-pressed="' + (state.filter === f) + '"><b>' + n + "</b><span>" + label + "</span>" + (sub ? "<small>" + sub + "</small>" : "") + "</button>"; };
    var openValue = canEdit() ? money(open.reduce(function (t, o) { return t + total(o); }, 0)) : "";
    $("kpis").innerHTML = k("open", open.length, sell ? "Open (to deliver)" : "Open (to receive)", "amber", openValue) + k("late", late.length, sell ? "Past delivery date" : "Past arrival date", late.length ? "red" : "blue") +
      (sell ? k("bill", bill.length, "Delivered, not paid", "green", canEdit() ? money(bill.reduce(function (t, o) { return t + total(o); }, 0)) : "") : "") + k("all", mine.length, "All " + (sell ? "PO jual" : "PO beli"), "blue");
    var rows = mine.filter(matches);
    $("showing").innerHTML = state.filter !== "all" || state.q ? esc(rows.length + " of " + mine.length) + ' <button class="linkbtn" type="button" data-all="1">Show all</button>' : "";
    if (!state.ready) return;
    if (!mine.length) { $("list").innerHTML = '<div class="t-empty"><b>No ' + (sell ? "PO jual" : "PO beli") + " yet.</b>" + (canEdit() ? "Add one with “+ " + (sell ? "PO jual" : "PO beli") + "”." : "Admin and sales add orders here.") + "</div>"; return; }
    if (!rows.length) { $("list").innerHTML = '<div class="t-empty">No order matches.</div>'; return; }
    $("list").innerHTML = '<div class="o-row o-hrow"><span>Date</span><span>' + (sell ? "Customer" : "Supplier") + '</span><span>Items</span><span>' + (sell ? "Delivered" : "Received") + "</span><span>Status</span>" + (canEdit() ? '<span class="r">Total</span>' : "") + "</div>" +
      rows.map(function (o) {
        var ls = linesOf(o), dq = doneOf(o), pct = dq.q ? Math.round(dq.d / dq.q * 100) : 0;
        var items = ls.slice(0, 2).map(function (l) { var s = stockOf(l.stock_id); return esc(s ? s.name : "?") + " <b>× " + l.qty + "</b>"; }).join(", ") + (ls.length > 2 ? " <em>+" + (ls.length - 2) + " more</em>" : "");
        var late = OPEN[o.status] && o.expected_date && o.expected_date < TODAY;
        return '<button class="o-row" type="button" data-id="' + esc(o.id) + '"><span class="o-date">' + esc(fmtDate(o.order_date)) + "</span>" +
          '<span class="o-party"><b>' + esc(o.party) + "</b><small>" + esc(o.number || "no PO number") + (o.invoice_no ? " · inv " + esc(o.invoice_no) : "") + "</small></span>" +
          '<span class="o-items">' + (items || "<em>no items</em>") + "</span>" +
          '<span class="o-prog"><span class="bar"><i style="width:' + pct + '%"></i></span><small>' + dq.d + " / " + dq.q + "</small></span>" +
          '<span><span class="os os-' + esc(o.status) + '">' + esc(LABEL[o.status]) + "</span>" + (late ? '<small class="o-late">' + (sell ? "delivery" : "arrival") + " " + esc(fmtDate(o.expected_date)) + "</small>" : "") + "</span>" +
          (canEdit() ? '<span class="r o-total">' + esc(money(total(o))) + "</span>" : "") + "</button>";
      }).join("");
  }
  document.querySelector(".o-tabs").addEventListener("click", function (e) { var b = e.target.closest("[data-k]"); if (b) { state.tab = b.dataset.k; if (state.filter === "bill" && state.tab === "buy") state.filter = "open"; render(); } });
  $("kpis").addEventListener("click", function (e) { var b = e.target.closest("[data-f]"); if (b) { state.filter = b.dataset.f; render(); } });
  $("showing").addEventListener("click", function (e) { if (e.target.closest("[data-all]")) { state.filter = "all"; state.q = ""; $("oq").value = ""; render(); } });
  var qt; $("oq").addEventListener("input", function () { var v = this.value; clearTimeout(qt); qt = setTimeout(function () { state.q = v.trim(); render(); }, 150); });
  $("list").addEventListener("click", function (e) { var b = e.target.closest("[data-id]"); if (b) openOrder(state.orders.find(function (o) { return o.id === b.dataset.id; })); });
  $("btnNewSell").addEventListener("click", function () { openOrder(null, "sell", {}); });
  $("btnNewBuy").addEventListener("click", function () { openOrder(null, "buy", {}); });
  document.querySelectorAll("dialog").forEach(function (d) { d.addEventListener("click", function (e) { if (e.target.closest("[data-close]") || e.target === d) d.close(); }); });

  // ---------- order dialog ----------
  var kindNow = "sell", trialNow = "";
  function locked() { var o = state.editing; return !canEdit() || (o && (o.status === "cancelled" || o.status === "paid")); }
  function openOrder(o, kind, preset) {
    preset = preset || {};
    state.editing = o || null; kindNow = o ? o.kind : kind; trialNow = o ? (o.trial_id || "") : (preset.trial || "");
    var sell = kindNow === "sell";
    $("odTitle").textContent = (o ? "" : "New ") + (sell ? "PO jual" : "PO beli") + (o ? " · " + o.party : "");
    $("lParty").textContent = sell ? "Customer" : "Supplier";
    $("lNumber").textContent = sell ? "Customer PO number" : "Our PO number";
    $("lExpected").textContent = sell ? "Delivery date" : "Expected arrival";
    $("partyList").innerHTML = state.orders.filter(function (x) { return x.kind === kindNow; }).map(function (x) { return x.party; })
      .filter(function (v, i, a) { return a.indexOf(v) === i; }).map(function (v) { return '<option value="' + esc(v) + '">'; }).join("");
    $("stockList").innerHTML = state.stock.map(function (s) { return '<option value="' + esc(itemName(s)) + '">' + esc(s.qty + " " + (s.unit || "") + " in stock") + "</option>"; }).join("");
    $("fParty").value = o ? o.party : (preset.party || ""); $("fNumber").value = o ? o.number : "";
    $("fDate").value = o ? o.order_date : TODAY; $("fExpected").value = o ? (o.expected_date || "") : "";
    $("fInvoice").value = o ? o.invoice_no : ""; $("fNotes").value = o ? o.notes : "";
    document.querySelector(".od-inv").hidden = !sell;
    state.draftLines = o ? linesOf(o).map(function (l) { return { id: l.id, stock_id: l.stock_id, qty: l.qty, done: l.done_qty, price: state.prices[l.id] || 0 }; })
      : (preset.stock ? [{ stock_id: preset.stock, qty: 1, done: 0, price: 0 }] : [{ stock_id: "", qty: 1, done: 0, price: 0 }]);
    ["fParty", "fNumber", "fDate", "fExpected", "fInvoice", "fNotes"].forEach(function (id) { $(id).disabled = locked(); });
    $("btnAddLine").hidden = locked();
    $("odMove").hidden = true;
    drawFlow(); drawLines(); drawActions();
    $("odMeta").textContent = o ? "Added " + fmtDate(o.created_at) + (o.created_by ? " by " + person(o.created_by) : "") + " · last change " + fmtDate(o.updated_at) + (o.updated_by ? " by " + person(o.updated_by) : "") : "";
    $("odHist").hidden = true;
    if (o) loadMoves(o);
    if (!$("dlgOrder").open) $("dlgOrder").showModal();
    $("dlgOrder").querySelector(".dlg-body").scrollTop = 0;
  }
  function drawFlow() {
    var o = state.editing, st = o ? o.status : "draft", steps = FLOW[kindNow];
    if (st === "cancelled") { $("odFlow").innerHTML = '<div class="od-cancel">This order was cancelled.</div>'; return; }
    var at = steps.findIndex(function (s) { return s[0] === st; });
    $("odFlow").innerHTML = '<ol class="trk' + "" + '">' + steps.map(function (s, i) {
      return '<li class="' + (i < at ? "done" : i === at ? "now" : "todo") + '"><span class="dot"></span><span class="lb">' + esc(s[1]) + "</span></li>";
    }).join("") + "</ol>";
  }
  function drawLines() {
    var lk = locked(), sell = kindNow === "sell", price = canEdit();
    var head = '<div class="ol ol-h"><span>Item</span><span>Qty</span>' + (price ? "<span>Unit price</span><span>Amount</span>" : "") + "<span>" + (sell ? "Delivered" : "Received") + "</span><span></span></div>";
    $("odLines").innerHTML = head + state.draftLines.map(function (l, i) {
      var s = stockOf(l.stock_id), done = l.done > 0;
      var stockNote = s ? '<small class="' + (sell && s.qty < l.qty - l.done ? "short" : "") + '">' + s.qty + " " + esc(s.unit || "") + " in stock" + (KIND_LABEL[s.kind] ? " · " + KIND_LABEL[s.kind] : "") + "</small>" : "";
      return '<div class="ol" data-i="' + i + '"><span class="ol-item"><input class="li-item" list="stockList" value="' + esc(s ? itemName(s) : "") + '" placeholder="Type to pick an item from Stocks"' + (lk || done ? " disabled" : "") + ">" + stockNote + "</span>" +
        '<span><input class="li-qty" type="number" min="' + Math.max(1, l.done) + '" step="1" value="' + l.qty + '"' + (lk ? " disabled" : "") + "></span>" +
        (price ? '<span><input class="li-price" type="number" min="0" step="any" value="' + (l.price || "") + '" placeholder="0"' + (lk ? " disabled" : "") + '></span><span class="li-amt">' + esc(money(l.qty * (l.price || 0))) + "</span>" : "") +
        '<span class="li-done">' + l.done + " / " + l.qty + "</span>" +
        "<span>" + (!lk && !done ? '<button class="li-del" type="button" title="Remove" aria-label="Remove item">×</button>' : "") + "</span></div>";
    }).join("") + (price ? '<div class="ol ol-total"><span>Total</span><span></span><span></span><span class="li-amt">' + esc(money(state.draftLines.reduce(function (t, l) { return t + l.qty * (l.price || 0); }, 0))) + "</span><span></span><span></span></div>" : "");
  }
  $("odLines").addEventListener("change", function (e) {
    var row = e.target.closest("[data-i]"); if (!row) return; var l = state.draftLines[+row.dataset.i];
    if (e.target.classList.contains("li-item")) {
      var v = e.target.value.trim(), s = state.stock.find(function (x) { return itemName(x) === v; }) || state.stock.find(function (x) { return x.name.toLowerCase() === v.toLowerCase(); });
      l.stock_id = s ? s.id : ""; if (!s && v) toast("Pick an item from the list (it must exist in Stocks).");
    }
    if (e.target.classList.contains("li-qty")) l.qty = Math.max(1, parseInt(e.target.value, 10) || 1);
    if (e.target.classList.contains("li-price")) l.price = Math.max(0, Number(e.target.value) || 0);
    drawLines();
  });
  $("odLines").addEventListener("click", function (e) { var b = e.target.closest(".li-del"); if (!b) return; state.draftLines.splice(+b.closest("[data-i]").dataset.i, 1); drawLines(); });
  $("btnAddLine").addEventListener("click", function () { state.draftLines.push({ stock_id: "", qty: 1, done: 0, price: 0 }); drawLines(); var ins = $("odLines").querySelectorAll(".li-item"); if (ins.length) ins[ins.length - 1].focus(); });

  // Buttons for the next step of the order
  function drawActions() {
    var o = state.editing, sell = kindNow === "sell", b = "";
    $("btnSave").hidden = locked();
    if (o && canEdit()) {
      var dq = doneOf(o);
      if (o.status === "draft") b += '<button class="btn ok" type="button" data-act="confirm">' + (sell ? "Confirm order" : "Mark as ordered") + "</button>";
      if (o.status === "ordered" || o.status === "confirmed" || o.status === "partial") b += '<button class="btn ok" type="button" data-act="move">' + (sell ? "Deliver…" : "Receive…") + "</button>";
      if (sell && o.status === "delivered") b += '<button class="btn ok" type="button" data-act="invoiced">Mark invoiced</button>';
      if (sell && o.status === "invoiced") b += '<button class="btn ok" type="button" data-act="paid">Mark paid</button>';
      if (dq.d === 0 && o.status !== "cancelled") b += '<button class="btn danger" type="button" data-act="cancel">Cancel order</button>';
      if (o.status === "draft" || o.status === "cancelled") b += '<button class="btn danger" type="button" data-act="delete">Delete</button>';
    }
    if (o && o.trial_id) b += '<a class="btn" href="../trials/?id=' + encodeURIComponent(o.trial_id) + '">Product trial →</a>';
    $("odLeft").innerHTML = b;
  }

  function collect() {
    var row = { party: $("fParty").value.trim(), number: $("fNumber").value.trim(), order_date: $("fDate").value || TODAY,
      expected_date: $("fExpected").value || null, invoice_no: kindNow === "sell" ? $("fInvoice").value.trim() : "", notes: $("fNotes").value.trim() };
    if (!row.party) { toast((kindNow === "sell" ? "Customer" : "Supplier") + " is required."); return null; }
    var ls = state.draftLines.filter(function (l) { return l.stock_id; });
    if (!ls.length) { toast("Add at least one item from Stocks."); return null; }
    if (state.draftLines.some(function (l) { return !l.stock_id; })) { toast("Every item must be picked from the Stocks list (or remove the empty row)."); return null; }
    return { row: row, lines: ls };
  }
  // Save the header, then the lines (insert new, update changed, delete removed), then prices
  function saveOrder(extra) {
    var c = collect(); if (!c) return Promise.reject(null);
    var o = state.editing, row = Object.assign(c.row, extra || {});
    if (!o) { row.kind = kindNow; row.status = row.status || "draft"; row.created_by = state.user.id; if (trialNow) row.trial_id = trialNow; }
    var q = o ? sb.from("orders").update(row).eq("id", o.id).select().single() : sb.from("orders").insert(row).select().single();
    return q.then(function (res) {
      if (res.error) throw res.error;
      var saved = res.data, keep = c.lines.filter(function (l) { return l.id; }).map(function (l) { return l.id; });
      var gone = o ? linesOf(o).filter(function (l) { return keep.indexOf(l.id) < 0; }).map(function (l) { return l.id; }) : [];
      var jobs = [];
      if (gone.length) jobs.push(sb.from("order_lines").delete().in("id", gone));
      c.lines.forEach(function (l, i) {
        var lr = { order_id: saved.id, stock_id: l.stock_id, qty: l.qty, sort: i };
        jobs.push((l.id ? sb.from("order_lines").update(lr).eq("id", l.id).select().single() : sb.from("order_lines").insert(lr).select().single()).then(function (r) {
          if (r.error) throw r.error;
          return canEdit() ? sb.from("order_prices").upsert({ line_id: r.data.id, unit_price: l.price || 0 }).then(function (p) { if (p.error) throw p.error; }) : null;
        }));
      });
      return Promise.all(jobs).then(function (rs) { rs.forEach(function (r) { if (r && r.error) throw r.error; }); return saved; });
    });
  }
  $("odForm").addEventListener("submit", function (e) {
    e.preventDefault(); if (locked()) return;
    var b = $("btnSave"); b.disabled = true;
    saveOrder().then(function (saved) {
      toast(state.editing ? "Order saved" : "Order added");
      return load().then(function () { openOrder(state.orders.find(function (x) { return x.id === saved.id; })); });
    }, function (err) { if (err) toast("Could not save: " + errText(err)); }).finally(function () { b.disabled = false; });
  });

  $("odLeft").addEventListener("click", function (e) {
    var b = e.target.closest("[data-act]"); if (!b) return;
    var o = state.editing, act = b.dataset.act, sell = kindNow === "sell";
    var setStatus = function (st, extra) {
      return saveOrder(Object.assign({ status: st }, extra || {})).then(function () { toast("Order: " + LABEL[st]); return load().then(function () { openOrder(state.orders.find(function (x) { return x.id === o.id; })); }); },
        function (err) { if (err) toast("Could not change: " + errText(err)); });
    };
    if (act === "confirm") setStatus(sell ? "confirmed" : "ordered");
    if (act === "invoiced") { if (!$("fInvoice").value.trim()) { toast("Fill in the invoice number first."); $("fInvoice").focus(); return; } setStatus("invoiced"); }
    if (act === "paid") setStatus("paid");
    if (act === "cancel") { b.outerHTML = '<span class="confirm">Cancel this order? <button class="btn danger solid" type="button" data-act="cancelyes">Cancel order</button></span>'; }
    if (act === "cancelyes") setStatus("cancelled");
    if (act === "delete") { b.outerHTML = '<span class="confirm">Delete this order? <button class="btn danger solid" type="button" data-act="deleteyes">Delete</button></span>'; }
    if (act === "deleteyes") sb.from("orders").delete().eq("id", o.id).select("id").then(function (res) {
      if (res.error || !res.data || !res.data.length) { toast("Could not delete: " + (res.error ? errText(res.error) : "not allowed")); return; }
      $("dlgOrder").close(); toast("Order deleted"); load();
    });
    if (act === "move") drawMove();
  });

  // Receive / deliver: quantity per line (default: what is left)
  function drawMove() {
    var o = state.editing, sell = o.kind === "sell", ls = linesOf(o).filter(function (l) { return l.done_qty < l.qty; });
    $("odMove").hidden = false;
    $("odMove").innerHTML = "<h3>" + (sell ? "Deliver to " + esc(o.party) + ": takes the items out of stock" : "Receive from " + esc(o.party) + ": adds the items to stock") + "</h3>" +
      ls.map(function (l) {
        var s = stockOf(l.stock_id), left = l.qty - l.done_qty, can = sell && s ? Math.min(left, s.qty) : left;
        return '<label class="mv-l"><span><b>' + esc(s ? s.name : "?") + "</b><small>" + left + " to " + (sell ? "deliver" : "receive") + (s ? " · " + s.qty + " " + esc(s.unit || "") + " in stock now" : "") + "</small></span>" +
          '<input type="number" min="0" max="' + left + '" step="1" value="' + can + '" data-line="' + esc(l.id) + '"></label>';
      }).join("") +
      '<label class="mv-note">Note (delivery order, surat jalan…)<input id="mvNote" maxlength="300"></label>' +
      '<div class="mv-act"><button class="btn" type="button" id="btnMvNo">Cancel</button><button class="btn ok solid" type="button" id="btnMvYes">' + (sell ? "Deliver and update stock" : "Receive and update stock") + "</button></div>";
    $("odMove").scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  $("odMove").addEventListener("click", function (e) {
    if (e.target.id === "btnMvNo") { $("odMove").hidden = true; return; }
    if (e.target.id !== "btnMvYes") return;
    var o = state.editing, lines = [];
    $("odMove").querySelectorAll("[data-line]").forEach(function (i) { var q = parseInt(i.value, 10) || 0; if (q > 0) lines.push({ line: i.dataset.line, qty: q }); });
    if (!lines.length) { toast("Fill in at least one quantity."); return; }
    e.target.disabled = true;
    sb.rpc("order_move", { p_order: o.id, p_lines: lines, p_note: $("mvNote").value.trim() }).then(function (res) {
      if (res.error) { toast(res.error.message); e.target.disabled = false; return; }
      toast((o.kind === "sell" ? "Delivered" : "Received") + " · stock updated · order: " + LABEL[res.data]);
      load().then(function () { openOrder(state.orders.find(function (x) { return x.id === o.id; })); });
    });
  });

  function loadMoves(o) {
    sb.from("stock_moves").select("*").eq("order_id", o.id).order("created_at", { ascending: false }).then(function (res) {
      var list = (res && res.data) || []; if (!state.editing || state.editing.id !== o.id) return;
      $("odHist").hidden = !list.length;
      $("histList").innerHTML = list.map(function (m) {
        var s = stockOf(m.stock_id);
        return '<li><b class="' + (m.change > 0 ? "in" : "out") + '">' + (m.change > 0 ? "+" : "") + m.change + "</b> " + esc(s ? s.name : "item") + ' <span>→ ' + m.qty_after + " in stock · " +
          esc(new Date(m.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })) + (m.created_by ? " · " + esc(person(m.created_by)) : "") + (m.note ? " · " + esc(m.note) : "") + "</span></li>";
      }).join("");
    });
  }

  // ---------- Excel ----------
  $("btnExport").addEventListener("click", function () {
    if (typeof XLSX === "undefined") { toast("The Excel tool did not load. Check your internet connection and reload."); return; }
    var rows = [];
    state.orders.slice().sort(function (a, b) { return a.kind.localeCompare(b.kind) || String(b.order_date).localeCompare(a.order_date); }).forEach(function (o) {
      linesOf(o).forEach(function (l) {
        var s = stockOf(l.stock_id), r = { Type: o.kind === "sell" ? "PO jual" : "PO beli", Date: o.order_date, "PO number": o.number, "Customer / supplier": o.party, Status: LABEL[o.status],
          Item: s ? s.name : "", Brand: s ? s.brand : "", "Part no": s ? s.part_no : "", Qty: l.qty, Done: l.done_qty, Unit: s ? s.unit : "" };
        if (canEdit()) { r["Unit price"] = state.prices[l.id] || 0; r.Amount = l.qty * (state.prices[l.id] || 0); }
        r["Invoice"] = o.invoice_no; r["Expected"] = o.expected_date || ""; rows.push(r);
      });
    });
    var ws = XLSX.utils.json_to_sheet(rows), wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "Orders");
    XLSX.writeFile(wb, "Orders " + TODAY + ".xlsx");
  });
})();
