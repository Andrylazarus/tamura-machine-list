// 5 pm reminder (Web Push). Supabase starts this job Monday–Saturday at 17:00 WIB (supabase/push.sql).
// Each person with "Reminder at 5 pm" turned on gets ONE notification on each of their devices:
//   - today's Daily Report is still empty
//   - their tickets (Team Task, not done) with work date tomorrow
//   - their tickets past the work date
//   - their product trial follow-ups due today or tomorrow, or late (supabase/trials.sql)
// Nothing to say = no notification. TEST_EMAIL sends a test notification to that person only.
import { readFileSync } from "node:fs";
import webpush from "web-push";

const env = process.env;
const DRY = env.DRY_RUN === "true";
const TEST = (env.TEST_EMAIL || "").trim().toLowerCase();
const config = readFileSync(new URL("../js/config.js", import.meta.url), "utf8");
const SUPABASE_URL = env.SUPABASE_URL || (config.match(/SUPABASE_URL:\s*"([^"]+)"/) || [])[1];
const PUBLIC_KEY = env.VAPID_PUBLIC_KEY || (config.match(/PUSH_PUBLIC_KEY:\s*"([^"]+)"/) || [])[1];
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
function need(name, value) { if (!value) { console.error(`Missing ${name}. Add it under Settings → Secrets and variables → Actions.`); process.exit(1); } }
need("SUPABASE_SERVICE_ROLE_KEY", KEY);
need("VAPID_PRIVATE_KEY", env.VAPID_PRIVATE_KEY);
need("PUSH_PUBLIC_KEY in js/config.js", PUBLIC_KEY);
webpush.setVapidDetails(env.VAPID_SUBJECT || "mailto:andry@tamuratrade.com", PUBLIC_KEY, env.VAPID_PRIVATE_KEY);

const auth = KEY.startsWith("sb_") ? { apikey: KEY } : { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function api(path, opts = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...opts, headers: { ...auth, "Content-Type": "application/json", ...(opts.headers || {}) } });
  if (!r.ok) throw new Error(`${opts.method || "GET"} ${path}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}

// Dates in Jakarta time
const jkt = (d) => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10);
const now = new Date();
const TODAY = jkt(now), TOMORROW = jkt(new Date(now.getTime() + 864e5));
const code = (t) => "TSK-" + String(t.num).padStart(3, "0");
const short = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

const [subs, profiles] = await Promise.all([api("push_subscriptions?select=*"), api("profiles?select=id,email,role")]);
const emailOf = Object.fromEntries(profiles.map((p) => [p.id, (p.email || "").toLowerCase()]));
const roleOf = Object.fromEntries(profiles.map((p) => [p.id, p.role]));
let people = [...new Set(subs.map((s) => s.user_id))];
if (TEST) people = people.filter((id) => emailOf[id] === TEST);
if (!people.length) { console.log(TEST ? `${TEST} has not turned on the reminder on any device.` : "Nobody has the reminder turned on."); process.exit(0); }

const inList = (ids) => `(${ids.map((x) => `"${x}"`).join(",")})`;
const [tasks, daily, trials] = await Promise.all([
  api(`tasks?select=id,num,title,customer,due,assignee,status,kind&assignee=in.${inList(people)}&status=neq.done&due=lte.${TOMORROW}&order=due`),
  api(`daily_reports?select=created_by&report_date=eq.${TODAY}&created_by=in.${inList(people)}`),
  api(`product_trials?select=customer,product,customer_pic,follow_up,owner,status&owner=in.${inList(people)}&follow_up=lte.${TOMORROW}&status=not.in.(ng,lost)&order=follow_up`).catch(() => [])
]);
const wroteToday = new Set(daily.map((d) => d.created_by));

function message(id) {
  if (TEST) return { title: "Tamura · test", body: "Test notification: the 5 pm reminder works on this device.", url: "home/", tag: "tamura-test" };
  const mine = tasks.filter((t) => t.assignee === id && (t.kind || "task") === "task");
  const tomorrow = mine.filter((t) => t.due === TOMORROW), late = mine.filter((t) => t.due < TODAY);
  const lines = [], sales = roleOf[id] === "sales";   // sales accounts: only their trial follow-ups
  if (!sales && !wroteToday.has(id)) lines.push("Daily Report for today is still empty.");
  if (tomorrow.length === 1) { const t = tomorrow[0]; lines.push(`Tomorrow: ${code(t)} ${short(t.title, 60)}${t.customer ? " (" + t.customer + ")" : ""}`); }
  else if (tomorrow.length > 1) lines.push(`Tomorrow: ${tomorrow.length} tickets – ${tomorrow.slice(0, 3).map(code).join(", ")}${tomorrow.length > 3 ? "…" : ""}`);
  if (late.length) lines.push(`${late.length} ticket${late.length > 1 ? "s" : ""} past the work date.`);
  const fu = trials.filter((r) => r.owner === id);
  if (fu.length === 1) { const r = fu[0]; lines.push(`Trial follow-up ${r.follow_up < TODAY ? "(late)" : r.follow_up === TODAY ? "today" : "tomorrow"}: ${r.customer} · ${r.product}${r.customer_pic ? " (" + r.customer_pic + ")" : ""}`); }
  else if (fu.length > 1) lines.push(`${fu.length} trial follow-ups: ${fu.slice(0, 3).map((r) => r.customer + " " + r.product).join(", ")}${fu.length > 3 ? "…" : ""}`);
  if (!lines.length) return null;
  return { title: "Tamura · 5 pm reminder", body: lines.join("\n"), url: sales ? "trials/" : !wroteToday.has(id) ? "daily/" : mine.length ? "tasks/" : fu.length ? "trials/" : "tasks/", tag: "tamura-5pm" };
}

let sent = 0, gone = 0, failed = 0;
for (const id of people) {
  const msg = message(id);
  if (!msg) { console.log(`- ${emailOf[id]}: nothing to remind`); continue; }
  for (const s of subs.filter((x) => x.user_id === id)) {
    if (DRY) { console.log(`- would notify ${emailOf[id]}: ${msg.body.replace(/\n/g, " | ")}`); continue; }
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: 4 * 3600, urgency: "normal" });
      sent++;
      console.log(`- notified ${emailOf[id]} (${(s.user_agent || "").slice(0, 40)})`);
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) {   // phone uninstalled the app or turned it off: forget it
        gone++;
        await api(`push_subscriptions?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } }).catch(() => {});
      } else { failed++; console.error(`- ${emailOf[id]} FAILED: ${e.statusCode || ""} ${e.body || e.message}`); }
    }
  }
}
console.log(`Done: ${sent} sent, ${gone} expired removed, ${failed} failed.`);
if (failed && !sent) process.exit(1);
