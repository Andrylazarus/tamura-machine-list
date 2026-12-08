// Ticket-style task emails. Supabase queues every change worth telling people about
// (supabase/task-email.sql) and starts this job; it sends one email per task with everything
// that happened since the last email. Recipients: assignee, creator, everyone who wrote in the
// discussion, the person who made the change, plus the task's CC list. All emails of one task share a
// thread in the mailbox. Photos from new discussion messages are embedded in the email.
import { readFileSync } from "node:fs";
import nodemailer from "nodemailer";

const env = process.env;
const DRY = env.DRY_RUN === "true";
const WAIT = Number(env.BATCH_WAIT_SECONDS ?? 20);
const config = readFileSync(new URL("../js/config.js", import.meta.url), "utf8");
const SUPABASE_URL = env.SUPABASE_URL || (config.match(/SUPABASE_URL:\s*"([^"]+)"/) || [])[1];
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const BOARD_URL = env.BOARD_URL || "https://andrylazarus.github.io/tamura-machine-list/tasks/";
const BUCKET = "task-photos";
const DOMAIN = "tamura-task-board";

function need(name, value) { if (!value) { console.error(`Missing ${name}. Add it under Settings → Secrets and variables → Actions.`); process.exit(1); } }
need("SUPABASE_SERVICE_ROLE_KEY", KEY);
need("SUPABASE_URL", SUPABASE_URL);
if (!DRY) { need("SMTP_USER", env.SMTP_USER); need("SMTP_PASS", env.SMTP_PASS); }

