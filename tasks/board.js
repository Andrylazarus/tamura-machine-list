(function () {
  const STATUSES = [
    { id: "todo", label: "To do", color: "var(--muted)" },
    { id: "progress", label: "In progress", color: "var(--accent)" },
    { id: "waiting", label: "Waiting / follow-up", short: "Waiting", color: "var(--warn)" },
    { id: "done", label: "Done", color: "var(--ok)" }
  ];
  const CATEGORIES = ["Customer visit", "Calibration", "Training", "Machine programming", "Repair / troubleshooting", "Report", "Admin", "Other"];
  const PRI_LABEL = { high: "High", medium: "Medium", low: "Low" };
  const PRI_RANK = { high: 0, medium: 1, low: 2 };
  const OTHER = "__other";
  const PAGE = document.body.dataset.page === "schedule" ? "schedule" : "tasks";

  const $ = (id) => document.getElementById(id);
  const setText = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null) el.append(c.nodeType ? c : document.createTextNode(String(c)));
    return el;
  }

  const state = { sec: "tasks", machReady: false, machines: [], ccReady: false, photosReady: false, filesReady: false, showDeadlines: false, lane: "todo", tasks: [], notes: {}, members: [], view: "board", quick: "", q: "", who: "", cat: "", pri: "", me: null, role: null, editing: null };
  let sb = null, channel = null;

  for (const s of STATUSES) $("fStatus").append(h("option", { value: s.id, text: s.label }));
  for (const c of CATEGORIES) { $("fCategory").append(h("option", { value: c, text: c })); $("fCat").append(h("option", { value: c, text: c })); }

  // ---------- Dates ----------
  function dayDiff(due) { if (!due) return null; const [y, m, d] = due.split("-").map(Number); const t = new Date(); t.setHours(0, 0, 0, 0); return Math.round((new Date(y, m - 1, d) - t) / 86400000); }
  function fmtDue(due) { const [y, m, d] = due.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "short" }); }
  function fmtTime(iso) { return iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""; }
  // Tasks show the date they were created (no due dates any more); activities keep their date
  function createdDate(t) { return t.created_at ? new Date(t.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : ""; }
  // Work date of a calibration task (the due column): red when it has passed and the task is not done
  function workChip(t) {
    if (!t.due) return null;
    const n = dayDiff(t.due), txt = new Date(t.due + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
    if (t.status !== "done" && n < 0) return h("span", { class: "chip overdue", title: "Work date passed " + (-n) + " day(s) ago", text: txt });
    if (t.status !== "done" && n <= 1) return h("span", { class: "chip soon", text: n === 0 ? "Today" : "Tomorrow" });
    return h("span", { class: "chip", text: txt });
  }
  function createdChip(t) { return t.created_at ? h("span", { class: "chip", title: "Created " + fmtTime(t.created_at), text: createdDate(t) }) : null; }
  const ageDays = (t) => t.created_at ? Math.floor((Date.now() - new Date(t.created_at).getTime()) / 86400000) : 9999;
  function dueChip(t) {
    if (!t.due) return null;
    const n = dayDiff(t.due);
    if (t.status === "done") return h("span", { class: "chip", text: "Due " + fmtDue(t.due) });
    if (n < 0) return h("span", { class: "chip overdue", text: "Overdue " + (-n) + "d" });
    if (n === 0) return h("span", { class: "chip soon", text: "Due today" });
    if (n <= 2) return h("span", { class: "chip soon", text: "Due " + fmtDue(t.due) });
    return h("span", { class: "chip", text: "Due " + fmtDue(t.due) });
  }
  const codeOf = (t) => (isAct(t) ? "ACT-" : "TSK-") + String(t.num || 0).padStart(3, "0");
  const isAct = (t) => t.kind === "activity";
  const hm = (v) => (v || "").slice(0, 5);
  function timeRange(t) { return t.start_time ? hm(t.start_time) + (t.end_time ? "–" + hm(t.end_time) : "") : "All day"; }
  function calUrl(t) {
    if (!t.due) return null;
    if (isAct(t) && t.start_time) {
      const d = t.due.replace(/-/g, ""), st = hm(t.start_time).replace(":", "");
      let en = t.end_time ? hm(t.end_time).replace(":", "") : String((Number(st.slice(0, 2)) + 1) % 24).padStart(2, "0") + st.slice(2);
      const det = [t.details, "Activity " + codeOf(t) + " on the Team Task Board: " + location.href.split("#")[0]].filter(Boolean).join("\n\n");
      return "https://calendar.google.com/calendar/render?action=TEMPLATE&text=" + encodeURIComponent(t.title) + "&dates=" + d + "T" + st + "00/" + d + "T" + en + "00&ctz=Asia/Jakarta&details=" + encodeURIComponent(det) + (t.customer ? "&location=" + encodeURIComponent(t.customer) : "");
    }
    const a = t.due.replace(/-/g, "");
    const [y, m, d] = t.due.split("-").map(Number);
    const n = new Date(y, m - 1, d + 1);
    const b = n.getFullYear() + String(n.getMonth() + 1).padStart(2, "0") + String(n.getDate()).padStart(2, "0");
    const details = [t.details, t.customer ? "Customer: " + t.customer : "", "Task " + codeOf(t) + " on the Team Task Board: " + location.href.split("#")[0]].filter(Boolean).join("\n\n");
    return "https://calendar.google.com/calendar/render?action=TEMPLATE&text=" + encodeURIComponent(t.title) + "&dates=" + a + "/" + b + "&details=" + encodeURIComponent(details) + (t.customer ? "&location=" + encodeURIComponent(t.customer) : "");
  }

  // ---------- People ----------
  function displayName(email) {
    if (!email) return "";
    const local = email.split("@")[0].replace(/[._-]+/g, " ").replace(/\d+/g, " ").trim();
    return (local || email).split(/\s+/).map(w => w[0].toUpperCase() + w.slice(1)).join(" ");
  }
  function personName(id) { if (!id) return ""; if (state.names && state.names[id]) return state.names[id]; const m = state.members.find(x => x.id === id); return m ? displayName(m.email) : "Former member"; }
  function initials(s) { return (s || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join(""); }
  function assigneeName(t) { return t.assignee ? personName(t.assignee) : (t.assignee_label || ""); }
  function whoNode(t) {
    const name = assigneeName(t);
    if (!name) return h("span", { class: "who" }, h("span", { text: "Unassigned" }));
    return h("span", { class: "who", title: t.assignee ? (state.members.find(x => x.id === t.assignee) || {}).email || "" : "" }, h("span", { class: "ini", text: initials(name) }), h("span", { text: name + (t.assignee === state.me ? " (you)" : "") }));
  }
  function fillMemberSelects() {
    const keepWho = $("fWho").value;
    $("fWho").replaceChildren(h("option", { value: "", text: "Everyone" }), h("option", { value: "none", text: "Unassigned" }),
      ...state.members.map(m => h("option", { value: m.id, text: displayName(m.email) + (m.id === state.me ? " (you)" : "") })));
    $("fWho").value = keepWho;
    $("fAssignee").replaceChildren(h("option", { value: "", text: "Unassigned" }),
      ...state.members.map(m => h("option", { value: m.id, text: displayName(m.email) + (m.id === state.me ? " (you)" : "") })),
      h("option", { value: OTHER, text: "Someone else…" }));
  }

  // ---------- Filtering & rendering ----------
  const isMine = (t) => state.me && t.assignee === state.me;
  // Two sections: Tasks (everything except calibration) and Calibration (category "Calibration")
  const isCal = (t) => t.category === "Calibration";
  const inSec = (t) => PAGE === "schedule" || (state.sec === "calibration" ? isCal(t) : !isCal(t));
  function visible() {
    const q = state.q.trim().toLowerCase();
    return state.tasks.filter(t => {
      if (isAct(t)) return false;
      if (!inSec(t)) return false;
      if (state.cat && t.category !== state.cat) return false;
      if (state.pri && t.priority !== state.pri) return false;
      if (state.st && !isAct(t) && (state.st === "open" ? t.status === "done" : t.status !== state.st)) return false;
      if (state.who === "none" && (t.assignee || t.assignee_label)) return false;
      if (state.who && state.who !== "none" && t.assignee !== state.who) return false;
      if (state.quick === "open" && t.status === "done") return false;
      if (state.quick === "progress" && t.status !== "progress") return false;
      if (state.quick === "new" && !(t.status !== "done" && ageDays(t) < 7)) return false;
      if (state.quick === "mine" && !isMine(t)) return false;
      if (q) {
        const hay = [t.title, t.details, t.customer, t.category, assigneeName(t), codeOf(t), ...(state.notes[t.id] || []).map(n => n.body)].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => {
      // By work date (soonest first); tasks without a work date after, newest first
      if (PAGE !== "schedule") { const ad = a.due || "9999", bd = b.due || "9999"; if (ad !== bd) return ad < bd ? -1 : 1; }
      return (b.created_at || "") < (a.created_at || "") ? -1 : (b.created_at || "") > (a.created_at || "") ? 1 : 0;   // newest first
    });
  }
  function renderStats() {
    if (PAGE === "schedule") {
      const acts = state.tasks.filter(isAct);
      const inRange = (t, a, b) => { const n = dayDiff(t.due); return n != null && n >= a && n <= b; };
      setText("sToday", acts.filter(t => inRange(t, 0, 0)).length);
      setText("sTomorrow", acts.filter(t => inRange(t, 1, 1)).length);
      setText("sWeek", acts.filter(t => inRange(t, 0, 6)).length);
      setText("sMineAct", acts.filter(t => inRange(t, 0, 6) && t.assignee === state.me).length);
      return;
    }
    const open = state.tasks.filter(t => !isAct(t) && t.status !== "done" && inSec(t));
    const allOpen = state.tasks.filter(t => !isAct(t) && t.status !== "done");
    setText("secNTasks", String(allOpen.filter(t => !isCal(t)).length));
    setText("secNCal", String(allOpen.filter(isCal).length));
    document.querySelectorAll("[data-sec]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.sec === state.sec)));
    setText("sOpen", open.length);
    setText("sOver", open.filter(t => t.status === "progress").length);
    setText("sWeek", open.filter(t => ageDays(t) < 7).length);
    setText("sMine", open.filter(isMine).length);
    document.querySelectorAll("[data-quick]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.quick === state.quick)));
  }
  function card(t) {
    const n = (state.notes[t.id] || []).length;
    const el = h("button", { class: "card st-" + (t.status || "todo"), type: "button", draggable: "true", onclick: () => openDrawer(t) },
      h("div", { class: "row" }, h("span", { class: "code", text: codeOf(t) }), dlButton(t, true)),
      h("div", { class: "t", text: t.title }),
      h("div", { class: "chips" }, t.due ? workChip(t) : createdChip(t), t.category ? h("span", { class: "chip", text: t.category }) : null, t.customer ? h("span", { class: "chip", text: t.customer }) : null),
      h("div", { class: "row" }, whoNode(t), h("span", { class: "card-counts" },
        fileCount(t) ? h("span", { class: "notes-n", title: "Files in ticket updates", text: "\u{1F4CE} " + fileCount(t) }) : null,
        n ? h("span", { class: "notes-n", title: "Messages in the discussion", text: "\u{1F4AC} " + n }) : null))
    );
    el.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/plain", t.id); e.dataTransfer.effectAllowed = "move"; });
    return el;
  }
  function renderBoard(list) {
    const tabs = h("div", { class: "lane-tabs", role: "tablist", "aria-label": "Status" },
      STATUSES.map(s => h("button", { type: "button", role: "tab", "aria-selected": String(state.lane === s.id), onclick: () => { state.lane = s.id; render(); } },
        h("span", { class: "dot", style: "background:" + s.color }), h("span", { class: "lbl", text: mobile.matches && s.short ? s.short : s.label }), h("span", { class: "n", text: String(list.filter(t => t.status === s.id).length) }))));
    const board = h("div", { class: "board" });
    for (const s of STATUSES) {
      const items = list.filter(t => t.status === s.id);
      const lane = h("section", { class: "lane" + (state.lane === s.id ? " active" : ""), "aria-label": s.label },
        h("div", { class: "lane-h" }, h("h2", null, h("span", { class: "dot", style: "background:" + s.color }), s.label), h("span", { class: "n", text: String(items.length) })),
        items.length ? items.map(card) : h("div", { class: "lane-empty", text: s.id === "done" ? "Finished tasks land here" : "No tasks" }));
      lane.addEventListener("dragover", (e) => { e.preventDefault(); lane.classList.add("drop"); });
      lane.addEventListener("dragleave", () => lane.classList.remove("drop"));
      lane.addEventListener("drop", (e) => { e.preventDefault(); lane.classList.remove("drop"); moveTask(e.dataTransfer.getData("text/plain"), s.id); });
      board.append(lane);
    }
    return h("div", null, tabs, board);
  }
  // List view: click a column heading to sort by it, click again to reverse
  // Columns of the list; the Calibration section adds the work date (stored in the due column)
  const ALL_COLS = [
    { k: "num", label: "ID", val: t => t.num || 0, cell: t => h("td", null, h("span", { class: "code", text: codeOf(t) })) },
    { k: "title", label: "Task", val: t => (t.title || "").toLowerCase(), cell: t => h("td", null, h("b", { text: t.title })) },
    { k: "status", label: "Status", val: t => STATUSES.findIndex(s => s.id === t.status), cell: t => { const s = STATUSES.find(x => x.id === t.status) || STATUSES[0]; return h("td", null, h("span", { class: "status-pill", style: "color:" + s.color + ";border:1px solid currentColor", text: s.label })); } },
    { k: "who", label: "Assigned to", val: t => (assigneeName(t) || "\uffff").toLowerCase(), cell: t => h("td", null, whoNode(t)) },
    { k: "work", label: "Work date", val: t => t.due || "9999-12-31", cell: t => h("td", { class: "num" }, workChip(t) || h("span", { class: "muted", text: "Not set" })) },
    { k: "created", label: "Created", val: t => t.created_at || "", cell: t => h("td", { class: "num", title: fmtTime(t.created_at) }, createdDate(t) || "–") },
    { k: "files", label: "Service report", val: t => -fileList(t.files).length, cell: t => h("td", null, dlButton(t) || h("span", { class: "muted", text: "–" })) },
    { k: "customer", label: "Customer", val: t => (t.customer || "\uffff").toLowerCase(), cell: t => h("td", null, t.customer || "–") }
  ];
  const colsNow = () => ALL_COLS.filter(c => !c.cal || state.sec === "calibration");
  const SORT_COLS = ALL_COLS;
  function sortList(list) {
    const c = SORT_COLS.find(x => x.k === state.sortK); if (!c) return list;
    const dir = state.sortDir === "desc" ? -1 : 1;
    return list.map((t, i) => [t, i]).sort((a, b) => {
      const x = c.val(a[0]), y = c.val(b[0]);
      return (x < y ? -1 : x > y ? 1 : a[1] - b[1]) * dir;
    }).map(p => p[0]);
  }
  function renderList(list) {
    list = sortList(list);
    const cols = colsNow();
    const body = h("tbody");
    if (!list.length) body.append(h("tr", null, h("td", { colspan: String(cols.length), style: "color:var(--muted);text-align:center;padding:24px", text: "No tasks match these filters." })));
    for (const t of list) {
      body.append(h("tr", { class: "r", tabindex: "0", onclick: () => openDrawer(t), onkeydown: (e) => { if (e.key === "Enter") openDrawer(t); } },
        ...cols.map(c => c.cell(t))));
    }
    return h("div", { class: "list-wrap" }, h("table", { class: "list" },
      h("thead", null, h("tr", null, cols.map(c => {
        const on = state.sortK === c.k;
        return h("th", { "aria-sort": on ? (state.sortDir === "desc" ? "descending" : "ascending") : "none" },
          h("button", { type: "button", class: "sort" + (on ? " on" : ""), title: "Sort by " + c.label,
            onclick: () => { if (on) state.sortDir = state.sortDir === "desc" ? "asc" : "desc"; else { state.sortK = c.k; state.sortDir = "asc"; } render(); } },
            c.label, h("span", { class: "arr", "aria-hidden": "true", text: on ? (state.sortDir === "desc" ? "\u25BC" : "\u25B2") : "\u2195" })));
      }))), body));
  }
  function dayLabel(d) {
    const n = dayDiff(d);
    const nice = new Date(d + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
    return { main: n === 0 ? "Today" : n === 1 ? "Tomorrow" : n === -1 ? "Yesterday" : nice, sub: (n >= -1 && n <= 1) ? nice : "" };
  }
  function renderSchedule() {
    const q = state.q.trim().toLowerCase();
    const match = (t) => {
      if (state.cat && t.category !== state.cat) return false;
      if (state.who === "none" && (t.assignee || t.assignee_label)) return false;
      if (state.who && state.who !== "none" && t.assignee !== state.who) return false;
      if (q && ![t.title, t.details, t.customer, t.category, assigneeName(t), codeOf(t)].join(" ").toLowerCase().includes(q)) return false;
      return true;
    };
    const from = state.showPast ? -14 : 0;
    const items = state.tasks.filter(t => t.due && match(t) && dayDiff(t.due) >= from &&
      (isAct(t) || (state.showDeadlines && t.status !== "done" && (!state.pri || t.priority === state.pri))));
    const days = {};
    for (const t of items) (days[t.due] = days[t.due] || []).push(t);
    const order = (t) => isAct(t) ? (t.start_time ? "0" + t.start_time : "00") : "2";
    const bar = h("div", { class: "sched-bar" },
      h("p", { class: "hint", text: "Visits, training, meetings and other activities, day by day." }),
      h("button", { class: "btn", type: "button", text: state.showPast ? "Hide past days" : "Show past 14 days", onclick: () => { state.showPast = !state.showPast; render(); } }));
    const keys = Object.keys(days).sort();
    if (!keys.length) return h("div", { class: "sched" }, bar, h("div", { class: "sched-empty" },
      h("p", { style: "margin:0 0 12px", text: "No activities scheduled yet." }),
      h("button", { class: "btn primary", type: "button", text: "+ Add an activity", onclick: () => openDrawer(null, "activity") })));
    return h("div", { class: "sched" }, bar, keys.map(d => {
      const n = dayDiff(d), lab = dayLabel(d);
      return h("section", { class: "day" + (n === 0 ? " today" : "") + (n < 0 ? " past" : "") },
        h("h3", null, h("b", { text: lab.main }), lab.sub ? h("span", { text: lab.sub }) : null),
        h("div", { class: "day-items" }, days[d].sort((a, b) => order(a).localeCompare(order(b))).map(t => {
          const who = assigneeName(t);
          const meta = [t.customer, who + (t.assignee === state.me ? " (you)" : "")].filter(Boolean).join(" · ");
          return h("button", { class: "ev" + (isAct(t) ? "" : " deadline"), type: "button", onclick: () => openDrawer(t) },
            h("span", { class: "time", text: isAct(t) ? timeRange(t) : "Deadline" }),
            h("span", null, h("div", { class: "t", text: t.title }), meta ? h("div", { class: "m", text: meta }) : null),
            h("span", { class: "tag", text: isAct(t) ? (t.category || "Activity") : (STATUSES.find(s => s.id === t.status) || {}).label }));
        })));
    }));
  }
  const mobile = window.matchMedia("(max-width: 700px)");
  mobile.addEventListener("change", () => render());
  // "Filtered by" bar: every active filter as a chip with ✕, plus Clear filters
  const QUICK_LABEL = { open: "Open tasks", progress: "In progress", new: "New in 7 days", mine: "Assigned to me" };
  function renderActiveFilters() {
    const bar = $("activeFilters"); if (!bar) return;
    const chips = [];
    const add = (label, clear) => chips.push(h("button", { type: "button", class: "af-chip", title: "Remove this filter", onclick: () => { clear(); render(); } }, h("span", { text: label }), h("b", { "aria-hidden": "true", text: "\u00D7" })));
    if (state.quick) add(QUICK_LABEL[state.quick] || state.quick, () => { state.quick = ""; });
    if (state.st && $("fSt")) add("Status: " + $("fSt").selectedOptions[0].text, () => { state.st = ""; $("fSt").value = ""; });
    if (state.who) add(state.who === "none" ? "Unassigned" : "Assigned to " + $("fWho").selectedOptions[0].text, () => { state.who = ""; $("fWho").value = ""; });
    if (state.cat) add("Category: " + state.cat, () => { state.cat = ""; $("fCat").value = ""; });
    if (state.pri) add("Priority: " + $("fPri").selectedOptions[0].text.replace(/^Priority:\s*/, ""), () => { state.pri = ""; $("fPri").value = ""; });
    if (state.q.trim()) add("Search: \u201C" + state.q.trim() + "\u201D", () => { state.q = ""; $("q").value = ""; });
    bar.hidden = !chips.length;
    if (!chips.length) { bar.replaceChildren(); return; }
    const n = visible().length;
    bar.replaceChildren(h("span", { class: "af-label", text: "Filtered by" }), ...chips,
      h("button", { type: "button", class: "af-clear", text: "Clear filters", onclick: () => {
        state.quick = state.st = state.who = state.cat = state.pri = state.q = "";
        ["fSt", "fWho", "fCat", "fPri", "q"].forEach(id => { if ($(id)) $(id).value = ""; });
        render();
      } }),
      h("span", { class: "af-count", text: n + (n === 1 ? " task" : " tasks") }));
  }
  function render() {
    renderStats();
    renderActiveFilters();
    const list = visible();
    // Phone: with a filter on, jump to a status tab that has results instead of showing an empty one
    const filtering = state.quick || state.st || state.who || state.cat || state.pri || state.q.trim();
    if (mobile.matches && filtering && list.length && !list.some(t => t.status === state.lane)) state.lane = (STATUSES.find(s => list.some(t => t.status === s.id)) || STATUSES[0]).id;
    // No board any more: a table on computers, a list of cards on phones
    $("main").replaceChildren(PAGE === "schedule" ? renderSchedule() : mobile.matches ? renderCardList(list) : renderList(list));
    if ($("fCat")) $("fCat").hidden = PAGE !== "schedule" && state.sec === "calibration";
    const customers = [...new Set(state.tasks.map(t => t.customer).filter(Boolean))].sort();
    $("customerList").replaceChildren(...customers.map(c => h("option", { value: c })));
    if (state.editing) { const t = current(); if (t) { renderThread(); renderMeta(t); } }
  }

  let toastTimer;
  function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 2600); }
  function notice(msg) { const n = $("notice"); n.textContent = msg || ""; n.hidden = !msg; }
  function fail(what, err) { console.error(err); toast(what + ": " + ((err && err.message) || "check your connection and try again")); }

  // ---------- Drawer ----------
  const current = () => state.tasks.find(t => t.id === state.editing);
  const canDelete = (t) => state.role === "admin" || t.created_by === state.me;
  function renderMeta(t) {
    $("metaLine").textContent = "Created " + fmtTime(t.created_at) + " by " + (personName(t.created_by) || "someone") +
      (t.updated_at && t.updated_at !== t.created_at ? " · Last updated " + fmtTime(t.updated_at) + " by " + (personName(t.updated_by) || "someone") : "");
    const url = calUrl(t); $("calLink").hidden = !url; if (url) $("calLink").href = url;
  }
  let drawerKind = "task";
  function setKind(k) {
    drawerKind = k;
    const act = k === "activity";
    document.querySelectorAll("[data-kind]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.kind === k)));
    $("lStatus").hidden = act; $("lPriority").hidden = true;
    $("lStart").hidden = !act; $("lEnd").hidden = !act;
    syncWorkDate();
    $("lTitle").textContent = act ? "Activity" : "Task";
    $("fDue").required = act;
    // Customer is required for tasks; schedule activities (meetings, training) may have none
    $("fCustomer").required = !act;
    $("fCustomer").placeholder = act ? "Optional" : "Required, e.g. PT Polytron";
    if ($("lCustomer")) $("lCustomer").querySelector(".req").hidden = act;
    $("fTitle").placeholder = act ? "e.g. Customer visit at PT ABC, SPI training for new trainees" : "e.g. Calibrate Koh Young SPI at customer line 3";
    const t = current();
    $("dTitle").textContent = act ? (t ? "Activity details" : "New activity") : (t ? "Task details" : "New task");
  }
  // Tasks and activities live on separate pages, so each page only creates its own kind.
  document.querySelector(".kind-seg").hidden = true;
  function openDrawer(t, kind, fromHistory) {
    state.editing = t ? t.id : null;
    // An existing task opens as its own full page (desktop and phone); new tasks keep the side panel
    const full = !!(t && VIEW_FIRST);
    $("drawer").classList.toggle("full", full);
    document.body.classList.toggle("page-open", full);
    $("dClose").textContent = full ? (mobile.matches ? "← Back" : "← Back to tasks") : "Close";
    if (full && !fromHistory && !(history.state && history.state.ttbTask === t.id)) {
      const url = location.pathname + "?task=" + encodeURIComponent(codeOf(t));
      if (history.state && history.state.ttbTask) history.replaceState({ ttbTask: t.id }, "", url);
      else history.pushState({ ttbTask: t.id }, "", url);
    }
    $("dTitle").textContent = t ? "Task details" : "New task";
    $("dCode").textContent = t ? codeOf(t) : "";
    $("fTitle").value = t ? t.title : "";
    $("fDesc").value = t ? t.details : "";
    $("fStatus").value = t ? t.status : "todo";
    $("fPriority").value = t ? t.priority : "medium";
    $("fDue").value = t && t.due ? t.due : "";
    $("fStart").value = t ? hm(t.start_time) : "";
    $("fEnd").value = t ? hm(t.end_time) : "";
    setKind(t ? (isAct(t) ? "activity" : "task") : (PAGE === "schedule" ? "activity" : "task"));
    $("fCategory").value = t ? (CATEGORIES.includes(t.category) ? t.category : "Other") : (state.sec === "calibration" && PAGE !== "schedule" ? "Calibration" : "Customer visit");
    syncWorkDate();
    $("fCustomer").value = t ? t.customer : "";
    if (t && t.assignee && state.members.some(m => m.id === t.assignee)) $("fAssignee").value = t.assignee;
    else if (t && t.assignee_label) { $("fAssignee").value = OTHER; }
    else $("fAssignee").value = t ? "" : (state.me || "");
    $("fAssigneeLabel").value = t ? t.assignee_label : "";
    if ($("ccPick")) { $("ccWrap").hidden = !state.ccReady || (t ? isAct(t) : PAGE === "schedule"); drawCcPick(t && Array.isArray(t.cc_emails) ? t.cc_emails : []); }
    machSel = new Set(t && Array.isArray(t.machine_ids) ? t.machine_ids : []); $("machFilter").value = ""; syncMachines();
    resetNotePhotos();
    formFiles = t ? fileList(t.files).slice() : []; formNew = []; formRemoved = [];
    if ($("filesWrap")) { $("filesWrap").hidden = true; drawFormFiles(); }   // service report is uploaded from the task view, not the edit form
    resetNoteFiles();
    $("otherWrap").hidden = $("fAssignee").value !== OTHER;
    $("followSec").hidden = !t;
    $("delBtn").hidden = !(t && canDelete(t));
    $("confirmDel").hidden = true;
    $("noteText").value = "";
    $("calLink").hidden = true;
    $("metaLine").textContent = "";
    if (t) { renderMeta(t); renderThread(); }
    $("drawer").classList.add("open"); $("drawer").setAttribute("aria-hidden", "false"); $("scrim").classList.add("open");
    // An existing task opens on its discussion; the Edit button switches to the form
    if (t && VIEW_FIRST) { renderView(t); setMode(true); $("drawer").querySelector(".d-body").scrollTop = 0; }
    else { setMode(false); if (!t || !window.matchMedia("(max-width: 700px)").matches) setTimeout(() => $("fTitle").focus(), 50); }
  }
  const VIEW_FIRST = PAGE === "tasks";
  function setMode(viewing) {
    $("drawer").classList.toggle("viewing", viewing);
    $("drawer").classList.toggle("editing", !viewing && !!state.editing && VIEW_FIRST);
    if (state.editing && VIEW_FIRST) { const t = current(); $("dTitle").textContent = (viewing ? "Task " : "Edit task ") + (t ? codeOf(t) : ""); }
    $("cancelBtn").textContent = !viewing && state.editing && VIEW_FIRST ? "Back to discussion" : "Cancel";
  }
  function renderView(t) {
    const st = STATUSES.find(s => s.id === t.status), who = assigneeName(t);
    const prop = (label, ...val) => h("div", { class: "v-prop" }, h("dt", { text: label }), h("dd", null, ...val));
    const n = t.due ? dayDiff(t.due) : null;
    const dueText = !t.due ? "No due date" : fmtDue(t.due) + (t.status === "done" ? "" : n < 0 ? " · overdue " + (-n) + "d" : n === 0 ? " · today" : n <= 2 ? " · in " + n + "d" : "");
    const ccList = Array.isArray(t.cc_emails) ? t.cc_emails : [];
    $("viewCard").replaceChildren(...[
      h("div", { class: "v-top" },
        h("div", { class: "v-badges" }, h("span", { class: "code", text: codeOf(t) }),
          st ? h("span", { class: "v-badge", style: "--c:" + st.color, text: st.label }) : null,
          ),
        h("button", { class: "btn", type: "button", text: "✎ Edit", onclick: () => { setMode(false); $("fTitle").focus(); } })),
      h("h3", { class: "v-title", text: t.title }),
      h("dl", { class: "v-props" },
        prop("Assigned to", who ? h("span", { class: "who" }, h("span", { class: "ini", text: initials(who) }), h("span", { text: who + (t.assignee === state.me ? " (you)" : "") })) : h("span", { class: "muted", text: "Unassigned" })),
        isAct(t) ? prop("Date", h("span", { text: dueText })) : !isAct(t) ? prop("Work date", t.due ? workChip(t) : h("span", { class: "muted", text: "Not set" })) : null,
        isAct(t) ? null : prop("Created", h("span", { text: fmtTime(t.created_at) + (personName(t.created_by) ? " by " + personName(t.created_by) : "") })),
        prop("Customer", t.customer || "–"),
        prop("Category", t.category || "–"),
        ccList.length ? prop("CC", ccList.join(", ")) : null,
        machView(t)),
      isAct(t) ? null : h("div", { class: "v-sec" }, h("div", { class: "v-label", text: "Move to" })),
      isAct(t) ? null : h("div", { class: "v-status", role: "group", "aria-label": "Move to status" },
        STATUSES.map(s => h("button", { type: "button", "aria-pressed": String(t.status === s.id), style: "--c:" + s.color,
          onclick: async () => { if (t.status === s.id) return; await moveTask(t.id, s.id); const nt = current(); if (nt) { $("fStatus").value = nt.status; renderView(nt); renderMeta(nt); } } },
          h("span", { class: "dot" }), s.short || s.label))),
      h("div", { class: "v-sec" }, h("div", { class: "v-label", text: "Details" }),
        t.details ? h("p", { class: "v-details", text: t.details }) : h("p", { class: "v-details muted", text: "No details written." })),
      state.filesReady && !isAct(t) && PAGE !== "schedule" ? srSection(t) : null,
    ].filter(Boolean));
  }
  function closeDrawer(fromHistory) {
    // A task page has its own browser history entry: closing it goes back, so the phone/browser Back button works too
    if (fromHistory !== true && history.state && history.state.ttbTask) { history.back(); return; }
    state.editing = null; $("drawer").classList.remove("open"); $("drawer").setAttribute("aria-hidden", "true"); $("scrim").classList.remove("open");
    document.body.classList.remove("page-open");
  }
  window.addEventListener("popstate", () => {
    const id = history.state && history.state.ttbTask;
    const t = id && state.tasks.find(x => x.id === id);
    if (t) openDrawer(t, null, true);
    else if ($("drawer").classList.contains("open")) closeDrawer(true);
  });
  // Discussion on one task: oldest message first, like a forum thread, with the reply box underneath
  function renderThread() {
    const notes = (state.notes[state.editing] || []).slice().sort((a, b) => a.created_at < b.created_at ? -1 : 1);
    setText("threadCount", notes.length ? String(notes.length) : "");
    $("thread").replaceChildren(...(notes.length ? notes.map(n => {
      const name = personName(n.created_by) || "Someone", mine = n.created_by === state.me;
      return h("div", { class: "note" + (mine ? " mine" : "") },
        h("span", { class: "ava", text: initials(name), "aria-hidden": "true" }),
        h("div", { class: "note-b" },
          h("div", { class: "meta" }, h("b", { text: name + (mine ? " (you)" : "") }), h("span", { text: fmtTime(n.created_at) })),
          h("p", { text: n.body }),
          Array.isArray(n.photos) && n.photos.length ? h("div", { class: "n-photos" }, n.photos.filter(p => typeof p === "string").map((p, i) =>
            h("a", { href: photoUrl(p), target: "_blank", rel: "noopener" }, h("img", { src: photoUrl(p), alt: "Photo " + (i + 1), loading: "lazy" })))) : null,
          noteFilesNode(n),
          h("div", { class: "note-act" },
            h("button", { class: "del", type: "button", text: "Reply", onclick: () => replyTo(name) }),
            (state.role === "admin" || mine) ? h("button", { class: "del", type: "button", text: "Delete", onclick: () => deleteNote(n) }) : null)));
    }) : []));
  }
  function replyTo(name) {
    const box = $("noteText"), tag = "@" + name + " ";
    if (!box.value.includes(tag)) box.value = (box.value && !/\s$/.test(box.value) ? box.value + " " : box.value) + tag;
    box.focus(); box.setSelectionRange(box.value.length, box.value.length);
  }
  $("noteText").addEventListener("input", (e) => e.target.classList.toggle("has-text", !!e.target.value));
  $("noteText").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $("noteBtn").click(); } });
  $("fAssignee").addEventListener("change", () => { $("otherWrap").hidden = $("fAssignee").value !== OTHER; if (!$("otherWrap").hidden) $("fAssigneeLabel").focus(); });

  // ---------- Writes ----------
  $("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = $("fTitle").value.trim();
    if (!title) { $("fTitle").focus(); return; }
    const a = $("fAssignee").value;
    const act = drawerKind === "activity";
    if (act && !$("fDue").value) { $("fDue").focus(); return toast("Pick a date for the activity."); }
    if (!act && !$("fCustomer").value.trim()) { $("fCustomer").focus(); return toast("Please fill in the customer."); }
    if (act && $("fStart").value && $("fEnd").value && $("fEnd").value <= $("fStart").value) { $("fEnd").focus(); return toast("End time must be after the start time."); }
    const row = {
      kind: drawerKind, start_time: act ? ($("fStart").value || null) : null, end_time: act ? ($("fEnd").value || null) : null,
      title, details: $("fDesc").value.trim(), status: act ? (current() ? current().status : "todo") : $("fStatus").value, priority: (current() && current().priority) || "medium",   // priority is no longer shown or edited
      due: $("fDue").value || null,   // activities: date; tasks: work date
      category: $("fCategory").value, customer: $("fCustomer").value.trim(),
      assignee: a && a !== OTHER ? a : null, assignee_label: a === OTHER ? $("fAssigneeLabel").value.trim() : ""
    };
    if (state.ccReady && $("ccPick") && !act) {
      const allowed = new Set(ccOptions().map(o => o.email));
      row.cc_emails = [...ccSelected].filter(e => allowed.has(e));
      if (row.cc_emails.length > 10) return toast("Up to 10 CC per task.");
    }
    if (state.machReady && !act) row.machine_ids = row.category === "Calibration" ? [...machSel].slice(0, 50) : [];
    $("saveBtn").disabled = true;
    let uploaded = [];
    if (state.filesReady && $("filesWrap") && !$("filesWrap").hidden && !act) {
      if (formNew.length) {
        $("saveBtn").textContent = "Uploading…";
        try { uploaded = await TFiles.uploadAll(sb, state.me, formNew, "task"); }
        catch (err) { $("saveBtn").disabled = false; $("saveBtn").textContent = "Save"; return fail("Couldn't upload the file", err); }
        $("saveBtn").textContent = "Save";
      }
      row.files = formFiles.concat(uploaded);
    }
    const r = state.editing ? await sb.from("tasks").update(row).eq("id", state.editing) : await sb.from("tasks").insert(row);
    $("saveBtn").disabled = false;
    if (r.error && uploaded.length) TFiles.remove(sb, uploaded.map(f => f.path));
    if (!r.error && formRemoved.length) TFiles.remove(sb, formRemoved);
    if (r.error) {
      if (/kind|start_time|end_time/.test(r.error.message || "")) return toast("Activities need a database update. Run the latest supabase/tasks.sql in the Supabase SQL Editor.");
      return fail("Couldn't save", r.error);
    }
    toast((act ? "Activity" : "Task") + (state.editing ? " updated" : " added"));
    closeDrawer();
    if (row.status === "done" && row.machine_ids && row.machine_ids.length) { toast("Saved · calibration dates of " + row.machine_ids.length + " machine(s) updated in the Machine List"); loadMachines(); }
    reload();
  });
  $("noteBtn").addEventListener("click", async () => {
    let body = $("noteText").value.trim();
    if (!state.editing || (!body && !notePhotos.length && !noteNew.length)) return;
    if (!body) body = noteNew.length ? "\u{1F4CE} " + noteNew.map(f => f.name).join(", ") : "\u{1F4F7} Photo" + (notePhotos.length > 1 ? "s" : "");
    $("noteBtn").disabled = true;
    const btnText = $("noteBtn").textContent;
    let paths = [], noteUp = [];
    try {
      if (notePhotos.length) { $("noteBtn").textContent = "Uploading…"; paths = await uploadNotePhotos(state.editing); }
      if (noteNew.length) { $("noteBtn").textContent = "Uploading…"; noteUp = await TFiles.uploadAll(sb, state.me, noteNew, "note"); }
      const row = { task_id: state.editing, body };
      if (paths.length) row.photos = paths;
      if (noteUp.length) row.files = noteUp;
      const r = await sb.from("task_notes").insert(row);
      if (r.error) { removeNotePhotos(paths); TFiles.remove(sb, noteUp.map(f => f.path)); throw r.error; }
    } catch (err) {
      $("noteBtn").disabled = false; $("noteBtn").textContent = btnText;
      return fail("Couldn't update the ticket", err);
    }
    $("noteBtn").disabled = false; $("noteBtn").textContent = btnText;
    $("noteText").value = ""; $("noteText").classList.remove("has-text");
    resetNotePhotos(); resetNoteFiles();
    toast(state.ccReady ? "Ticket updated · email sent to the team" : "Ticket updated");
    reload();
  });
  async function deleteNote(n) {
    const r = await sb.from("task_notes").delete().eq("id", n.id);
    if (r.error) return fail("Couldn't delete the note", r.error);
    removeNotePhotos(n.photos);
    // keep files that were moved to the service report
    const t0 = current(), keep = new Set(t0 ? fileList(t0.files).map(f => f.path) : []);
    if (window.TFiles) TFiles.remove(sb, fileList(n.files).map(f => f.path).filter(p => !keep.has(p)));
    reload();
  }

  // ---------- CC emails ----------
  // ---------- File attachments (bucket "service-files", private; js/files.js) ----------
  let formFiles = [], formNew = [], formRemoved = [], noteNew = [];
  function fileList(v) { return Array.isArray(v) ? v.filter(f => f && typeof f.path === "string") : []; }
  // All files of a task: its own attachments first, then files from the discussion (newest first)
  function allFiles(t) {
    const notes = (state.notes[t.id] || []).slice().sort((a, b) => a.created_at < b.created_at ? 1 : -1);
    return fileList(t.files).concat(...notes.map(n => fileList(n.files)));
  }
  // Service report section in the task view: list, upload button, remove
  function srSection(t) {
    const files = fileList(t.files);
    const input = h("input", { type: "file", multiple: true, hidden: true, accept: ".pdf,.doc,.docx,.xls,.xlsx,.xlsm,.ppt,.pptx,.jpg,.jpeg,.png,.zip" });
    const btn = h("button", { type: "button", class: "btn sr-up", onclick: () => input.click() }, h("span", { "aria-hidden": "true", text: "\u2B06" }), " Upload service report");
    input.addEventListener("change", async () => {
      const picked = [...input.files].filter(f => { if (f.size > TFiles.MAX) { toast(f.name + " is larger than 20 MB."); return false; } return true; });
      input.value = "";
      if (!picked.length) return;
      btn.disabled = true; btn.textContent = "Uploading\u2026";
      let up = [];
      try {
        up = await TFiles.uploadAll(sb, state.me, picked, "task");
        const now = current() || t;
        const r = await sb.from("tasks").update({ files: fileList(now.files).concat(up) }).eq("id", t.id);
        if (r.error) throw r.error;
        toast(up.length > 1 ? up.length + " files added to the service report" : "Service report uploaded");
        await reload(); const nt = current(); if (nt) renderView(nt);
      } catch (err) {
        if (up.length) TFiles.remove(sb, up.map(f => f.path));
        btn.disabled = false; btn.replaceChildren(h("span", { "aria-hidden": "true", text: "\u2B06" }), " Upload service report");
        fail("Couldn't upload the service report", err);
      }
    });
    const remove = (f) => async () => {
      if (!confirmDelete("Remove " + f.name + " from the service report?")) return;
      const now = current() || t;
      const r = await sb.from("tasks").update({ files: fileList(now.files).filter(x => x.path !== f.path) }).eq("id", t.id);
      if (r.error) return fail("Couldn't remove the file", r.error);
      // a file that came from a ticket update goes back to the discussion instead of being deleted
      const inNotes = (state.notes[t.id] || []).some(n => fileList(n.files).some(x => x.path === f.path));
      if (!inNotes) TFiles.remove(sb, [f.path]);
      toast(inNotes ? "Removed from the service report (still in the discussion)" : "File removed");
      await reload(); const nt = current(); if (nt) renderView(nt);
    };
    return h("div", { class: "v-sec sr" },
      h("div", { class: "v-label", text: "Service report" }),
      files.length ? h("div", { class: "att-list" }, files.map(f => attItem(f.name, f.size, openFile(f), remove(f)))) : h("p", { class: "sr-empty", text: "No service report uploaded yet." }),
      btn, input);
  }
  function confirmDelete(msg) { try { return window.confirm(msg); } catch (_) { return true; } }
  // Download button for the service report (cards and the list). One file: download it; several: pick from a menu.
  function dlButton(t, compact) {
    if (!window.TFiles || !state.filesReady) return null;
    const files = fileList(t.files); if (!files.length) return null;   // service report only: files from ticket updates stay in the discussion
    const dl = (f) => TFiles.open(sb, f.path, f.name, true).catch(err => fail("Couldn't download the file", err));
    const label = files.length === 1 ? (compact ? "Download" : "Download") : (compact ? files.length + " files" : "Download (" + files.length + ")");
    return h("span", { class: "dl", role: "button", tabindex: "0", title: files.length === 1 ? "Download " + files[0].name : "Download a file",
      onclick: (e) => { e.stopPropagation(); e.preventDefault(); files.length === 1 ? dl(files[0]) : dlMenu(e.currentTarget, files, dl); },
      onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.stopPropagation(); e.preventDefault(); e.currentTarget.click(); } } },
      h("span", { class: "dl-ic", "aria-hidden": "true", text: "\u2B07" }), label);
  }
  function dlMenu(anchor, files, dl) {
    document.querySelectorAll(".dl-menu").forEach(m => m.remove());
    const r = anchor.getBoundingClientRect();
    const menu = h("div", { class: "dl-menu", role: "menu" }, files.map(f => h("button", { type: "button", role: "menuitem", class: "dl-item",
      onclick: (e) => { e.stopPropagation(); menu.remove(); dl(f); } },
      h("span", { class: "att-ic", text: TFiles.icon(f.name) }), h("span", { class: "dl-name", text: f.name }), h("span", { class: "att-size", text: TFiles.size(f.size) }))));
    document.body.append(menu);
    const w = menu.offsetWidth;
    menu.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)) + "px";
    menu.style.top = (r.bottom + 6 + window.scrollY) + "px";
    setTimeout(() => document.addEventListener("click", function close(ev) { if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener("click", close); } }), 0);
  }
  // Files attached to ticket updates (the discussion); the service report has its own Download button
  function fileCount(t) {
    const moved = new Set(fileList(t.files).map(f => f.path));
    return (state.notes[t.id] || []).reduce((a, n) => a + fileList(n.files).filter(f => !moved.has(f.path)).length, 0);
  }
  // Files under a ticket update; ones already moved to the service report show there instead
  function noteFilesNode(n) {
    const files = fileList(n.files); if (!files.length) return null;
    const t = current(); const moved = new Set(t ? fileList(t.files).map(f => f.path) : []);
    const left = files.filter(f => !moved.has(f.path)), gone = files.length - left.length;
    return h("div", { class: "att-list" },
      ...left.map(f => attItem(f.name, f.size, openFile(f))),
      gone ? h("div", { class: "att-moved", text: (gone === 1 ? "1 file" : gone + " files") + " moved to Service report" }) : null);
  }
  function attItem(name, size, onOpen, onRemove, isNew) {
    return h("div", { class: "att" + (isNew ? " new" : "") },
      h("span", { class: "att-ic", text: window.TFiles ? TFiles.icon(name) : "FILE" }),
      onOpen ? h("button", { type: "button", class: "att-name", title: "Open " + name, text: name, onclick: onOpen }) : h("span", { class: "att-name", text: name }),
      h("span", { class: "att-size", text: (window.TFiles ? TFiles.size(size) : "") + (isNew ? " · new" : "") }),
      onRemove ? h("button", { type: "button", class: "att-x", "aria-label": "Remove " + name, text: "×", onclick: onRemove }) : null);
  }
  const openFile = (f) => () => TFiles.open(sb, f.path, f.name).catch(err => fail("Couldn't open the file", err));
  function attList(files) { return h("div", { class: "att-list" }, files.map(f => attItem(f.name, f.size, openFile(f)))); }
  function drawFormFiles() {
    const box = $("taskFiles"); if (!box) return;
    box.replaceChildren(
      ...formFiles.map((f, i) => attItem(f.name, f.size, openFile(f), () => { formRemoved.push(f.path); formFiles.splice(i, 1); drawFormFiles(); })),
      ...formNew.map((f, i) => attItem(f.name, f.size, null, () => { formNew.splice(i, 1); drawFormFiles(); }, true)));
  }
  function drawNoteFiles() {
    const box = $("noteFiles"); if (!box) return;
    box.hidden = !noteNew.length;
    box.replaceChildren(...noteNew.map((f, i) => attItem(f.name, f.size, null, () => { noteNew.splice(i, 1); drawNoteFiles(); }, true)));
  }
  function resetNoteFiles() { noteNew = []; drawNoteFiles(); }
  function pickFiles(list, input, after) {
    const files = [...input.files]; input.value = "";
    for (const f of files) {
      if (f.size > TFiles.MAX) { toast(f.name + " is larger than 20 MB."); continue; }
      if (list.length >= 10) { toast("Up to 10 files at a time."); break; }
      list.push(f);
    }
    after();
  }
  if ($("taskFileBtn")) {
    $("taskFileBtn").addEventListener("click", () => $("taskFileInput").click());
    $("taskFileInput").addEventListener("change", (e) => pickFiles(formNew, e.target, drawFormFiles));
    $("noteFileBtn").addEventListener("click", () => $("noteFileInput").click());
    $("noteFileInput").addEventListener("change", (e) => pickFiles(noteNew, e.target, drawNoteFiles));
  }

  // CC can only be chosen from registered accounts plus these addresses
  const EXTRA_CC = ["suwito@tamuratrade.com"];
  // For CC, some accounts use their work address instead of the login address
  const CC_EMAIL = { "andrilazarus@icloud.com": "andry@tamuratrade.com" };
  const ccMail = (e) => CC_EMAIL[String(e || "").toLowerCase()] || String(e || "").toLowerCase();
  let ccSelected = new Set();
  function ccOptions() {
    const seen = new Set(), out = [];
    for (const m of state.members) {
      const e = ccMail(m.email);
      if (e && !seen.has(e)) { seen.add(e); out.push({ email: e, name: personName(m.id) || e }); }
    }
    for (const e of EXTRA_CC) if (!seen.has(e)) { seen.add(e); out.push({ email: e, name: e.split("@")[0].replace(/^./, c => c.toUpperCase()) }); }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  function drawCcPick(selected) {
    const box = $("ccPick"); if (!box) return;
    const opts = ccOptions(), allowed = new Set(opts.map(o => o.email));
    ccSelected = new Set((selected || []).map(ccMail).filter(e => allowed.has(e)));
    box.replaceChildren(...opts.map(o => h("button", { type: "button", class: "cc-opt", "aria-pressed": String(ccSelected.has(o.email)), title: o.email,
      onclick: (e) => {
        const on = !ccSelected.has(o.email);
        if (on && ccSelected.size >= 10) return toast("Up to 10 CC per task.");
        on ? ccSelected.add(o.email) : ccSelected.delete(o.email);
        e.currentTarget.setAttribute("aria-pressed", String(on));
      } }, h("span", { class: "cc-name", text: o.name }), h("span", { class: "cc-mail", text: o.email }))));
  }
  function parseEmails(v) {
    const parts = String(v || "").split(/[\s,;]+/).map(x => x.trim().replace(/^<|>$/g, "")).filter(Boolean);
    const ok = [], bad = [];
    for (const x of parts) { if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)) bad.push(x); else if (!ok.some(y => y.toLowerCase() === x.toLowerCase())) ok.push(x.toLowerCase()); }
    return { ok, bad };
  }

  // ---------- Photos in the discussion (bucket "task-photos", up to 3 per message, compressed to ~100 KB) ----------
  const PHOTO_BUCKET = "task-photos", MAX_NOTE_PHOTOS = 3, PHOTO_TARGET = 100 * 1024;
  let notePhotos = [];
  function photoUrl(p) { return sb.storage.from(PHOTO_BUCKET).getPublicUrl(p).data.publicUrl; }
  function compressPhoto(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const sizes = [1280, 1024, 860, 720], qs = [0.72, 0.62, 0.52, 0.44]; let best = null;
        const encode = (si, qi) => {
          const k = Math.min(1, sizes[si] / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement("canvas");
          c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
          const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
          c.toBlob((b) => {
            if (!b) return best ? res(best) : rej(new Error("Could not read that photo."));
            if (!best || b.size < best.size) best = b;
            if (b.size <= PHOTO_TARGET) res(b);
            else if (qi + 1 < qs.length) encode(si, qi + 1);
            else if (si + 1 < sizes.length) encode(si + 1, 1);
            else res(best);
          }, "image/jpeg", qs[qi]);
        };
        encode(0, 0);
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("That file is not a photo this browser can read.")); };
      img.src = url;
    });
  }
  function drawNotePhotos() {
    const box = $("notePhotos"); if (!box) return;
    box.hidden = !notePhotos.length;
    box.replaceChildren(...notePhotos.map((p, i) => h("div", { class: "pthumb" }, h("img", { src: p.url, alt: "New photo " + (i + 1) }),
      h("button", { type: "button", "aria-label": "Remove photo", text: "\u00D7", onclick: () => { URL.revokeObjectURL(p.url); notePhotos.splice(i, 1); drawNotePhotos(); } }))));
    if ($("notePhotoBtn")) $("notePhotoBtn").disabled = notePhotos.length >= MAX_NOTE_PHOTOS;
  }
  function resetNotePhotos() { notePhotos.forEach(p => URL.revokeObjectURL(p.url)); notePhotos = []; drawNotePhotos(); }
  async function uploadNotePhotos(taskId) {
    const done = [];
    try {
      for (const p of notePhotos) {
        const path = state.me + "/" + taskId + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + "-" + p.blob.size + ".jpg";
        const r = await sb.storage.from(PHOTO_BUCKET).upload(path, p.blob, { contentType: "image/jpeg", upsert: false });
        if (r.error) throw r.error;
        done.push(path);
      }
    } catch (err) { removeNotePhotos(done); throw err; }
    return done;
  }
  function removeNotePhotos(paths) { if (Array.isArray(paths) && paths.length) sb.storage.from(PHOTO_BUCKET).remove(paths).then(() => {}, () => {}); }
  if ($("notePhotoBtn")) {
    $("notePhotoBtn").addEventListener("click", () => $("notePhotoInput").click());
    $("notePhotoInput").addEventListener("change", async (e) => {
      const files = [...e.target.files]; e.target.value = "";
      const room = MAX_NOTE_PHOTOS - notePhotos.length;
      if (files.length > room) toast("Up to " + MAX_NOTE_PHOTOS + " photos per message.");
      for (const f of files.slice(0, room)) {
        try { const blob = await compressPhoto(f); notePhotos.push({ blob, url: URL.createObjectURL(blob) }); drawNotePhotos(); }
        catch (err) { toast(err.message || String(err)); }
      }
    });
  }
  async function moveTask(id, status) {
    const t = state.tasks.find(x => x.id === id);
    if (!t || t.status === status) return;
    t.status = status; render();
    const r = await sb.from("tasks").update({ status }).eq("id", id);
    if (r.error) { fail("Couldn't move the task", r.error); return reload(); }
    const calDone = status === "done" && state.machReady && t.category === "Calibration" && Array.isArray(t.machine_ids) && t.machine_ids.length;
    toast(calDone ? "Done · calibration dates of " + t.machine_ids.length + " machine(s) updated in the Machine List" : "Moved to " + STATUSES.find(s => s.id === status).label);
    if (calDone) { await loadMachines(); const ct = current(); if (ct && ct.id === id) renderView(ct); }
  }
  $("delBtn").addEventListener("click", () => { $("confirmDel").hidden = false; });
  $("delNo").addEventListener("click", () => { $("confirmDel").hidden = true; });
  $("delYes").addEventListener("click", async () => {
    const r = await sb.from("tasks").delete().eq("id", state.editing).select("id");
    if (r.error) return fail("Couldn't delete the task", r.error);
    if (!r.data || !r.data.length) return toast("Only the person who created this task, or an admin, can delete it.");
    const gone = state.tasks.find(x => x.id === state.editing);
    if (gone && window.TFiles) TFiles.remove(sb, fileList(gone.files).concat(...(state.notes[gone.id] || []).map(n => fileList(n.files))).map(f => f.path));
    toast("Task deleted"); closeDrawer(); reload();
  });

  // ---------- UI events ----------
  const newKind = () => (PAGE === "schedule" ? "activity" : "task");
  $("newBtn").addEventListener("click", () => openDrawer(null, newKind()));
  $("fab").addEventListener("click", () => openDrawer(null, newKind()));
  $("dClose").addEventListener("click", () => closeDrawer());
  $("cancelBtn").addEventListener("click", () => {
    const t = state.editing && state.tasks.find(x => x.id === state.editing);
    if (t && VIEW_FIRST && !$("drawer").classList.contains("viewing")) { openDrawer(t); return; }   // back to the discussion, dropping unsaved edits
    closeDrawer();
  });
  $("scrim").addEventListener("click", () => closeDrawer());
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("drawer").classList.contains("open")) closeDrawer(); });
  $("q").addEventListener("input", (e) => { state.q = e.target.value; render(); });
  $("fWho").addEventListener("change", (e) => { state.who = e.target.value; render(); });
  $("fCat").addEventListener("change", (e) => { state.cat = e.target.value; render(); });
  $("fPri").addEventListener("change", (e) => { state.pri = e.target.value; render(); });
  if ($("fSt")) {
    for (const st of STATUSES) $("fSt").append(h("option", { value: st.id, text: st.label }));
    $("fSt").addEventListener("change", (e) => {
      state.st = e.target.value;
      if (STATUSES.some(x => x.id === state.st)) state.lane = state.st;   // phone: jump to that status tab
      render();
    });
  }
  document.querySelectorAll("[data-quick]").forEach(b => b.addEventListener("click", () => { state.quick = state.quick === b.dataset.quick ? "" : b.dataset.quick; render(); }));
  // Section tabs (Tasks / Calibration), remembered in this browser
  function setSec(v) {
    state.sec = v === "calibration" ? "calibration" : "tasks";
    if (state.sec === "calibration" && state.cat) { state.cat = ""; if ($("fCat")) $("fCat").value = ""; }
    try { localStorage.setItem("ttb-sec", state.sec); } catch (_) {}
  }
  document.querySelectorAll("[data-sec]").forEach(b => b.addEventListener("click", () => { setSec(b.dataset.sec); render(); }));
  try { setSec(localStorage.getItem("ttb-sec") || "tasks"); } catch (_) { setSec("tasks"); }
  // Date field: activities ("Date") and calibration tasks ("Work date"); other tasks have none
  function syncWorkDate() {
    const act = drawerKind === "activity", cal = !act;   // every task has a work date
    $("lDue").textContent = act ? "Date" : "Work date";
    $("fDue").closest("label").hidden = !(act || cal);
  }
  $("fCategory").addEventListener("change", syncWorkDate);

  // ---------- Machines of a calibration ticket (supabase/task-machines.sql) ----------
  let machSel = new Set();
  // Only AOI and SPI machines are calibrated (by "Kind" in the Machine List; review stations never)
  const calibratable = (m) => { const k = String(m.kind || "") || String(m.model || ""); return /\b(aoi|spi)\b/i.test(k) && !/review/i.test(k); };
  const machName = (m) => [m.brand, m.kind, m.model].filter(Boolean).join(" ") || "Machine";
  const fmtD = (d) => (d ? new Date(d + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "–");
  function syncMachines() {
    const show = state.machReady && drawerKind !== "activity" && PAGE !== "schedule" && $("fCategory").value === "Calibration";
    $("machWrap").hidden = !show;
    if (show) drawMachPick();
  }
  function drawMachPick() {
    const box = $("machPick"), cust = $("fCustomer").value.trim().toLowerCase(), f = $("machFilter").value.trim().toLowerCase();
    const all = state.machines.filter(calibratable);
    let list = cust ? all.filter(m => (m.customer || "").toLowerCase() === cust) : [];
    if (cust && !list.length) list = all.filter(m => (m.customer || "").toLowerCase().includes(cust) || cust.includes((m.customer || "").toLowerCase()));
    for (const id of machSel) if (!list.some(m => m.id === id)) { const m = all.find(x => x.id === id); if (m) list.unshift(m); }
    if (f) list = list.filter(m => machSel.has(m.id) || [m.line, m.serial, m.model, m.brand, m.kind].some(v => String(v || "").toLowerCase().includes(f)));
    list = list.slice().sort((a, b) => String(a.line || "~").localeCompare(String(b.line || "~"), undefined, { numeric: true }) || machName(a).localeCompare(machName(b)));
    $("machFilter").hidden = !cust;
    if (!cust) return box.replaceChildren(h("p", { class: "hint mach-empty", text: "Fill in the customer first; its machines from the Machine List appear here." }));
    if (!list.length) return box.replaceChildren(h("p", { class: "hint mach-empty", text: f ? "No machine matches the filter." : "No machines for this customer in the Machine List." }));
    box.replaceChildren(...list.map(m => {
      const n = m.next_cal ? dayDiff(m.next_cal) : null;
      return h("button", { type: "button", class: "mach-opt", "aria-pressed": String(machSel.has(m.id)),
        onclick: (e) => { const on = !machSel.has(m.id); on ? machSel.add(m.id) : machSel.delete(m.id); e.currentTarget.setAttribute("aria-pressed", String(on)); } },
        h("span", { class: "mo-box", "aria-hidden": "true" }),
        h("span", { class: "mo-t" },
          h("b", { text: (m.line ? m.line + " · " : "") + machName(m) }),
          h("span", { text: (m.serial ? "S/N " + m.serial + " · " : "") + (m.next_cal ? "Next calibration " + fmtD(m.next_cal) : "No calibration date") }),
          n != null && n < 0 ? h("em", { text: "Overdue " + (-n) + "d" }) : null));
    }));
  }
  function machView(t) {
    const ids = Array.isArray(t.machine_ids) ? t.machine_ids : [];
    if (!state.machReady || !ids.length) return null;
    const ms = ids.map(id => state.machines.find(m => m.id === id)).filter(Boolean);
    return h("div", { class: "v-prop wide" }, h("dt", { text: "Machines (" + ids.length + ")" }), h("dd", null,
      h("ul", { class: "mach-list" }, ...ms.map(m => h("li", null,
        h("a", { href: "../?q=" + encodeURIComponent(m.serial || m.customer), text: (m.line ? m.line + " · " : "") + machName(m) }),
        h("span", { text: (m.serial ? " S/N " + m.serial : "") + " · Last " + fmtD(m.last_cal) + " · Next " + fmtD(m.next_cal) }))),
        ms.length < ids.length ? h("li", { class: "muted", text: (ids.length - ms.length) + " machine(s) no longer in the Machine List" }) : null),
      t.status !== "done" ? h("p", { class: "hint", text: "When this ticket is Done, these machines get last calibration = work date." }) : null));
  }
  async function loadMachines() {
    const r = await sb.from("machines").select("id,customer,brand,kind,model,line,serial,last_cal,next_cal,status").order("customer").range(0, 4999);
    if (!r.error) state.machines = r.data || [];
  }
  $("fCategory").addEventListener("change", syncMachines);
  $("fCustomer").addEventListener("input", () => { if (!$("machWrap").hidden || $("fCategory").value === "Calibration") syncMachines(); });
  $("machFilter").addEventListener("input", drawMachPick);
  function renderCardList(list) {
    list = sortList(list);
    if (!list.length) return h("div", { class: "empty-lane", text: state.sec === "calibration" ? "No calibration tasks match." : "No tasks match these filters." });
    const st = Object.fromEntries(STATUSES.map(s => [s.id, s]));
    return h("div", { class: "card-list" }, list.map(t => {
      const c = card(t), s = st[t.status] || st.todo;
      c.removeAttribute("draggable");
      c.querySelector(".row").append(h("span", { class: "status-pill", style: "color:" + s.color + ";border:1px solid currentColor;margin-left:auto", text: s.short || s.label }));
      return c;
    }));
  }
  function setView(v) { state.view = v; document.querySelectorAll("[data-view]").forEach(x => x.setAttribute("aria-pressed", String(x.dataset.view === v))); }
  document.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click", () => { setView(b.dataset.view); try { localStorage.setItem("ttb-view", state.view); } catch (_) {} render(); }));
  try { const v = localStorage.getItem("ttb-view"); if (v === "list" || v === "board") setView(v); } catch (_) {}

  // ---------- Data ----------
  async function reload() {
    const [t, n] = await Promise.all([
      sb.from("tasks").select("*").order("num"),
      sb.from("task_notes").select("*").order("created_at")
    ]);
    if (t.error || n.error) {
      const err = t.error || n.error;
      notice(/relation|does not exist|schema cache/i.test(err.message) ? "The task tables are not set up yet. Run supabase/tasks.sql once in the Supabase SQL Editor." : "Could not load tasks: " + err.message);
      return;
    }
    notice("");
    state.tasks = t.data || [];
    state.notes = {};
    for (const x of n.data || []) (state.notes[x.task_id] = state.notes[x.task_id] || []).push(x);
    render();
  }
  let reloadTimer;
  const reloadSoon = () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(reload, 400); };

  // ---------- Login ----------
  function gate(mode, msg) {
    $("gate").hidden = false; $("gate-login").hidden = mode !== "login"; $("gate-pending").hidden = mode !== "pending";
    $("gate-msg").hidden = !msg; $("gate-msg").textContent = msg || "";
  }
  let user = null;
  async function enter(u) {
    user = u;
    const p = await sb.from("profiles").select("role,email").eq("id", u.id).maybeSingle();
    if (p.error) return gate("login", "Could not check your account: " + p.error.message);
    let role = p.data && p.data.role;
    if (window.APP_VIEW_ROLE) role = window.APP_VIEW_ROLE(role);   // admin "View as"
    if (window.APP_FOR_SALES && window.APP_FOR_SALES(role)) return;   // sales: no calibration report, transport, schedule, attendance
    if (role !== "admin" && role !== "viewer" && role !== "sales") return gate("pending");
    // The task board is open to every approved account; the schedule is for admins (and the owner account).
    const owner = role === "admin" || (!!window.APP_IS_OWNER && await window.APP_IS_OWNER(u.email));
    if (PAGE === "schedule" && !owner) return gate("login", "This page is private. Go back to the Machine List.");
    if (!owner) document.querySelectorAll(".nav-link, .kind-seg").forEach(el => { el.hidden = true; });
    state.me = u.id; state.role = role;
    const m = await sb.rpc("team_members");
    state.members = m.error ? [{ id: u.id, email: u.email }] : (m.data || []);
    // Display names set by the admin under Users (available once supabase/permissions.sql has been run)
    const pp = await sb.rpc("people");
    state.names = {}; if (!pp.error) for (const x of pp.data || []) if (x.name) state.names[x.id] = x.name.includes(".") || /\d/.test(x.name) ? displayName(x.name) : x.name;
    fillMemberSelects();
    $("me").replaceChildren(h("span", { class: "ini", style: "width:26px;height:26px;border-radius:50%;display:grid;place-items:center;background:var(--accent-soft);color:var(--accent);font-size:11px;font-weight:700", text: initials(displayName(u.email)) }), h("span", { text: u.email }));
    $("gate").hidden = true;
    // New columns from supabase/task-email.sql: only show CC / photos once the database has them
    const [pc, pp2, pf, pnf] = await Promise.all([sb.from("tasks").select("cc_emails").limit(1), sb.from("task_notes").select("photos").limit(1),
      sb.from("tasks").select("files").limit(1), sb.from("task_notes").select("files").limit(1)]);
    state.ccReady = !pc.error; state.photosReady = !pp2.error;
    if (PAGE !== "schedule") { const pm = await sb.from("tasks").select("machine_ids").limit(1); state.machReady = !pm.error; if (state.machReady) await loadMachines(); }
    state.filesReady = !pf.error && !pnf.error && !!window.TFiles;
    if ($("noteFileBtn")) $("noteFileBtn").hidden = !state.filesReady;
    if ($("notePhotoBtn")) $("notePhotoBtn").hidden = !state.photosReady;
    await reload();
    const want = new URLSearchParams(location.search).get("task");
    if (want) { const t = state.tasks.find(x => x.id === want || codeOf(x) === want.toUpperCase()); history.replaceState(null, "", location.pathname); if (t) openDrawer(t); }
    if (m.error) notice("The task tables are not set up yet. Run supabase/tasks.sql once in the Supabase SQL Editor.");
    if (!channel) {
      channel = sb.channel("tasks-board")
        .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, reloadSoon)
        .on("postgres_changes", { event: "*", schema: "public", table: "task_notes" }, reloadSoon)
        .subscribe();
    }
  }
  async function logout() { try { await sb.auth.signOut(); } catch (_) {} location.reload(); }
  function start() {
    if (!window.supabase || !window.supabase.createClient || !window.APP_CONFIG) return gate("login", "The login service did not load. Check your internet connection and reload the page.");
    sb = window.supabase.createClient(APP_CONFIG.SUPABASE_URL, APP_CONFIG.SUPABASE_ANON_KEY);
    gate("login");
    sb.auth.getSession().then(r => { const s = r.data && r.data.session; if (s && s.user && !user) enter(s.user); });
    $("gate-login").addEventListener("submit", async (e) => {
      e.preventDefault(); $("g-btn").disabled = true;
      const r = await sb.auth.signInWithPassword({ email: $("g-email").value.trim(), password: $("g-pass").value });
      $("g-btn").disabled = false;
      if (r.error) gate("login", r.error.message === "Invalid login credentials" ? "Wrong email or password." : r.error.message); else enter(r.data.user);
    });
    $("g-again").onclick = () => user && enter(user);
    $("g-out").onclick = logout;
    $("logoutBtn").onclick = logout;
    document.addEventListener("visibilitychange", () => { if (!document.hidden && state.me) { reload(); } });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
