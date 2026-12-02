/* Shared file attachments (bucket "service-files", private; see supabase/files.sql).
   Used by Team Task, the Calibration report builder and Machine List.
   window.TFiles = { BUCKET, MAX, upload, remove, open, size, icon, safeName } */
(function () {
  var BUCKET = "service-files";
  var MAX = 20 * 1024 * 1024;   // 20 MB, same as the bucket limit

  function safeName(name) {
    var n = String(name || "file").normalize ? String(name || "file").normalize("NFKD") : String(name || "file");
    n = n.replace(/[^\w.\- ]+/g, "").replace(/\s+/g, "_").replace(/_+/g, "_");
    return (n || "file").slice(-80);
  }
  function size(b) {
    b = Number(b) || 0;
    return b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : b >= 1024 ? Math.round(b / 1024) + " KB" : b + " B";
  }
  function icon(name) {
    var ext = String(name || "").split(".").pop().toLowerCase();
    if (ext === "pdf") return "PDF";
    if (/^(docx?|odt|rtf)$/.test(ext)) return "DOC";
    if (/^(xlsx?|xlsm|csv|ods)$/.test(ext)) return "XLS";
    if (/^(pptx?|odp)$/.test(ext)) return "PPT";
    if (/^(jpe?g|png|gif|webp|heic|bmp)$/.test(ext)) return "IMG";
    if (/^(zip|rar|7z)$/.test(ext)) return "ZIP";
    return "FILE";
  }
  // Upload one File; resolves to { path, name, size, type }
  function upload(sb, userId, file, prefix) {
    if (!file) return Promise.reject(new Error("No file"));
    if (file.size > MAX) return Promise.reject(new Error(file.name + " is larger than 20 MB."));
    var path = userId + "/" + (prefix ? prefix + "-" : "") + Date.now() + "-" + Math.random().toString(36).slice(2, 7) + "-" + safeName(file.name);
    return sb.storage.from(BUCKET).upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false }).then(function (r) {
      if (r.error) throw r.error;
      return { path: path, name: String(file.name || "file").slice(0, 160), size: file.size, type: file.type || "" };
    });
  }
  function uploadAll(sb, userId, files, prefix) {
    var done = [];
    return files.reduce(function (p, f) {
      return p.then(function () { return upload(sb, userId, f, prefix).then(function (x) { done.push(x); }); });
    }, Promise.resolve()).then(function () { return done; }, function (err) { remove(sb, done.map(function (x) { return x.path; })); throw err; });
  }
  function remove(sb, paths) {
    paths = (paths || []).filter(Boolean);
    if (!paths.length) return Promise.resolve();
    return sb.storage.from(BUCKET).remove(paths).then(function () {}, function () {});
  }
  // Open a private file in a new tab through a short-lived signed link.
  // The tab is opened first (synchronously) so pop-up blockers allow it.
  function open(sb, path, name, download) {
    var w = window.open("", "_blank");
    if (w) { try { w.document.title = name || "Opening…"; w.document.body.innerHTML = '<p style="font:14px system-ui,sans-serif;color:#555;padding:24px">Opening ' + String(name || "file").replace(/[<>&]/g, "") + "…</p>"; } catch (e) {} }
    return sb.storage.from(BUCKET).createSignedUrl(path, 600, download ? { download: name || true } : undefined).then(function (r) {
      if (r.error || !r.data) throw r.error || new Error("Could not open the file");
      if (w) w.location.href = r.data.signedUrl; else location.href = r.data.signedUrl;
    }).catch(function (err) { if (w) w.close(); throw err; });
  }
  // ---------- Service report archive per machine (table machine_files) ----------
  // archive(box, sb, { machineId, label, userId, isAdmin, toast })
  // Lists the machine's files (newest first) with open / delete, and an upload row.
  var KINDS = ["Service report", "Calibration certificate", "Other"];
  function escH(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function today() { var d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function niceDate(s) { if (!s) return ""; var p = String(s).slice(0, 10).split("-"); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); }
  function archive(box, sb, o) {
    var toast = o.toast || function (t) { alert(t); };
    var rows = [], busy = false;
    box.classList.add("mf");
    box.innerHTML = '<div class="mf-list" aria-live="polite"><p class="mf-empty">Loading files…</p></div>' +
      '<div class="mf-up">' +
        '<select class="mf-kind" aria-label="Type of document">' + KINDS.map(function (k) { return "<option>" + k + "</option>"; }).join("") + "</select>" +
        '<input class="mf-date" type="date" aria-label="Date of the visit or report" value="' + today() + '">' +
        '<button class="btn mf-pick" type="button">&#128206; Upload file</button>' +
        '<input class="mf-file" type="file" multiple hidden>' +
      "</div>" +
      '<p class="mf-help">PDF, Word, Excel or photos, up to 20 MB each. Only signed-in team members can open them.</p>';
    var list = box.querySelector(".mf-list");
    function draw() {
      if (!rows.length) { list.innerHTML = '<p class="mf-empty">No service reports for this machine yet.</p>'; return; }
      list.innerHTML = rows.map(function (r, i) {
        var mine = r.created_by === o.userId;
        return '<div class="mf-row">' +
          '<span class="mf-ic">' + icon(r.name) + "</span>" +
          '<div class="mf-main"><button type="button" class="mf-name" data-open="' + i + '" title="Open ' + escH(r.name) + '">' + escH(r.name) + "</button>" +
          '<div class="mf-meta"><b>' + escH(r.kind) + "</b>" + (r.doc_date ? " · " + niceDate(r.doc_date) : "") + " · " + size(r.size) + (o.people && o.people[r.created_by] ? " · " + escH(o.people[r.created_by]) : "") + "</div></div>" +
          (o.isAdmin || mine ? '<button type="button" class="mf-del" data-del="' + i + '" aria-label="Delete ' + escH(r.name) + '">Delete</button>' : "") +
          "</div>";
      }).join("");
    }
    function load() {
      return sb.from("machine_files").select("*").eq("machine_id", o.machineId).order("doc_date", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).then(function (r) {
        if (r.error) { list.innerHTML = '<p class="mf-empty">' + (/machine_files/.test(r.error.message || "") ? "Run supabase/files.sql in Supabase to switch the archive on." : "Could not load files: " + escH(r.error.message)) + "</p>"; box.querySelector(".mf-up").hidden = true; return; }
        rows = r.data || []; draw();
      });
    }
    box.querySelector(".mf-pick").addEventListener("click", function () { if (!busy) box.querySelector(".mf-file").click(); });
    box.querySelector(".mf-file").addEventListener("change", function (e) {
      var files = Array.prototype.slice.call(e.target.files); e.target.value = "";
      if (!files.length) return;
      var big = files.filter(function (f) { return f.size > MAX; });
      if (big.length) { toast(big[0].name + " is larger than 20 MB."); files = files.filter(function (f) { return f.size <= MAX; }); if (!files.length) return; }
      var kind = box.querySelector(".mf-kind").value, date = box.querySelector(".mf-date").value || null, btn = box.querySelector(".mf-pick");
      busy = true; btn.disabled = true; btn.textContent = "Uploading…";
      uploadAll(sb, o.userId, files, "machine").then(function (up) {
        return sb.from("machine_files").insert(up.map(function (f) {
          return { machine_id: o.machineId, path: f.path, name: f.name, size: f.size, mime: f.type, kind: kind, doc_date: date, created_by: o.userId };
        })).then(function (r) {
          if (r.error) { remove(sb, up.map(function (f) { return f.path; })); throw r.error; }
          toast(up.length > 1 ? up.length + " files saved to " + (o.label || "this machine") : "Saved to " + (o.label || "this machine"));
          return load();
        });
      }).catch(function (err) { toast("Could not upload: " + (err && err.message || err)); })
        .then(function () { busy = false; btn.disabled = false; btn.innerHTML = "&#128206; Upload file"; });
    });
    list.addEventListener("click", function (e) {
      var b = e.target.closest("[data-open],[data-del],[data-yes],[data-no]"); if (!b) return;
      if (b.dataset.open) { var f = rows[+b.dataset.open]; open(sb, f.path, f.name).catch(function (err) { toast("Could not open the file: " + (err && err.message || err)); }); return; }
      if (b.dataset.del) { b.outerHTML = '<span class="mf-confirm">Delete? <button type="button" class="mf-del" data-yes="' + b.dataset.del + '">Yes</button><button type="button" class="mf-no" data-no="1">No</button></span>'; return; }
      if (b.dataset.no) { draw(); return; }
      if (b.dataset.yes) {
        var r = rows[+b.dataset.yes];
        sb.from("machine_files").delete().eq("id", r.id).select("id").then(function (res) {
          if (res.error || !res.data || !res.data.length) { toast(res.error ? "Could not delete: " + res.error.message : "Only the person who uploaded it, or an admin, can delete this file."); draw(); return; }
          remove(sb, [r.path]); toast("File deleted"); load();
        });
      }
    });
    load();
    return { reload: load };
  }

  window.TFiles = { BUCKET: BUCKET, MAX: MAX, upload: upload, uploadAll: uploadAll, remove: remove, open: open, size: size, icon: icon, safeName: safeName, archive: archive };
})();