const auth = KEY.startsWith("sb_") ? { apikey: KEY } : { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function api(path, opts = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...opts, headers: { ...auth, "Content-Type": "application/json", ...(opts.headers || {}) } });
  if (!r.ok) throw new Error(`${opts.method || "GET"} ${path}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}
const inList = (ids) => `(${ids.map((x) => `"${x}"`).join(",")})`;

// Let changes made a few seconds apart (new task + first message) go out as one email
if (WAIT > 0 && !DRY && !(env.RESEND || "").trim()) await new Promise((r) => setTimeout(r, WAIT * 1000));

// RESEND=TSK-018: send the last email of that task again (with the current layout); nothing is marked
const RESEND = (env.RESEND || "").trim().toUpperCase();
let queue;
if (RESEND) {
  const num = Number(RESEND.replace(/^TSK-?/, ""));
  const [rt] = await api(`tasks?select=id&num=eq.${num}`);
  if (!rt) { console.error(`No task ${RESEND}.`); process.exit(1); }
  const rows = await api(`task_email_queue?select=*&task_id=eq.${rt.id}&sent_at=not.is.null&order=id.desc&limit=50`);
  if (!rows.length) { console.error(`${RESEND} has no email to send again.`); process.exit(1); }
  queue = rows.filter((r) => r.sent_at === rows[0].sent_at).reverse();
} else {
  queue = await api("task_email_queue?select=*&sent_at=is.null&tries=lt.3&order=id");
}
if (!queue.length) { console.log("Nothing waiting."); process.exit(0); }
const taskIds = [...new Set(queue.map((q) => q.task_id))];
const [tasks, notes, profiles] = await Promise.all([
  api(`tasks?select=*&id=in.${inList(taskIds)}`),
  api(`task_notes?select=*&task_id=in.${inList(taskIds)}&order=created_at`),
  api("profiles?select=*")
]);

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const prettify = (email) => (email || "").split("@")[0].replace(/[._-]+/g, " ").replace(/\d+/g, " ").trim().split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || email;
const byId = Object.fromEntries(profiles.map((p) => [p.id, p]));
const emailOf = (id) => (byId[id] && byId[id].email) || "";
const nameOf = (id) => { const p = byId[id]; if (!p) return "Someone"; const n = (p.name || "").trim(); return n && !n.includes("@") ? n : prettify(p.email); };
// CC only to registered accounts plus these addresses (same list as the board)
// Some accounts get CC at their work address instead of the login address (same map as the board)
const CC_EMAIL = { "andrilazarus@icloud.com": "andry@tamuratrade.com" };
const ccMail = (e) => CC_EMAIL[String(e || "").toLowerCase()] || String(e || "").toLowerCase();
const CC_ALLOWED = new Set([...profiles.map((p) => ccMail(p.email)).filter(Boolean), "suwito@tamuratrade.com"]);
const code = (t) => "TSK-" + String(t.num).padStart(3, "0");
const STATUS = { todo: "To do", progress: "In progress", waiting: "Waiting / follow-up", done: "Done" };
const PRI = { high: "High", medium: "Medium", low: "Low" };
const fmtDate = (d) => (d ? new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "No due date");
const fmtTime = (iso) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" }) + " WIB";
const who = (v) => (!v ? "Unassigned" : /^[0-9a-f-]{36}$/i.test(v) ? nameOf(v) : v);
const assigneeOf = (t) => (t.assignee ? nameOf(t.assignee) : t.assignee_label || "Unassigned");
const isEmail = (s) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(s);
// ---------- Attached files (private bucket "service-files", supabase/files.sql) ----------
const FILES_BUCKET = "service-files";
const MAX_ATTACH = 18 * 1024 * 1024;   // keep each email under Gmail's 25 MB limit; bigger files go as links
const objPath = (p) => p.split("/").map(encodeURIComponent).join("/");
const fileList = (v) => (Array.isArray(v) ? v.filter((f) => f && typeof f.path === "string") : []);
const fmtSize = (b) => { b = Number(b) || 0; return b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB"; };
async function signedLink(path) {   // valid 7 days
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${FILES_BUCKET}/${objPath(path)}`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn: 604800 }) });
    if (!r.ok) return "";
    const j = await r.json(); const u = j.signedURL || j.signedUrl || "";
    return u ? (u.startsWith("http") ? u : `${SUPABASE_URL}/storage/v1${u.startsWith("/") ? "" : "/"}${u}`) : "";
  } catch (_) { return ""; }
}
// Attach the files to the email when they fit, and always list them with a 7-day download link
async function filesBlock(files, attachments) {
  if (!files.length) return { html: "", text: "" };
  const items = [];
  for (const f of files) {
    let attached = false;
    const used = attachments.reduce((a, x) => a + (x.content ? x.content.length : 0), 0);
    if (used + (Number(f.size) || 0) <= MAX_ATTACH) {
      try {
        const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${FILES_BUCKET}/${objPath(f.path)}`, { headers: auth });
        if (r.ok) { attachments.push({ filename: f.name, content: Buffer.from(await r.arrayBuffer()), contentType: f.type || undefined }); attached = true; }
      } catch (_) { /* link only */ }
    }
    items.push({ f, attached, url: await signedLink(f.path) });
  }
  const html = `<div style="margin:8px 0 2px">` + items.map(({ f, attached, url }) =>
    `<div style="${FONT}font-size:13.5px;line-height:1.5;color:${C.ink};padding:3px 0">&#128206; ${url ? `<a href="${esc(url)}" style="color:${C.accent};font-weight:600;text-decoration:none">${esc(f.name)}</a>` : `<b>${esc(f.name)}</b>`} <span style="color:${C.muted}">${esc(fmtSize(f.size))}${attached ? " · attached" : ""}</span></div>`).join("") + `</div>`;
  const text = items.map(({ f, attached, url }) => `  [file] ${f.name} (${fmtSize(f.size)}${attached ? ", attached" : ""})${url ? " " + url : ""}`).join("\n");
  return { html, text };
}
const photoUrl = (p) => `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${p.split("/").map(encodeURIComponent).join("/")}`;

function changeLines(c, t) {
  const out = [];
  if (c.status) out.push(["Status", `${STATUS[c.status[0]] || c.status[0]} → ${STATUS[c.status[1]] || c.status[1]}`]);
  // Priority is not shown in emails: a priority change alone sends no email
  // Only calibration tasks use the date (as the work date); other tasks have no due date on the board
  if (c.due && t) out.push(["Work date", `${fmtDate(c.due[0])} → ${fmtDate(c.due[1])}`]);
  if (c.assignee) out.push(["Assigned to", `${who(c.assignee[0])} → ${who(c.assignee[1])}`]);
  if (c.title) out.push(["Title", `${c.title[0]} → ${c.title[1]}`]);
  // Adding CC addresses is not announced: a change to the CC list alone sends no email
  if (c.files && fileList(c.files).length) out.push(["Service report added", fileList(c.files).map((f) => f.name).join(", ")]);
  return out;
}

const FONT = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
const C = { ink: "#1a1f2b", muted: "#6b7280", line: "#e5e7eb", accent: "#1f56c9", soft: "#eaf0fc", panel: "#f6f8fb" };

async function buildEmail(t, events, threadNotes) {
  const attachments = [];
  const blocks = [];
  const textParts = [];
  const p = (html, extra = "") => `<p style="margin:0 0 6px;${FONT}font-size:14px;line-height:1.55;color:${C.ink};${extra}">${html}</p>`;
  for (const ev of events) {
    const actor = esc(ev.actor ? nameOf(ev.actor) : "Someone");
    const when = fmtTime(ev.created_at);
    if (ev.event === "created" && !ev.actor && t.machine_id) {
      blocks.push(p(`Created automatically: calibration of this machine is due. Please assign an engineer.`));
      textParts.push(`Created automatically: calibration of this machine is due (${when}). Please assign an engineer.`);
    } else if (ev.event === "created") {
      blocks.push(p(`<b>${actor}</b> created this task.`));
      textParts.push(`${nameOf(ev.actor)} created this task (${when}).`);
    } else if (ev.event === "updated") {
      const lines = changeLines(ev.changes || {}, t);
      if (!lines.length) continue;
      const fb = await filesBlock(fileList((ev.changes || {}).files), attachments);
      blocks.push(p(`<b>${actor}</b> updated the task:`) +
        lines.filter(([k]) => !(k === "Service report added" && fb.html)).map(([k, v]) => p(`${esc(k)}: <b>${esc(v)}</b>`, `padding-left:12px;color:${C.ink}`)).join("") +
        (fb.html ? p("Service report added:", `padding-left:12px;margin:4px 0 0`) + `<div style="padding-left:12px">${fb.html}</div>` : ""));
      textParts.push(`${nameOf(ev.actor)} updated the task:\n` + lines.map(([k, v]) => `  ${k}: ${v}`).join("\n") + (fb.text ? "\n" + fb.text : ""));
    } else if (ev.event === "note") {
      const n = threadNotes.find((x) => x.id === ev.note_id);
      if (!n) continue;   // message was deleted before the email went out
      const photos = Array.isArray(n.photos) ? n.photos.filter((x) => typeof x === "string") : [];
      let imgs = "";
      for (const [i, ph] of photos.entries()) {
        const url = photoUrl(ph);
        let src = url;
        try {
          const r = await fetch(url);
          if (r.ok) { const cid = `n${n.id.slice(0, 8)}-${i}@${DOMAIN}`; attachments.push({ filename: `photo-${i + 1}.jpg`, content: Buffer.from(await r.arrayBuffer()), cid, contentType: "image/jpeg" }); src = `cid:${cid}`; }
        } catch (_) { /* fall back to the public link */ }
        imgs += `<a href="${esc(url)}" style="display:inline-block;margin:10px 8px 0 0"><img src="${esc(src)}" alt="Photo ${i + 1}" width="240" style="width:240px;max-width:100%;height:auto;border:1px solid ${C.line};display:block"></a>`;
      }
      const nf = await filesBlock(fileList(n.files), attachments);
      blocks.push(p(`<b>${esc(nameOf(n.created_by))}</b> updated:`) +
        `<div style="margin:6px 0 4px;padding:2px 0 2px 14px;border-left:3px solid ${C.line};${FONT}font-size:14px;line-height:1.55;color:${C.ink};white-space:pre-wrap">${esc(n.body)}</div>` +
        (imgs ? `<div>${imgs}</div>` : "") + nf.html);
      textParts.push(`${nameOf(n.created_by)} updated (${when}):\n${n.body}${photos.length ? `\n[${photos.length} photo(s): ${photos.map(photoUrl).join(" ")}]` : ""}${nf.text ? "\n" + nf.text : ""}`);
    }
  }
  if (!blocks.length) return null;

  const link = `${BOARD_URL}?task=${encodeURIComponent(t.id)}`;
  const cc = [...new Set((t.cc_emails || []).filter(isEmail).map(ccMail))].filter((e) => CC_ALLOWED.has(e));
  const subject = `[${code(t)}] ${t.title}`;
  const facts = [
    ["Status", STATUS[t.status] || t.status],
    ["Created", t.created_at ? new Date(t.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta" }) : "–"],
    !t.kind || t.kind === "task" ? ["Work date", t.due ? new Date(t.due + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "Not set"] : null,
    ["Assigned to", assigneeOf(t)]
  ].filter(Boolean);
  const STATUS_COLOR = { todo: "#4b5563", progress: "#1f56c9", waiting: "#b45309", done: "#15803d" };
  const colW = Math.floor(100 / facts.length) + "%";
  const factCell = ([k, v]) => `<td valign="top" width="${colW}" style="width:${colW};padding:0 12px 0 0"><div style="${FONT}font-size:11px;line-height:14px;mso-line-height-rule:exactly;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${C.muted}">${esc(k)}</div><div style="${FONT}font-size:14px;line-height:20px;mso-line-height-rule:exactly;font-weight:bold;padding-top:3px;color:${k === "Status" ? (STATUS_COLOR[t.status] || C.ink) : C.ink}">${esc(v)}</div></td>`;
  const factRow = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%"><tr>${facts.map(factCell).join("")}</tr></table>`;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
<div style="display:none;max-height:0;overflow:hidden">${esc(textParts[0].slice(0, 140))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="padding:28px 16px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
  <tr><td style="padding:0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.panel}" style="width:100%;background:${C.panel};border:1px solid ${C.line};border-collapse:separate">
      <tr><td height="3" bgcolor="${C.accent}" style="height:3px;background:${C.accent};font-size:0;line-height:0">&nbsp;</td></tr>
      <tr><td style="padding:16px 20px 0;${FONT}font-size:12px;line-height:16px;mso-line-height-rule:exactly;color:${C.muted}">${esc(code(t))} &middot; Tamura Task Board</td></tr>
      <tr><td style="padding:4px 20px 0;${FONT}font-size:19px;line-height:25px;mso-line-height-rule:exactly;font-weight:bold;color:${C.ink}">${esc(t.title)}</td></tr>
      ${t.customer ? `<tr><td style="padding:12px 20px 0">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          <td valign="middle" style="padding:0 12px 0 0;${FONT}font-size:11px;line-height:14px;mso-line-height-rule:exactly;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${C.muted}">Customer</td>
          <td valign="middle" bgcolor="${C.soft}" style="padding:5px 12px;background:${C.soft};${FONT}font-size:15px;line-height:19px;mso-line-height-rule:exactly;font-weight:bold;color:${C.accent}">${esc(t.customer)}</td>
        </tr></table></td></tr>` : ""}
      ${t.details ? `<tr><td style="padding:14px 20px 0;${FONT}font-size:11px;line-height:14px;mso-line-height-rule:exactly;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${C.muted}">Problem / details</td></tr>
      <tr><td style="padding:4px 20px 0;${FONT}font-size:14px;line-height:21px;mso-line-height-rule:exactly;color:${C.ink};white-space:pre-wrap">${esc(t.details)}</td></tr>` : ""}
      <tr><td style="padding:14px 20px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="1" bgcolor="${C.line}" style="height:1px;background:${C.line};font-size:0;line-height:0">&nbsp;</td></tr></table></td></tr>
      <tr><td style="padding:12px 20px 16px">${factRow}</td></tr>
    </table>
  </td></tr>
  <tr><td style="padding:18px 0 4px">${blocks.join('<div style="height:14px;line-height:14px;font-size:0">&nbsp;</div>')}</td></tr>
  <tr><td style="padding:22px 0 26px">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${C.accent}" style="background:${C.accent};border-radius:4px;padding:10px 22px"><a href="${esc(link)}" style="${FONT}font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;display:inline-block">View task</a></td></tr></table>
  </td></tr>
  <tr><td style="${FONT}font-size:12px;line-height:1.5;color:${C.muted};padding-top:14px;border-top:1px solid ${C.line}">
    PT. Tamura Trade Indonesia · Service Team<br>
    You are receiving this because you are involved in or copied on this task. Please reply on the task page, not to this email.
  </td></tr>
</table></td></tr></table></body></html>`;
  const text = `${subject}\n${t.customer ? "Customer: " + t.customer + "\n" : ""}${t.details ? "Problem / details: " + t.details + "\n" : ""}\n${textParts.join("\n\n")}\n\n` + facts.map(([k, v]) => `${k}: ${v}`).join("\n") + `\n\nView task: ${link}\n\n--\nPT. Tamura Trade Indonesia · Service Team\nPlease reply on the task page, not to this email.\n`;
  return { subject, html, text, attachments };
}

const mailer = DRY ? null : nodemailer.createTransport({
  host: env.SMTP_HOST || "smtp.gmail.com", port: Number(env.SMTP_PORT || 465), secure: true,
  auth: { user: env.SMTP_USER, pass: env.SMTP_PASS }
});

let failed = 0;
for (const taskId of taskIds) {
  const events = queue.filter((q) => q.task_id === taskId);
  const ids = events.map((e) => e.id);
  const t = tasks.find((x) => x.id === taskId);
  const markSent = () => (DRY || RESEND ? null : api(`task_email_queue?id=in.(${ids.join(",")})`, { method: "PATCH", body: JSON.stringify({ sent_at: new Date().toISOString(), last_error: null }), headers: { Prefer: "return=minimal" } }));
  if (!t) { console.log(`- ${taskId}: task was deleted, skipped`); await markSent(); continue; }
  try {
    const thread = notes.filter((n) => n.task_id === taskId);
    // Recipients: assignee, creator, everyone who wrote in the discussion, and whoever made this change
    // (so the sender keeps a copy too, like a ticket system), plus the task's CC list
    const actors = events.map((e) => e.actor).filter(Boolean);
    const watchers = new Set([t.assignee, t.created_by, ...thread.map((n) => n.created_by), ...actors].filter(Boolean));
    let to = [...new Set([...watchers].map(emailOf).filter(isEmail).map((e) => e.toLowerCase()))];
    let cc = [...new Set((t.cc_emails || []).filter(isEmail).map(ccMail))].filter((e) => CC_ALLOWED.has(e) && !to.includes(e));
    // Automatic calibration tickets (supabase/calibration-auto.sql) have nobody yet: tell the admins
    if (!to.length && !cc.length && !t.created_by) to = profiles.filter((p) => p.role === "admin").map((p) => ccMail(p.email)).filter(isEmail);
    if (!to.length && cc.length) { to = cc; cc = []; }
    if (!to.length) { console.log(`- ${code(t)}: nobody else to tell`); await markSent(); continue; }

    const mail = await buildEmail(t, events, thread);
    if (!mail) { await markSent(); continue; }
    const root = `<tsk-${t.id}@${DOMAIN}>`;
    const first = !RESEND && events.some((e) => e.event === "created");
    const headers = first ? {} : { "In-Reply-To": root, References: root };
    if (DRY) { console.log(`- would email ${code(t)} to ${to.join(", ")}${cc.length ? " cc " + cc.join(", ") : ""}: ${mail.subject}`); continue; }
    await mailer.sendMail({
      from: `"Tamura Task Board" <${env.SMTP_USER}>`, to: to.join(", "), cc: cc.length ? cc.join(", ") : undefined,
      subject: mail.subject, html: mail.html, text: mail.text, attachments: mail.attachments,
      messageId: first ? root : `<tsk-${t.id}-${ids[ids.length - 1]}${RESEND ? "-r" + Date.now() : ""}@${DOMAIN}>`, headers
    });
    await markSent();
    console.log(`- emailed ${code(t)} to ${to.join(", ")}${cc.length ? " cc " + cc.join(", ") : ""} (${events.length} change(s))`);
  } catch (e) {
    failed++;
    console.error(`- ${t ? code(t) : taskId} FAILED: ${e.message}`);
    if (!RESEND) for (const ev of events) {
      await api(`task_email_queue?id=eq.${ev.id}`, { method: "PATCH", body: JSON.stringify({ tries: ev.tries + 1, last_error: String(e.message).slice(0, 500) }), headers: { Prefer: "return=minimal" } }).catch(() => {});
    }
  }
}
if (failed) process.exit(1);
