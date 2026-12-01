// Ticket-style task emails. Supabase queues every change worth telling people about
// (supabase/task-email.sql) and starts this job; it sends one email per task with everything
// that happened since the last email. Recipients: assignee, creator, everyone who wrote in the
// discussion, plus the task's CC list. The person who made the change is left out (except for a
// new task, where the creator gets a copy as confirmation). All emails of one task share a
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
if (WAIT > 0 && !DRY) await new Promise((r) => setTimeout(r, WAIT * 1000));

const queue = await api("task_email_queue?select=*&sent_at=is.null&tries=lt.3&order=id");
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
const code = (t) => "TSK-" + String(t.num).padStart(3, "0");
const STATUS = { todo: "To do", progress: "In progress", waiting: "Waiting / follow-up", done: "Done" };
const PRI = { high: "High", medium: "Medium", low: "Low" };
const fmtDate = (d) => (d ? new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "No due date");
const fmtTime = (iso) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" }) + " WIB";
const who = (v) => (!v ? "Unassigned" : /^[0-9a-f-]{36}$/i.test(v) ? nameOf(v) : v);
const assigneeOf = (t) => (t.assignee ? nameOf(t.assignee) : t.assignee_label || "Unassigned");
const isEmail = (s) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(s);
const photoUrl = (p) => `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${p.split("/").map(encodeURIComponent).join("/")}`;

function changeLines(c) {
  const out = [];
  if (c.status) out.push(["Status", `${STATUS[c.status[0]] || c.status[0]} → ${STATUS[c.status[1]] || c.status[1]}`]);
  if (c.priority) out.push(["Priority", `${PRI[c.priority[0]] || c.priority[0]} → ${PRI[c.priority[1]] || c.priority[1]}`]);
  if (c.due) out.push(["Due date", `${fmtDate(c.due[0])} → ${fmtDate(c.due[1])}`]);
  if (c.assignee) out.push(["Assigned to", `${who(c.assignee[0])} → ${who(c.assignee[1])}`]);
  if (c.title) out.push(["Title", `${c.title[0]} → ${c.title[1]}`]);
  if (c.cc) { const before = new Set((c.cc[0] || []).map((x) => x.toLowerCase())); const added = (c.cc[1] || []).filter((x) => !before.has(x.toLowerCase())); if (added.length) out.push(["CC added", added.join(", ")]); }
  return out;
}

const FONT = "font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
const C = { ink: "#14213d", muted: "#6b7689", line: "#e4e8ef", bg: "#f2f4f7", navy: "#0f2747", accent: "#1f56c9", soft: "#eef3fd" };
const PRI_COLOR = { high: "#c2412d", medium: "#b7791f", low: "#1d8a5b" };
const STATUS_COLOR = { todo: "#5d6b7e", progress: "#1f56c9", waiting: "#b7791f", done: "#1d8a5b" };

