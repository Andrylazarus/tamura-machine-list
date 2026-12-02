/* Attendance: import check-ins from an exported WhatsApp group chat (admin only).
   Each person's first message of the day before the cut-off time = check-in time + customer. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var H = null, parsed = [], found = [], senders = [];
  var MAP_KEY = "tml.waMap";

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function toast(t) { var el = $("toast"); if (!el) return alert(t); el.textContent = t; el.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(function () { el.hidden = true; }, 4000); }
  function norm(s) { return String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim(); }
  function pad(n) { return String(n).padStart(2, "0"); }
  function fmtDate(d) { var p = d.split("-").map(Number); return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }); }
  function loadMap() { try { return JSON.parse(localStorage.getItem(MAP_KEY) || "{}") || {}; } catch (e) { return {}; } }
  function saveMap(m) { try { localStorage.setItem(MAP_KEY, JSON.stringify(m)); } catch (e) {} }

  // ---------- reading the export ----------
  // Android: "02/12/26 07.27 - Name: text"  /  "12/2/26, 7:27 AM - Name: text"
  // iPhone:  "[02/12/26 07.27.15] Name: text"
  var LINE = /^‎?\[?(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{1,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([AaPp]\.?\s?[Mm]\.?)?\]?\s*(?:-\s*)?([^:]{1,80}?):\s([\s\S]*)$/;
  var SYSTEM = /(end-to-end|encrypted|terenkripsi|created group|membuat grup|added|menambahkan|joined|bergabung|left$|keluar$|changed|mengubah|deleted this message|pesan ini dihapus|<media omitted>|<media tidak disertakan>|null$)/i;
  function parseChat(text) {
    var lines = text.replace(/\r/g, "").split("\n"), out = [], cur = null, raw = [];
    lines.forEach(function (ln) {
      var m = ln.match(LINE);
      if (m) { cur = { a: +m[1], b: +m[2], c: +m[3], h: +m[4], mi: +m[5], ap: (m[7] || "").replace(/[.\s]/g, "").toLowerCase(), name: m[8].replace(/^‎|‎$/g, "").trim(), text: m[9].trim() }; raw.push(cur); }
      else if (cur && ln.trim()) cur.text += "\n" + ln.trim();
    });
    // Day/month order: Indonesian exports are day/month; switch when a value only fits the other way
    var mdy = raw.some(function (r) { return r.b > 12 && r.a <= 12; }) && !raw.some(function (r) { return r.a > 12 && r.a < 32; });
    raw.forEach(function (r) {
      var y, mo, d;
      if (r.a > 31) { y = r.a; mo = r.b; d = r.c; } else { y = r.c < 100 ? 2000 + r.c : r.c; if (mdy) { mo = r.a; d = r.b; } else { d = r.a; mo = r.b; } }
      var h = r.h; if (r.ap === "pm" && h < 12) h += 12; if (r.ap === "am" && h === 12) h = 0;
      if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return;
      if (SYSTEM.test(r.text) || !r.text) return;
      out.push({ date: y + "-" + pad(mo) + "-" + pad(d), time: pad(h) + ":" + pad(r.mi), name: r.name, text: r.text });
    });
    return out;
  }

  // ---------- message → customer ----------
  var FILLER = /\b(good|selamat|morning|pagi|siang|sore|malam|all|semua|guys|bro|pak|bang|mas|today|hari|ini|hr|otw|on the way|menuju|ke|di|at|to|absen|hadir|standby|stand by|lokasi|location|site|customer|cust|visit|kunjungan|go|going|lanjut|dan|and|team|tim|rekan|rekan2|teman|teman2|hi|halo|hallo|assalamualaikum|wr|wb|shalom)\b/gi;
  var customers = [];
  function cleanCustomer(text) {
    var t = String(text).split("\n")[0].replace(/[\u{1F300}-\u{1FAFF}☀-➿]/gu, " ").replace(/[!?,.;:()"'*_~]+/g, " ");
    t = t.replace(FILLER, " ").replace(/\s+/g, " ").trim();
    return t;
  }
  function matchCustomer(word) {
    var w = norm(word); if (!w) return "";
    if (w === "office" || w === "kantor") return "Office";
    var best = "", score = 0;
    customers.forEach(function (c) {
      var n = norm(c).replace(/^(pt|cv)\s+/, ""), s = 0;
      if (n === w) s = 100;
      else if ((" " + n + " ").indexOf(" " + w + " ") >= 0) s = 80;
      else if (n.indexOf(w) === 0 && w.length >= 3) s = 70;
      else if (w.length >= 4 && n.indexOf(w) >= 0) s = 50;
      else if (w.length >= 4 && n.length >= 4 && w.indexOf(n.split(" ")[0]) === 0) s = 40;
      if (s > score) { score = s; best = c; }
    });
    if (best) return best;
    return word.split(" ").map(function (x) { return x.length <= 3 ? x.toUpperCase() : x.charAt(0).toUpperCase() + x.slice(1).toLowerCase(); }).join(" ");
  }

  // ---------- WhatsApp name → engineer ----------
  function guessUser(waName) {
    var team = H.team(), w = norm(waName).replace(/\b(tamura|tti|pt)\b/g, " ").trim().split(/\s+/).filter(function (x) { return x.length >= 3; });
    var best = "", score = 0;
    Object.keys(team).forEach(function (id) {
      var n = norm(team[id]).split(/\s+/), s = 0;
      w.forEach(function (x) { n.forEach(function (y) { if (x === y) s += 3; else if (y.length >= 4 && (x.indexOf(y) === 0 || y.indexOf(x) === 0)) s += 1; }); });
      if (s > score) { score = s; best = id; }
    });
    return score >= 3 ? best : "";
  }

  // ---------- UI ----------
  function reset() {
    parsed = []; found = []; senders = [];
    $("waStep1").hidden = false; $("waStep2").hidden = true; $("btnWaGo").disabled = true; $("waInfo").textContent = ""; $("waFile").value = "";
  }
  function readFile(file) {
    if (!file) return;
    var isZip = /\.zip$/i.test(file.name) || file.type === "application/zip";
    var p = isZip ? unzip(file) : file.text();
    p.then(function (text) {
      parsed = parseChat(text || "");
      if (!parsed.length) { toast("No messages found in that file. Export the chat from WhatsApp on the phone (Without media) and choose the .txt."); return; }
      customers = Array.prototype.map.call(document.querySelectorAll("#custList option"), function (o) { return o.value; });
      var dates = parsed.map(function (m) { return m.date; }).sort();
      $("waTo").value = dates[dates.length - 1];
      // default: the last 31 days of the chat
      var last = dates[dates.length - 1].split("-").map(Number), f = new Date(last[0], last[1] - 1, last[2] - 30);
      var from = f.getFullYear() + "-" + pad(f.getMonth() + 1) + "-" + pad(f.getDate());
      $("waFrom").value = from < dates[0] ? dates[0] : from;
      var saved = loadMap(), seen = {};
      senders = [];
      parsed.forEach(function (m) { if (!seen[m.name]) { seen[m.name] = 1; senders.push(m.name); } });
      senders.sort(function (a, b) { return a.localeCompare(b); });
      var team = H.team(), ids = Object.keys(team).sort(function (a, b) { return team[a].localeCompare(team[b]); });
      $("waMap").innerHTML = senders.map(function (s, i) {
        var pick = saved[s] != null ? saved[s] : guessUser(s);
        return '<label class="wa-mrow"><span class="wa-wn" title="' + esc(s) + '">' + esc(s) + '</span><span class="wa-arrow" aria-hidden="true">→</span>' +
          '<select data-s="' + i + '"><option value="">Skip (not an engineer)</option>' + ids.map(function (id) { return '<option value="' + esc(id) + '"' + (id === pick ? " selected" : "") + '>' + esc(team[id]) + '</option>'; }).join("") + '</select></label>';
      }).join("");
      $("waStep1").hidden = true; $("waStep2").hidden = false;
      build();
    }).catch(function (e) { toast("Could not read the file: " + (e && e.message || e)); });
  }
  function unzip(file) {
    function go() {
      return window.JSZip.loadAsync(file).then(function (z) {
        var f = Object.keys(z.files).filter(function (n) { return /\.txt$/i.test(n); })[0];
        if (!f) throw new Error("no .txt chat inside the .zip");
        return z.files[f].async("string");
      });
    }
    if (window.JSZip) return go();
    return new Promise(function (res, rej) {
      var s = document.createElement("script"); s.src = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";
      s.onload = function () { res(go()); }; s.onerror = function () { rej(new Error("the zip reader did not load; unzip the file and choose the .txt")); };
      document.head.appendChild(s);
    });
  }
  function mapping() {
    var m = {};
    document.querySelectorAll("#waMap select").forEach(function (sel) { m[senders[+sel.dataset.s]] = sel.value; });
    return m;
  }
  function build() {
    var m = mapping(), from = $("waFrom").value, to = $("waTo").value, cut = $("waCut").value || "12:00", team = H.team();
    var first = {};
    parsed.forEach(function (x) {
      var uid = m[x.name]; if (!uid) return;
      if ((from && x.date < from) || (to && x.date > to) || x.time >= cut) return;
      var k = uid + "|" + x.date;
      if (!first[k]) {
        var c = cleanCustomer(x.text);
        if (!c || c.split(" ").length > 6) return;   // long chatter is not a check-in; the next short message may be
        first[k] = { user: uid, date: x.date, time: x.time, customer: matchCustomer(c), text: x.text, who: x.name };
      }
    });
    found = Object.keys(first).map(function (k) { return first[k]; }).sort(function (a, b) { return a.date === b.date ? (team[a.user] || "").localeCompare(team[b.user] || "") : (a.date < b.date ? 1 : -1); });
    $("waRows").innerHTML = found.length ? found.map(function (r, i) {
      return '<tr><td><input type="checkbox" data-i="' + i + '" checked aria-label="Import this row"></td><td class="nw">' + esc(fmtDate(r.date)) + '</td><td>' + esc(team[r.user] || "") + '</td><td class="mono">' + esc(r.time) + '</td>' +
        '<td><input class="wa-cust" data-i="' + i + '" value="' + esc(r.customer) + '" list="custList" maxlength="160"></td><td class="wa-msg" title="' + esc(r.who + ": " + r.text) + '">' + esc(r.text.split("\n")[0]) + '</td></tr>';
    }).join("") : '<tr><td colspan="6" class="wa-empty">No check-ins in this period. Check the dates, the cut-off time and the names above.</td></tr>';
    $("waAll").checked = true;
    count();
  }
  function count() {
    var n = document.querySelectorAll('#waRows input[type=checkbox]:checked').length;
    $("waCount").textContent = found.length ? n + " of " + found.length + " selected" : "";
    $("btnWaGo").disabled = !n;
    $("btnWaGo").textContent = n ? "Import " + n + (n === 1 ? " check-in" : " check-ins") : "Import";
  }

  function init() {
    H = window.ATT_HOOK;
    // Hidden for now (Dec 2026). Set to true to show the "Import WhatsApp" button to admins again.
    var ENABLED = false;
    if (!ENABLED || !H || !H.isAdmin()) return;
    $("btnWa").hidden = false;
    $("btnWa").addEventListener("click", function () { reset(); $("dlgWa").showModal(); });
    $("dlgWa").addEventListener("click", function (e) { if (e.target.closest("[data-close]") || e.target === this) this.close(); });
    $("waFile").addEventListener("change", function () { readFile(this.files[0]); });
    var drop = $("waDrop");
    ["dragenter", "dragover"].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add("on"); }); });
    ["dragleave", "drop"].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove("on"); }); });
    drop.addEventListener("drop", function (e) { readFile(e.dataTransfer.files[0]); });
    ["waFrom", "waTo", "waCut"].forEach(function (id) { $(id).addEventListener("change", build); });
    $("waMap").addEventListener("change", function () { saveMap(Object.assign(loadMap(), mapping())); build(); });
    $("waRows").addEventListener("change", function (e) {
      if (e.target.classList.contains("wa-cust")) found[+e.target.dataset.i].customer = e.target.value.trim();
      count();
    });
    $("waAll").addEventListener("change", function () { var on = this.checked; document.querySelectorAll('#waRows input[type=checkbox]').forEach(function (c) { c.checked = on; }); count(); });
    $("waForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var pick = [];
      document.querySelectorAll('#waRows input[type=checkbox]:checked').forEach(function (c) { pick.push(found[+c.dataset.i]); });
      if (!pick.length) return;
      var btn = $("btnWaGo"); btn.disabled = true; btn.textContent = "Importing…";
      var dates = pick.map(function (r) { return r.date; }).sort();
      H.sb.from("attendance").select("user_id,work_date").gte("work_date", dates[0]).lte("work_date", dates[dates.length - 1]).range(0, 9999).then(function (ex) {
        if (ex.error) throw ex.error;
        var have = {}; (ex.data || []).forEach(function (r) { have[r.user_id + "|" + r.work_date] = 1; });
        var keep = $("waSkip").checked;
        var rows = pick.filter(function (r) { return !(keep && have[r.user + "|" + r.date]); }).map(function (r) {
          return { user_id: r.user, work_date: r.date, status: "present", check_in: new Date(r.date + "T" + r.time + ":00+07:00").toISOString(), customer: r.customer || "", note: "From WhatsApp group" };
        });
        var skipped = pick.length - rows.length;
        if (!rows.length) return { n: 0, skipped: skipped };
        return H.sb.from("attendance").upsert(rows, { onConflict: "user_id,work_date" }).then(function (res) {
          if (res.error) throw res.error;
          return { n: rows.length, skipped: skipped };
        });
      }).then(function (r) {
        $("dlgWa").close(); H.reload();
        toast(r.n + (r.n === 1 ? " check-in" : " check-ins") + " imported" + (r.skipped ? " · " + r.skipped + " kept (already had attendance)" : ""));
      }).catch(function (err) {
        toast("Import failed: " + ((err && err.message) || err));
      }).finally(function () { btn.disabled = false; count(); });
    });
  }
  if (window.ATT_HOOK) init(); else document.addEventListener("att-ready", init, { once: true });
})();
