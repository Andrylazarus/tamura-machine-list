/* Tamura Service Portal — Search: one box over tickets, ticket updates, daily report, machines and stock.
   Every row the account can see (the database rules decide), newest first, up to LIMIT per group. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var cfg = window.APP_CONFIG || {};
  var LIMIT = 30, SHOW = 5;
  var state = { user: null, people: {}, q: "", res: null, tab: "all", open: {} };

  var VIEWS = ["viewLogin", "viewPending", "viewApp"];
  function show(id) { VIEWS.forEach(function (v) { $(v).hidden = v !== id; }); }
  function msg(el, text) { el.textContent = text; el.className = "msg err"; el.hidden = !text; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function fmtDate(s) { if (!s) return ""; var p = String(s).slice(0, 10).split("-").map(Number); return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); }
  function displayName(email) {
    if (!email) return "";
    var local = email.split("@")[0].replace(/[._-]+/g, " ").replace(/\d+/g, " ").trim();
    return (local || email).split(/\s+/).map(function (w) { return w[0].toUpperCase() + w.slice(1); }).join(" ");
  }
  function person(id) { var p = state.people[id]; return p ? p : (state.user && id === state.user.id ? displayName(state.user.email) : ""); }
  var code = function (n) { return "TSK-" + String(n).padStart(3, "0"); };
  var STATUS = { todo: "To do", progress: "In progress", waiting: "Waiting", done: "Done" };

  if (!window.supabase || !window.supabase.createClient || !cfg.SUPABASE_URL) {
    show("viewLogin"); msg($("loginMsg"), "The login service did not load. Check your internet connection and reload the page."); return;
  }
  var sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  // ---------- login (same account as every other page) ----------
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
      $("userEmail").textContent = user.email || "";
      $("userRole").textContent = role; $("userRole").className = "role " + role;
      var setOwner = function (ok) { document.querySelectorAll("[data-owner]").forEach(function (a) { a.hidden = !ok; }); };
      setOwner(role === "admin");
      if (role !== "admin" && window.APP_IS_OWNER) window.APP_IS_OWNER(user.email).then(setOwner);
      show("viewApp");
      sb.rpc("team_members").then(function (r) {
        (r && r.data || []).forEach(function (m) { var nm = (m.name || "").trim(); state.people[m.id] = nm && nm.indexOf("@") < 0 ? nm : displayName(m.email); });
        if (state.res) render();
      });
      var q0 = new URLSearchParams(location.search).get("q");
      if (q0) { $("sq").value = q0; run(q0); } else $("sq").focus();
    });
  }
  show("viewLogin");
  sb.auth.getSession().then(function (r) { var s = r.data && r.data.session; if (s && s.user) enter(s.user); });
  sb.auth.onAuthStateChange(function (ev, s) {
    if (ev === "SIGNED_OUT") { state.user = null; show("viewLogin"); }
    else if (ev === "SIGNED_IN" && s && s.user) setTimeout(function () { enter(s.user); }, 0);
  });

  // ---------- search ----------
  // PostgREST "or" filter: quote the value so commas, dots and brackets in a serial number are safe
  function orIlike(cols, q) {
    var v = '"*' + q.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[%*]/g, "") + '*"';
    return cols.map(function (c) { return c + ".ilike." + v; }).join(",");
  }
  // Several words: each word may be in a different field ("SIIX line 3" = customer SIIX + line 3)
  function words(q) { return window.APP_WORDS(q); }
  // Value of a field as compared: normalized, and a machine line written as just "3" counts as "line3"
  function val(row, c) { var v = String(row[c] == null ? "" : row[c]); return window.APP_NORM(c === "line" && /^\s*\d+\s*$/.test(v) ? "line" + v.trim() : v); }
  // Short words ("3", "L2") must be a whole word, so "line 3" does not match "Line 13" or serial "0331"
  // For highlighting the original text
  function rx(w) {
    var ln = w.match(/^line(\d+)$/);
    if (ln) return "(?:^|[^a-z0-9])((?:line|ln|l)?[\\s._-]*" + ln[1] + ")(?![0-9])";
    var e = w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); return w.length <= 2 ? "(?:^|[^a-z0-9])(" + e + ")(?![a-z0-9])" : "(" + e + ")";
  }
  function inCols(row, cols, w) { return cols.some(function (c) { return window.APP_HAS(val(row, c), w); }); }
  function hits(row, cols, q) { return words(q).some(function (w) { return inCols(row, cols, w); }); }       // any word (for what to show)
  function matchAll(row, cols, q) { return words(q).every(function (w) { return inCols(row, cols, w); }); }   // every word (what counts as a result)
  // One PostgREST filter: or=(and(or(<word 1 in any column>),or(<word 2 in any column>),…))
  function orEach(query, cols, q) {
    var ws = words(q).map(function (w) { var ln = w.match(/^line(\d+)$/); return ln ? ln[1] : w; });
    if (ws.length < 2) return query.or(orIlike(cols, ws[0] || q.trim()));
    return query.or("and(" + ws.map(function (w) { return "or(" + orIlike(cols, w) + ")"; }).join(",") + ")");
  }
  function get(p) { return Promise.resolve(p).then(function (r) { return r && !r.error ? (r.data || []) : []; }, function () { return []; }); }

  var GROUPS = [
    { k: "tasks", label: "Tickets", icon: '<path d="M9 11l3 3 8-8"/><path d="M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h11"/>',
      cols: ["title", "details", "customer", "category"] },
    { k: "notes", label: "Ticket updates", icon: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
      cols: ["body"] },
    { k: "daily", label: "Daily report", icon: '<path d="M9 4h6M8 4H6a1 1 0 0 0-1 1v15a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-2"/><path d="M9 11h6M9 15h4"/>',
      cols: ["description", "problem", "customer", "machine", "location", "activity_type", "next_action"] },
    { k: "machines", label: "Machines", icon: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
      cols: ["customer", "serial", "model", "brand", "kind", "line", "ip", "location", "notes"] },
    { k: "stock", label: "Stock", icon: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8M12 13v8"/>',
      cols: ["name", "part_no", "model", "brand", "location", "notes"] }
  ];
  var G = {}; GROUPS.forEach(function (g) { G[g.k] = g; });

  var seq = 0;
  function run(q) {
    q = q.trim(); state.q = q; state.open = {};
    var u = new URL(location.href); if (q) u.searchParams.set("q", q); else u.searchParams.delete("q"); history.replaceState(null, "", u);
    if (q.length < 2) { state.res = null; $("sTabs").hidden = true; $("sHint").hidden = false; $("sOut").innerHTML = q ? '<div class="s-empty">Type at least 2 letters.</div>' : ""; return; }
    var my = ++seq;
    $("sHint").hidden = true; $("sOut").innerHTML = '<div class="s-load"></div>';
    var num = (q.match(/^(?:tsk[\s-]*)?0*(\d{1,6})$/i) || [])[1];
    var jobs = [
      get((num ? sb.from("tasks").select("id,num,title,details,customer,category,status,due,assignee,assignee_label,kind,updated_at").or(orIlike(G.tasks.cols, q) + ",num.eq." + num)
               : orEach(sb.from("tasks").select("id,num,title,details,customer,category,status,due,assignee,assignee_label,kind,updated_at"), G.tasks.cols, q))
        .order("updated_at", { ascending: false }).limit(LIMIT)),
      get(words(q).map(function (w) { var ln = w.match(/^line(\d+)$/); return ln ? ln[1] : w; }).reduce(function (qq, w) { return qq.ilike("body", "%" + w.replace(/[%_]/g, "\\$&") + "%"); },
          sb.from("task_notes").select("id,task_id,body,created_at,created_by,tasks(num,title,customer,kind)"))
        .order("created_at", { ascending: false }).limit(LIMIT)),
      get(orEach(sb.from("daily_reports").select("id,report_date,customer,location,machine,activity_type,description,problem,next_action,status,created_by,task_id"), G.daily.cols, q)
        .order("report_date", { ascending: false }).limit(LIMIT)),
      get(orEach(sb.from("machines").select("id,customer,brand,kind,model,line,serial,ip,location,notes,next_cal,status"), G.machines.cols, q)
        .order("customer").limit(LIMIT)),
      get(orEach(sb.from("stock_items").select("id,kind,brand,model,name,part_no,qty,unit,location,notes"), G.stock.cols, q)
        .order("name").limit(LIMIT))
    ];
    Promise.all(jobs).then(function (r) {
      if (my !== seq) return;
      var isNum = function (t) { return num && Number(t.num) === Number(num); };
      state.res = {
        tasks: r[0].filter(function (t) { return t.kind !== "activity" && (isNum(t) || matchAll(t, G.tasks.cols, q)); })
          .sort(function (a, b) { return (isNum(b) ? 1 : 0) - (isNum(a) ? 1 : 0); }),
        notes: r[1].filter(function (n) { return (!n.tasks || n.tasks.kind !== "activity") && matchAll(n, G.notes.cols, q); }),
        daily: r[2].filter(function (d) { return matchAll(d, G.daily.cols, q); }),
        machines: r[3].filter(function (m) { return m.status !== "rejected" && matchAll(m, G.machines.cols, q); }),
        stock: r[4].filter(function (s) { return matchAll(s, G.stock.cols, q); })
      };
      if (state.tab !== "all" && !state.res[state.tab].length) state.tab = "all";
      render();
    });
  }

  // ---------- results ----------
  function mark(text, q) {
    var s = String(text == null ? "" : text), ws = words(q).sort(function (a, b) { return b.length - a.length; });
    if (!ws.length) return esc(s);
    var re = new RegExp(ws.map(rx).join("|"), "gi"), out = "", i = 0, mm;
    while ((mm = re.exec(s))) {
      var hit = mm.slice(1).filter(function (x) { return x != null; })[0] || mm[0], at = mm.index + mm[0].lastIndexOf(hit);
      out += esc(s.slice(i, at)) + "<mark>" + esc(hit) + "</mark>"; i = at + hit.length;
      if (mm[0].length === 0) re.lastIndex++;
    }
    return out + esc(s.slice(i));
  }
  // A short piece of a long text, around the first match
  function snip(text, q, len) {
    var s = String(text || "").replace(/\s+/g, " ").trim(); len = len || 160;
    if (s.length <= len) return mark(s, q);
    var low = s.toLowerCase(), at = -1;
    words(q).forEach(function (w) { var k = low.indexOf(w); if (k >= 0 && (at < 0 || k < at)) at = k; });
    var from = Math.max(0, Math.min(at - 50, s.length - len));
    if (at < 0) from = 0;
    return (from > 0 ? "…" : "") + mark(s.slice(from, from + len), q) + (from + len < s.length ? "…" : "");
  }
  function firstHit(row, cols, q) { for (var i = 0; i < cols.length; i++) if (hits(row, [cols[i]], q)) return row[cols[i]]; return ""; }
  function meta(parts) { return '<div class="s-m">' + parts.filter(Boolean).join("") + "</div>"; }
  function m(t) { return "<span>" + t + "</span>"; }

  var ROW = {
    tasks: function (t, q) {
      var who = t.assignee ? person(t.assignee) : t.assignee_label;
      var extra = hits(t, ["details"], q) && !hits(t, ["title"], q) ? '<div class="s-s">' + snip(t.details, q) + "</div>" : "";
      return '<a class="s-r" href="../tasks/?task=' + encodeURIComponent(t.id) + '"><div class="s-t"><span class="code">' + code(t.num) + "</span>" + mark(t.title, q) + "</div>" +
        meta(['<span class="st s-' + esc(t.status) + '">' + esc(STATUS[t.status] || t.status) + "</span>", t.customer ? m(mark(t.customer, q)) : "",
          t.category ? m(esc(t.category)) : "", t.due ? m("Work date " + esc(fmtDate(t.due))) : "", who ? m(esc(who)) : ""]) + extra + "</a>";
    },
    notes: function (n, q) {
      var t = n.tasks || {};
      return '<a class="s-r" href="../tasks/?task=' + encodeURIComponent(n.task_id) + '"><div class="s-t">' + (t.num ? '<span class="code">' + code(t.num) + "</span>" : "") + esc(t.title || "Ticket") + "</div>" +
        meta([person(n.created_by) ? m(esc(person(n.created_by))) : "", m(esc(fmtDate(n.created_at))), t.customer ? m(esc(t.customer)) : ""]) +
        '<div class="s-s">' + snip(n.body, q) + "</div></a>";
    },
    daily: function (d, q) {
      var title = [d.activity_type, d.customer].filter(Boolean).join(" · ") || "Activity";
      var body = hits(d, ["description"], q) ? d.description : firstHit(d, ["problem", "next_action", "machine", "location"], q) || d.description;
      return '<a class="s-r" href="../daily/?date=' + encodeURIComponent(d.report_date) + (words(q).length === 1 ? "&q=" + encodeURIComponent(q) : "") + '"><div class="s-t">' + mark(title, q) + "</div>" +
        meta([m(esc(fmtDate(d.report_date))), person(d.created_by) ? m(esc(person(d.created_by))) : "", d.machine ? m(mark(d.machine, q)) : "", d.task_id ? m("Linked to a ticket") : ""]) +
        '<div class="s-s">' + snip(body, q) + "</div></a>";
    },
    machines: function (x, q) {
      var name = [x.brand, x.kind, x.model].filter(Boolean).join(" ") || "Machine";
      var more = hits(x, ["notes", "location", "ip"], q) && !hits(x, ["customer", "serial", "model", "brand", "kind", "line"], q) ? '<div class="s-s">' + snip(firstHit(x, ["notes", "location", "ip"], q), q) + "</div>" : "";
      return '<a class="s-r" href="../?q=' + encodeURIComponent(x.serial || x.customer) + '"><div class="s-t">' + mark(name, q) + "</div>" +
        meta([m(mark(x.customer, q)), x.line ? m(mark(x.line, q)) : "", x.serial ? m("S/N " + mark(x.serial, q)) : "", x.next_cal ? m("Next calibration " + esc(fmtDate(x.next_cal))) : "",
          x.status === "pending" ? m("Waiting for approval") : ""]) + more + "</a>";
    },
    stock: function (s, q) {
      return '<a class="s-r" href="../stock/?q=' + encodeURIComponent(s.part_no || s.name) + '"><div class="s-t">' + mark(s.name, q) + "</div>" +
        meta([s.part_no ? m(mark(s.part_no, q)) : "", [s.brand, s.model].filter(Boolean).length ? m(mark([s.brand, s.model].filter(Boolean).join(" "), q)) : "",
          m("<b>" + esc(s.qty) + "</b> " + esc(s.unit || "")), s.location ? m(mark(s.location, q)) : ""]) + "</a>";
    }
  };

  function render() {
    var res = state.res, q = state.q; if (!res) return;
    var total = GROUPS.reduce(function (a, g) { return a + res[g.k].length; }, 0);
    var tabs = $("sTabs"); tabs.hidden = !total;
    tabs.innerHTML = '<button class="s-tab" role="tab" data-t="all" aria-selected="' + (state.tab === "all") + '">All <b>' + total + "</b></button>" +
      GROUPS.map(function (g) { var n = res[g.k].length; return '<button class="s-tab" role="tab" data-t="' + g.k + '" aria-selected="' + (state.tab === g.k) + '"' + (n ? "" : " disabled") + ">" + g.label + " <b>" + (n >= LIMIT ? LIMIT + "+" : n) + "</b></button>"; }).join("");
    if (!total) { $("sOut").innerHTML = '<div class="s-empty"><b>Nothing found for “' + esc(q) + '”</b>Try a shorter word, part of a serial number, or a ticket number like TSK-012.</div>'; return; }
    $("sOut").innerHTML = GROUPS.filter(function (g) { return res[g.k].length && (state.tab === "all" || state.tab === g.k); }).map(function (g) {
      var list = res[g.k], all = state.tab !== "all" || state.open[g.k], vis = all ? list : list.slice(0, SHOW);
      return '<section class="s-group"><header class="s-gh"><span class="s-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + g.icon + "</svg></span>" + g.label +
        ' <span class="n">' + (list.length >= LIMIT ? LIMIT + "+" : list.length) + "</span></header>" +
        vis.map(function (r) { return ROW[g.k](r, q); }).join("") +
        (vis.length < list.length ? '<button class="s-more" type="button" data-more="' + g.k + '">Show all ' + list.length + " " + g.label.toLowerCase() + "</button>" : "") + "</section>";
    }).join("");
  }

  $("sForm").addEventListener("submit", function (e) { e.preventDefault(); $("sq").blur(); run($("sq").value); });
  var t; $("sq").addEventListener("input", function () { var v = this.value; clearTimeout(t); t = setTimeout(function () { run(v); }, 350); });
  $("sTabs").addEventListener("click", function (e) { var b = e.target.closest("[data-t]"); if (!b || b.disabled) return; state.tab = b.dataset.t; render(); });
  $("sOut").addEventListener("click", function (e) { var b = e.target.closest("[data-more]"); if (!b) return; state.open[b.dataset.more] = true; render(); });
})();