async function buildEmail(t, events, threadNotes) {
  const attachments = [];
  const blocks = [];
  const textParts = [];
  for (const ev of events) {
    const actor = ev.actor ? nameOf(ev.actor) : "Someone";
    const when = fmtTime(ev.created_at);
    if (ev.event === "created") {
      blocks.push(`<div style="${FONT}font-size:14px;color:${C.ink};padding:12px 14px;background:${C.soft};border-left:3px solid ${C.accent}"><b>${esc(actor)}</b> created this task <span style="color:${C.muted};font-size:12px">· ${esc(when)}</span></div>`);
      textParts.push(`${actor} created this task (${when})`);
    } else if (ev.event === "updated") {
      const lines = changeLines(ev.changes || {});
      if (!lines.length) continue;
      blocks.push(`<div style="${FONT}font-size:14px;color:${C.ink};padding:12px 14px;background:${C.soft};border-left:3px solid ${C.accent}"><b>${esc(actor)}</b> updated the task <span style="color:${C.muted};font-size:12px">· ${esc(when)}</span>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:6px">${lines.map(([k, v]) => `<tr><td style="${FONT}font-size:13px;color:${C.muted};padding:2px 12px 2px 0;white-space:nowrap">${esc(k)}</td><td style="${FONT}font-size:13px;color:${C.ink};font-weight:600">${esc(v)}</td></tr>`).join("")}</table></div>`);
      textParts.push(`${actor} updated the task (${when})\n` + lines.map(([k, v]) => `  ${k}: ${v}`).join("\n"));
    } else if (ev.event === "note") {
      const n = threadNotes.find((x) => x.id === ev.note_id);
      if (!n) continue;   // message was deleted before the email went out
      const photos = Array.isArray(n.photos) ? n.photos.filter((p) => typeof p === "string") : [];
      let imgs = "";
      for (const [i, p] of photos.entries()) {
        const url = photoUrl(p);
        let src = url;
        try {
          const r = await fetch(url);
          if (r.ok) { const cid = `n${n.id.slice(0, 8)}-${i}@${DOMAIN}`; attachments.push({ filename: `photo-${i + 1}.jpg`, content: Buffer.from(await r.arrayBuffer()), cid, contentType: "image/jpeg" }); src = `cid:${cid}`; }
        } catch (_) { /* fall back to the public link */ }
        imgs += `<a href="${esc(url)}" style="display:inline-block;margin:8px 8px 0 0"><img src="${esc(src)}" alt="Photo ${i + 1}" width="260" style="width:260px;max-width:100%;height:auto;border-radius:6px;border:1px solid ${C.line};display:block"></a>`;
      }
      blocks.push(`<div style="${FONT}padding:12px 14px;border:1px solid ${C.line};border-radius:6px;background:#ffffff">
<div style="font-size:12.5px;color:${C.muted}"><b style="color:${C.ink}">${esc(nameOf(n.created_by))}</b> wrote in the discussion · ${esc(fmtTime(n.created_at))}</div>
<div style="font-size:14px;color:${C.ink};padding-top:6px;white-space:pre-wrap;line-height:1.5">${esc(n.body)}</div>${imgs ? `<div>${imgs}</div>` : ""}</div>`);
      textParts.push(`${nameOf(n.created_by)} wrote (${fmtTime(n.created_at)}):\n${n.body}${photos.length ? `\n[${photos.length} photo(s): ${photos.map(photoUrl).join(" ")}]` : ""}`);
    }
  }
  if (!blocks.length) return null;

  const newNoteIds = new Set(events.filter((e) => e.event === "note").map((e) => e.note_id));
  const earlier = threadNotes.filter((n) => !newNoteIds.has(n.id)).slice(-4);
  const history = earlier.length ? `<tr><td style="padding:22px 28px 0;${FONT}">
<div style="font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:${C.muted};padding-bottom:8px">Earlier in the discussion</div>
${earlier.map((n) => `<div style="padding:8px 0;border-top:1px solid ${C.line};font-size:13px;color:${C.ink}"><span style="color:${C.muted}">${esc(nameOf(n.created_by))} · ${esc(fmtTime(n.created_at))}</span><br><span style="white-space:pre-wrap">${esc(n.body.length > 300 ? n.body.slice(0, 300) + "…" : n.body)}</span>${(n.photos || []).length ? ` <span style="color:${C.muted}">📷 ${(n.photos || []).length}</span>` : ""}</div>`).join("")}
</td></tr>` : "";

  const link = `${BOARD_URL}?task=${encodeURIComponent(t.id)}`;
  const cc = (t.cc_emails || []).filter(isEmail);
  const row = (k, v, color) => `<tr><td style="${FONT}font-size:12.5px;color:${C.muted};padding:5px 14px 5px 0;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="${FONT}font-size:13.5px;color:${color || C.ink};font-weight:600;padding:5px 0">${esc(v)}</td></tr>`;
  const kind = events.some((e) => e.event === "created") ? "New task" : events.some((e) => e.event === "note") ? "New message" : "Task updated";
  const subject = `[${code(t)}] ${t.title}`;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.bg}">
<div style="display:none;max-height:0;overflow:hidden">${esc(kind + " · " + textParts[0].slice(0, 120))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.bg}" style="background:${C.bg}"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:640px;background:#ffffff;border:1px solid ${C.line};border-radius:8px;overflow:hidden">
  <tr><td bgcolor="${C.navy}" style="background:${C.navy};padding:18px 28px;${FONT}">
    <div style="font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#9fb3d1">PT. Tamura Trade Indonesia · Team Task · ${esc(kind)}</div>
    <div style="font-size:12px;color:#c9d5e8;padding-top:8px;font-family:Consolas,Menlo,monospace">${esc(code(t))}</div>
    <div style="font-size:19px;font-weight:700;color:#ffffff;padding-top:2px;line-height:1.3">${esc(t.title)}</div>
  </td></tr>
  <tr><td style="padding:20px 28px 0">${blocks.join('<div style="height:10px;line-height:10px;font-size:0">&nbsp;</div>')}</td></tr>
  <tr><td style="padding:22px 28px 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid ${C.line};padding-top:10px">
      ${row("Status", STATUS[t.status] || t.status, STATUS_COLOR[t.status])}
      ${row("Priority", PRI[t.priority] || t.priority, PRI_COLOR[t.priority])}
      ${row("Due date", fmtDate(t.due))}
      ${row("Assigned to", assigneeOf(t))}
      ${t.customer ? row("Customer", t.customer) : ""}
      ${t.category ? row("Category", t.category) : ""}
      ${cc.length ? row("CC", cc.join(", ")) : ""}
    </table>
    ${t.details ? `<div style="${FONT}font-size:13.5px;color:${C.ink};line-height:1.5;white-space:pre-wrap;padding:10px 12px;margin-top:10px;background:#f7f9fc;border-radius:6px">${esc(t.details)}</div>` : ""}
  </td></tr>
  ${history}
  <tr><td align="center" style="padding:26px 28px 8px">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${C.accent}" style="background:${C.accent};border-radius:6px">
      <a href="${esc(link)}" style="display:inline-block;padding:12px 26px;${FONT}font-size:14px;font-weight:600;color:#ffffff;text-decoration:none">Open task &amp; reply</a>
    </td></tr></table>
  </td></tr>
  <tr><td style="padding:14px 28px 20px;${FONT}font-size:11.5px;line-height:1.5;color:${C.muted};border-top:1px solid ${C.line}">
    Sent automatically by the Tamura Task Board because you are the assignee, the creator, wrote in the discussion, or are on the CC list.
    To reply, open the task: replies to this email are not posted on the board.
  </td></tr>
