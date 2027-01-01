// Sends every user their own progress for last month. Run by .github/workflows/monthly-email.yml
const admin = require("firebase-admin");
const nodemailer = require("nodemailer");

const SITE = "https://omar112007.github.io/daily-tracker/";
const NAMES = {fajr:"Fajr",dhuhr:"Dhuhr",asr:"Asr",maghrib:"Maghrib",isha:"Isha",water:"Water",wake:"Wake up at 6 AM",study:"Study 2+ hours",eat:"Eat healthy",screen:"Screen time under 3 hours",clean:"Clean the room",prep:"Prepare for tomorrow",coffee:"Only one cup of coffee"};

/* month report: the same numbers go in the monthly email */
function report(data,m){
  const core=data.core||{},st=core.settings||{},goalCups=+st.water||12,target=+st.yearGoal||50000;
  const of=p=>Object.entries(core).filter(([i])=>i.startsWith(p)).map(([i,v])=>({...v,_id:i}));
  const add=a=>a.reduce((s,x)=>s+(+x.amount||0),0),tx=Object.values(data.tx||{}),mt=tx.filter(x=>x.date?.startsWith(m));
  const saves=of("save-"),ms=saves.filter(x=>x.date?.startsWith(m)),year=saves.filter(x=>x.goal==="year");
  const days=Object.entries(data.days||{}).filter(([d,x])=>d.startsWith(m)&&(x.water>0||Object.values(x.done||{}).some(Boolean)||Object.values(x.missed||{}).some(Boolean)));
  return {
    income:add(mt.filter(x=>x.type==="in")),spent:add(mt.filter(x=>x.type==="out")),saved:add(ms),
    money:add(tx.filter(x=>x.type==="in"))-add(tx.filter(x=>x.type==="out")),
    target,total:add(year),gained:add(ms.filter(x=>x.goal==="year")),
    goals:of("goal-").map(g=>({name:g.name,target:+g.target||0,total:add(saves.filter(x=>x.goal===g._id)),gained:add(ms.filter(x=>x.goal===g._id))})),
    tracked:days.length,
    habit:id=>days.filter(([,x])=>id==="water"?x.water>=goalCups:x.done?.[id]).length
  };
}
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

function lastMonth(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

// Returns null when there is nothing to tell (no activity that month).
function email(data, month) {
  const r = report(data, month);
  if (!r.tracked && !r.income && !r.spent && !r.saved) return null;
  const st = data.core.settings || {};
  const cur = !st.cur || st.cur === "EGP" ? "L.E" : st.cur;
  const money = n => esc(new Intl.NumberFormat("en-US", {maximumFractionDigits: 2}).format(n) + " " + cur);
  const pct = (a, b) => b ? Math.max(0, Math.min(100, Math.round(a / b * 100))) : 0;
  const habits = data.core.habits?.list || ["wake","study","eat","screen","clean","prep","coffee"].map(id => ({id}));
  const all = ["fajr","dhuhr","asr","maghrib","isha","water"].map(id => [id, NAMES[id]])
    .concat(habits.map(h => [h.id, h.name || NAMES[h.id] || h.id]));
  const row = (a, b) => `<tr><td style="padding:6px 0;color:#525968">${esc(a)}</td><td style="padding:6px 0;text-align:right;font-weight:700">${b}</td></tr>`;
  const table = rows => `<table width="100%" style="border-collapse:collapse;font-size:14px">${rows}</table>`;
  const title = new Date(month + "-15T12:00:00Z").toLocaleDateString("en-US", {month: "long", year: "numeric", timeZone: "UTC"});
  const html = `<div style="max-width:480px;margin:auto;font-family:Arial,sans-serif;color:#1c2029">
<h2>Your ${title}</h2>
<h3>Money</h3>${table(row("Income", money(r.income)) + row("Spending", money(r.spent)) + row("Saved this month", money(r.saved)) + row("Money you have", money(r.money)))}
<h3>Your goals</h3>${table(row("Year goal", `${money(r.total)} of ${money(r.target)} (${pct(r.total, r.target)}%)`) + r.goals.map(g => row(g.name, `${money(g.total)} of ${money(g.target)} (${pct(g.total, g.target)}%)`)).join(""))}
<h3>Habits (${r.tracked} days tracked)</h3>${r.tracked ? table(all.map(([id, n]) => row(n, `${pct(r.habit(id), r.tracked)}% (${r.habit(id)}/${r.tracked})`)).join("")) : "<p>No habits tracked this month.</p>"}
<p><a href="${SITE}">Open your dashboard</a></p>
<p style="font-size:12px;color:#777">To stop these emails, open Settings on your dashboard and turn off "Monthly progress email".</p></div>`;
  return {subject: `Masar: your progress for ${title}`, html};
}

async function main() {
  const {FIREBASE_SERVICE_ACCOUNT, GMAIL_USER, GMAIL_APP_PASSWORD, ONLY_ME} = process.env;
  if (!FIREBASE_SERVICE_ACCOUNT || !GMAIL_USER || !GMAIL_APP_PASSWORD) throw new Error("A secret is missing.");
  admin.initializeApp({credential: admin.credential.cert(JSON.parse(FIREBASE_SERVICE_ACCOUNT))});
  const db = admin.firestore();
  const mail = nodemailer.createTransport({service: "gmail", auth: {user: GMAIL_USER, pass: GMAIL_APP_PASSWORD}});
  // A test run uses the current month and sends only to the sending address.
  const test = ONLY_ME === "true";
  const month = test ? new Date().toISOString().slice(0, 7) : lastMonth();
  let sent = 0, skipped = 0, failed = 0, page;
  do {
    const res = await admin.auth().listUsers(1000, page);
    for (const u of res.users) {
      // Only addresses that the owner has confirmed.
      if (!u.email || !u.emailVerified || (test && u.email.toLowerCase() !== GMAIL_USER.toLowerCase())) { skipped++; continue; }
      try {
        const data = {};
        for (const k of ["core", "days", "tx"]) {
          const snap = await db.collection(`users/${u.uid}/${k}`).get();
          data[k] = Object.fromEntries(snap.docs.map(d => [d.id, d.data()]));
        }
        const m = data.core.settings?.mail === "off" ? null : email(data, month);
        if (!m) { skipped++; continue; }
        await mail.sendMail({from: `"Masar" <${GMAIL_USER}>`, to: u.email, ...m});
        sent++;
      } catch (e) {
        failed++;
        console.log("One email failed:", e.code || "unknown error"); // never log addresses: this log can be public
      }
    }
    page = res.pageToken;
  } while (page);
  console.log(`Sent ${sent}, skipped ${skipped}, failed ${failed}.`);
  if (failed) process.exitCode = 1;
}

module.exports = {report, email, lastMonth};
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