</table></td></tr></table></body></html>`;
  const text = `${subject}\n${kind}\n\n${textParts.join("\n\n")}\n\nStatus: ${STATUS[t.status]} | Priority: ${PRI[t.priority]} | Due: ${fmtDate(t.due)} | Assigned to: ${assigneeOf(t)}${t.customer ? " | Customer: " + t.customer : ""}\n\nOpen task & reply: ${link}\n`;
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
  const markSent = () => (DRY ? null : api(`task_email_queue?id=in.(${ids.join(",")})`, { method: "PATCH", body: JSON.stringify({ sent_at: new Date().toISOString(), last_error: null }), headers: { Prefer: "return=minimal" } }));
  if (!t) { console.log(`- ${taskId}: task was deleted, skipped`); await markSent(); continue; }
  try {
    const thread = notes.filter((n) => n.task_id === taskId);
    // Watchers: assignee, creator, everyone who wrote in the discussion
    const watchers = new Set([t.assignee, t.created_by, ...thread.map((n) => n.created_by)].filter(Boolean));
    const actors = new Set(events.filter((e) => e.event !== "created").map((e) => e.actor).filter(Boolean));
    const onlyActorsChanged = events.every((e) => e.event !== "created");
    let to = [...watchers].filter((id) => !(onlyActorsChanged && actors.has(id))).map(emailOf).filter(isEmail);
    let cc = (t.cc_emails || []).filter(isEmail).filter((e) => !to.some((x) => x.toLowerCase() === e.toLowerCase()));
    const actorEmails = new Set([...actors].map(emailOf).map((e) => e.toLowerCase()));
    if (onlyActorsChanged) cc = cc.filter((e) => !actorEmails.has(e.toLowerCase()));
    if (!to.length && cc.length) { to = cc; cc = []; }
    if (!to.length) { console.log(`- ${code(t)}: nobody else to tell`); await markSent(); continue; }

    const mail = await buildEmail(t, events, thread);
    if (!mail) { await markSent(); continue; }
    const root = `<tsk-${t.id}@${DOMAIN}>`;
    const first = events.some((e) => e.event === "created");
    const headers = first ? {} : { "In-Reply-To": root, References: root };
    if (DRY) { console.log(`- would email ${code(t)} to ${to.join(", ")}${cc.length ? " cc " + cc.join(", ") : ""}: ${mail.subject}`); continue; }
    await mailer.sendMail({
      from: `"Tamura Task Board" <${env.SMTP_USER}>`, to: to.join(", "), cc: cc.length ? cc.join(", ") : undefined,
      subject: mail.subject, html: mail.html, text: mail.text, attachments: mail.attachments,
      messageId: first ? root : `<tsk-${t.id}-${ids[ids.length - 1]}@${DOMAIN}>`, headers
    });
    await markSent();
    console.log(`- emailed ${code(t)} to ${to.join(", ")}${cc.length ? " cc " + cc.join(", ") : ""} (${events.length} change(s))`);
  } catch (e) {
    failed++;
    console.error(`- ${t ? code(t) : taskId} FAILED: ${e.message}`);
    for (const ev of events) {
      await api(`task_email_queue?id=eq.${ev.id}`, { method: "PATCH", body: JSON.stringify({ tries: ev.tries + 1, last_error: String(e.message).slice(0, 500) }), headers: { Prefer: "return=minimal" } }).catch(() => {});
    }
  }
}
if (failed) process.exit(1);
