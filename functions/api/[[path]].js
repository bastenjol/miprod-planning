// API du site MiProd — Cloudflare Pages Functions + base D1 liée sous le nom "DB".
// Réglages du projet Pages :
//   DB                 base D1 (liaison)
//   SETUP_EMAIL        adresse autorisée à créer le tout premier compte (administrateur)
//   CALENDAR_ICS_URL   adresse iCal (secrète ou publique) du calendrier Google des associations
//   EXCLUDE_KEYWORDS   mots qui excluent un évènement (séparés par des virgules), par défaut "Formation"
//   RESEND_API_KEY     clé Resend (secret) et MAIL_FROM (ex. "MiProd <noreply@bastien-enjolras.org>")
const COOKIE = "mp_session";
const SESSION_DAYS = 30;
const INVITE_DAYS = 14;
const RESET_MINUTES = 60;
const STATUSES = ["shooting", "transfer", "editing", "done"];
const TZ = "Europe/Paris";
const enc = new TextEncoder();

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
const randomHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async s => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

// Mots de passe : PBKDF2, 30 000 itérations (limite de calcul du forfait gratuit de Cloudflare).
const ITERATIONS = 30000;
async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: enc.encode(salt), iterations, hash: "SHA-256" }, key, 256));
}
const hashPassword = async (password, salt) => `pbkdf2$${ITERATIONS}$${await derive(password, salt, ITERATIONS)}`;
async function checkPassword(password, salt, stored) {
  const m = /^pbkdf2\$(\d+)\$([0-9a-f]+)$/.exec(stored || "");
  const got = await derive(password, salt, m ? Math.min(+m[1], 100000) : ITERATIONS);
  return !!m && sameString(got, m[2]);
}
function sameString(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function readCookie(request, name) {
  for (const part of (request.headers.get("cookie") || "").split(/;\s*/)) { const i = part.indexOf("="); if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1); }
  return null;
}
const sessionCookie = (token, maxAge) => `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
const validEmail = m => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m) && m.length <= 200;
const validPassword = p => typeof p === "string" && p.length >= 8 && p.length <= 200;
const cleanName = n => String(n || "").replace(/\s+/g, " ").trim().slice(0, 60);
async function body(request) { try { return await request.json(); } catch { return {}; } }

async function currentUser(env, request) {
  const token = readCookie(request, COOKIE);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  return await env.DB.prepare("SELECT u.id, u.email, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?")
    .bind(await sha256(token), Date.now()).first();
}
async function openSession(env, userId) {
  const token = randomHex(32);
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(await sha256(token), userId, Date.now() + SESSION_DAYS * 864e5).run();
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()).run();
  return sessionCookie(token, SESSION_DAYS * 86400);
}
const me = u => ({ id: u.id, email: u.email, name: u.name, role: u.role });

// ---------- E-mails ----------
const MAILS = {
  invite: { s: "Invitation au site MiProd", h: "Tu es invité·e sur le site de MiProd", p: "Le club photo MiProd t'invite à créer ton compte pour indiquer les évènements que tu couvres et suivre l'avancement des photos. Le lien est valable 14 jours.", b: "Créer mon compte", f: "Si tu ne connais pas le club MiProd, ignore cet e-mail." },
  reset: { s: "Réinitialise ton mot de passe MiProd", h: "Nouveau mot de passe", p: "Clique sur le bouton pour choisir un nouveau mot de passe. Le lien est valable 1 heure et ne sert qu'une fois.", b: "Choisir un nouveau mot de passe", f: "Si tu n'as rien demandé, ignore cet e-mail : ton mot de passe actuel reste valable." },
};
const mailReady = env => env.MAIL_LOG === "1" || (env.RESEND_API_KEY && env.MAIL_FROM);
async function sendMail(env, to, kind, link) {
  const m = MAILS[kind];
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#111"><h1 style="font-size:24px">${m.h}</h1><p style="font-size:16px;line-height:1.5">${m.p}</p><p><a href="${link}" style="display:inline-block;background:#111;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:bold">${m.b}</a></p><p style="font-size:13px;color:#666;word-break:break-all">${link}</p><p style="font-size:13px;color:#666">${m.f}</p></div>`;
  if (env.MAIL_LOG === "1") { console.log(`MAIL ${kind} -> ${to}: ${link}`); return; } // test en local uniquement
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) throw new Error("mail_not_configured");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject: m.s, html, text: `${m.h}\n\n${m.p}\n\n${link}\n\n${m.f}` }),
  });
  if (!r.ok) throw new Error("mail_failed " + r.status + " " + (await r.text()).slice(0, 200));
}

// ---------- Jetons à usage unique (invitation, mot de passe) ----------
async function newToken(env, { kind, userId = null, email = null, by = null, ms }) {
  const token = randomHex(32);
  if (kind === "invite") await env.DB.prepare("DELETE FROM tokens WHERE kind = 'invite' AND email = ?").bind(email).run();
  else await env.DB.prepare("DELETE FROM tokens WHERE kind = ? AND user_id = ?").bind(kind, userId).run();
  await env.DB.prepare("INSERT INTO tokens (token_hash, kind, user_id, email, invited_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(await sha256(token), kind, userId, email, by, Date.now() + ms, Date.now()).run();
  return token;
}
async function findToken(env, token, kind) {
  if (!/^[0-9a-f]{64}$/.test(token || "")) return null;
  return await env.DB.prepare("SELECT * FROM tokens WHERE token_hash = ? AND kind = ? AND expires_at > ?").bind(await sha256(token), kind, Date.now()).first();
}

// ---------- Calendrier (format iCal) ----------
const partsAt = ms => Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
  .formatToParts(new Date(ms)).filter(p => p.type !== "literal").map(p => [p.type, +p.value]));
const offsetAt = ms => { const p = partsAt(ms); return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute) - Math.floor(ms / 6e4) * 6e4; };
function localToMs(y, mo, d, h = 0, mi = 0) { const g = Date.UTC(y, mo - 1, d, h, mi); let ms = g - offsetAt(g); ms = g - offsetAt(ms); return ms; }
const pad = n => String(n).padStart(2, "0");
const localStr = l => `${l.y}-${pad(l.mo)}-${pad(l.d)}T${pad(l.h)}:${pad(l.mi)}`;
function parseDate(value, params) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, , z] = m;
  if (!h || /VALUE=DATE(?!-)/.test(params)) return { y: +y, mo: +mo, d: +d, h: 0, mi: 0, allDay: true };
  if (z) { const p = partsAt(Date.UTC(+y, +mo - 1, +d, +h, +mi)); return { y: p.year, mo: p.month, d: p.day, h: p.hour % 24, mi: p.minute, allDay: false }; }
  return { y: +y, mo: +mo, d: +d, h: +h, mi: +mi, allDay: false }; // heure locale (fuseau du calendrier, Paris)
}
const toMs = l => localToMs(l.y, l.mo, l.d, l.h, l.mi);
function addLocal(l, freq, n) {
  const dt = new Date(Date.UTC(l.y, l.mo - 1, l.d));
  if (freq === "DAILY") dt.setUTCDate(dt.getUTCDate() + n);
  else if (freq === "WEEKLY") dt.setUTCDate(dt.getUTCDate() + 7 * n);
  else if (freq === "MONTHLY") dt.setUTCMonth(dt.getUTCMonth() + n);
  else if (freq === "YEARLY") dt.setUTCFullYear(dt.getUTCFullYear() + n);
  return { ...l, y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}
const keyOf = l => `${l.y}${pad(l.mo)}${pad(l.d)}T${pad(l.h)}${pad(l.mi)}`;
const unescapeIcs = v => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
const stripHtml = s => s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
const norm = s => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

function parseIcs(text, excluded, fromMs, toMsLimit) {
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { cur = { exdates: [] }; continue; }
    if (line === "END:VEVENT") { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const i = line.indexOf(":"); if (i < 0) continue;
    const head = line.slice(0, i), value = line.slice(i + 1), name = head.split(";")[0].toUpperCase(), params = head.slice(name.length);
    if (name === "UID") cur.uid = value.trim();
    else if (name === "SUMMARY") cur.title = unescapeIcs(value).trim();
    else if (name === "LOCATION") cur.location = unescapeIcs(value).trim();
    else if (name === "DESCRIPTION") cur.description = stripHtml(unescapeIcs(value)).slice(0, 600);
    else if (name === "CATEGORIES") cur.categories = unescapeIcs(value);
    else if (name === "STATUS") cur.status = value.trim().toUpperCase();
    else if (name === "DTSTART") cur.start = parseDate(value, params);
    else if (name === "DTEND") cur.end = parseDate(value, params);
    else if (name === "RRULE") cur.rrule = Object.fromEntries(value.split(";").map(p => p.split("=")));
    else if (name === "EXDATE") value.split(",").forEach(v => { const d = parseDate(v, params); if (d) cur.exdates.push(keyOf(d)); });
    else if (name === "RECURRENCE-ID") cur.recurrence = parseDate(value, params);
  }
  const words = excluded.map(norm).filter(Boolean);
  const skip = e => e.status === "CANCELLED" || words.some(w => norm(e.title || "").includes(w) || norm(e.categories || "").includes(w));
  const overrides = new Map(events.filter(e => e.recurrence && e.uid).map(e => [`${e.uid}@${keyOf(e.recurrence)}`, e]));
  const out = [];
  const push = (e, start, id) => {
    if (!start || skip(e)) return;
    const s = toMs(start);
    let end = e.end;
    if (e.end && e.start && keyOf(e.start) !== keyOf(start)) { const dur = toMs(e.end) - toMs(e.start); const p = partsAt(s + dur); end = { y: p.year, mo: p.month, d: p.day, h: p.hour % 24, mi: p.minute, allDay: start.allDay }; }
    const eMs = end ? toMs(end) : s;
    if (eMs < fromMs || s > toMsLimit) return;
    out.push({ id, title: e.title || "(sans titre)", start: localStr(start), end: end ? localStr(end) : null, allDay: !!start.allDay, location: e.location || "", description: e.description || "", ms: s });
  };
  const WD = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
  const dateAdd = (l, days) => { const x = new Date(Date.UTC(l.y, l.mo - 1, l.d + days)); return { ...l, y: x.getUTCFullYear(), mo: x.getUTCMonth() + 1, d: x.getUTCDate() }; };
  const dow = l => new Date(Date.UTC(l.y, l.mo - 1, l.d)).getUTCDay();
  // Occurrences candidates pour la n-ième période (semaine, mois…) de la règle de répétition.
  function period(e, r, n) {
    const interval = +(r.INTERVAL || 1), by = r.BYDAY ? r.BYDAY.split(",") : null;
    if (r.FREQ === "WEEKLY" && by) {
      const monday = dateAdd(e.start, -((dow(e.start) + 6) % 7) + 7 * interval * n);
      return by.map(d => dateAdd(monday, (WD.indexOf(d.slice(-2)) + 6) % 7));
    }
    if (r.FREQ === "MONTHLY" && by) {
      const first = addLocal({ ...e.start, d: 1 }, "MONTHLY", n * interval);
      return by.map(d => {
        const m = /^([+-]?\d)?([A-Z]{2})$/.exec(d); if (!m) return null;
        const k = m[1] ? +m[1] : 1, wd = WD.indexOf(m[2]);
        const len = new Date(Date.UTC(first.y, first.mo, 0)).getUTCDate();
        if (k > 0) { const off = (wd - dow(first) + 7) % 7 + 7 * (k - 1); return off < len ? dateAdd(first, off) : null; }
        const last = { ...first, d: len }; const off = (dow(last) - wd + 7) % 7 + 7 * (-k - 1); return off < len ? dateAdd(last, -off) : null;
      }).filter(Boolean);
    }
    return [addLocal(e.start, r.FREQ, n * interval)];
  }
  for (const e of events) {
    if (!e.uid || !e.start || e.recurrence) continue;
    if (!e.rrule || !["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(e.rrule.FREQ)) { push(e, e.start, e.uid); continue; }
    const r = e.rrule, count = r.COUNT ? +r.COUNT : Infinity;
    const until = r.UNTIL ? parseDate(r.UNTIL, "") : null, untilMs = until ? toMs(until) + (until.allDay ? 864e5 - 1 : 0) : Infinity;
    const startMs = toMs(e.start);
    let made = 0, stop = false;
    for (let n = 0; n < 1000 && !stop; n++) {
      for (const c of period(e, r, n).sort((a, b) => toMs(a) - toMs(b))) {
        const cm = toMs(c);
        if (cm < startMs) continue;
        if (cm > untilMs || made >= count || cm > toMsLimit) { stop = true; break; }
        made++;
        const k = keyOf(c), id = `${e.uid}@${k}`;
        if (e.exdates.includes(k)) continue;
        const ov = overrides.get(id);
        if (ov) push(ov, ov.start, id); else push(e, c, id);
      }
    }
  }
  return out.sort((a, b) => a.ms - b.ms);
}

// ---------- Prestations (évènements commandés au club) ----------
// Planning 2026/2027 (version 0) : modifiable ensuite par les administrateurs.
const DEFAULT_PRESTAS = [
  ["Interpromo", "interpromo, inter promo", "2", "photo"],
  ["Fresque du climat", "fresque du climat, fresque climat", "3", "photo"],
  ["Campagnes BDE", "campagne bde, liste bde", "3,4", "photo"],
  ["Campagnes BDS", "campagne bds, liste bds", "3,4", "photo"],
  ["Cartel Photos", "cartel", "4", "photo"],
  ["MSB", "msb", "5", "photo"],
  ["Cérémonies officielles", "ceremonie, commemoration, 8 mai, 11 novembre, 18 juin", "5,6,11", "photo"],
  ["CDR", "cdr, course de radeaux", "5", "photo"],
  ["CDR : reportage vidéo (vlog)", "cdr vlog, cdr video", "5", "video"],
  ["Vidéo 1re année ISMIN", "video 1, video premiere annee, video 1a", "6", "video"],
  ["WANA", "wana", "9", "both"],
  ["Hackathon / modélisation 3D", "hackathon, hackaton, modelisation 3d", "9,10", "photo"],
  ["Intégration", "integration, pre inte, wei", "9", "photo"],
  ["Voyage BDE", "voyage bde", "10", "photo"],
  ["Fête de la science", "fete de la science", "10", "photo"],
  ["Trams", "trams", "10", "photo"],
  ["FEI", "fei, forum", "11", "photo"],
  ["Gala", "gala", "11,12", "photo"],
  ["Soirée Halloween", "halloween", "10,11", "photo"],
  ["Raclette / Secret Santa", "raclette, secret santa", "12", "photo"],
  ["Sainte Barbe", "sainte barbe, ste barbe", "12", "photo"],
];
const KINDS = ["photo", "video", "both"];
const MONTHS_FR = ["janvier", "fevrier", "mars", "avril", "mai", "juin", "juillet", "aout", "septembre", "octobre", "novembre", "decembre"];
const words = s => norm(s || "").replace(/[^a-z0-9]+/g, " ").trim();
function parseMonths(v) {
  const out = new Set();
  for (const p of String(v || "").split(/[,;\s]+/).map(words).filter(Boolean)) {
    const n = /^\d+$/.test(p) ? +p : MONTHS_FR.findIndex(m => m.startsWith(p.slice(0, 4))) + 1;
    if (n >= 1 && n <= 12) out.add(n);
  }
  return [...out].sort((a, b) => a - b).join(",");
}
const cleanKeywords = v => String(v || "").split(",").map(s => s.trim()).filter(Boolean).slice(0, 20).join(", ").slice(0, 400);
// Un évènement correspond à une prestation si tous les mots d'une des formulations apparaissent dans son titre
// (en début de mot : « campagne » reconnaît « campagnes »), et si son mois fait partie des mois indiqués.
function matchPresta(list, title, start) {
  const t = " " + words(title) + " ", month = +String(start || "").slice(5, 7);
  for (const p of list) {
    if (p.months && !p.months.split(",").map(Number).includes(month)) continue;
    const alts = p.keywords.split(",").map(words).filter(Boolean);
    if (alts.some(a => a.split(" ").every(w => t.includes(" " + w)))) return p;
  }
  return null;
}
async function settings(env) {
  const rows = (await env.DB.prepare("SELECT key, value FROM settings").all()).results || [];
  const s = Object.fromEntries(rows.map(r => [r.key, r.value]));
  if (!s.seeded) {
    const st = env.DB.prepare("INSERT INTO prestations (label, keywords, months, kind, position) VALUES (?, ?, ?, ?, ?)");
    await env.DB.batch([...DEFAULT_PRESTAS.map((p, i) => st.bind(p[0], p[1], p[2], p[3], i)),
      env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('seeded', '1')"),
      env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('recipient', 'Lucas Cortes')")]);
    s.seeded = "1"; s.recipient = s.recipient || "Lucas Cortes";
  }
  return { recipient: s.recipient || "Lucas Cortes" };
}
// Évènements retirés du site par un administrateur (ils restent dans le calendrier Google).
// La table est créée automatiquement au premier besoin : aucune migration à lancer.
let hiddenReady = false;
async function hiddenIds(env) {
  if (!hiddenReady) {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS hidden_events (event_id TEXT PRIMARY KEY, title TEXT NOT NULL, start TEXT NOT NULL, hidden_by INTEGER, hidden_at INTEGER NOT NULL)").run();
    hiddenReady = true;
  }
  return new Set((((await env.DB.prepare("SELECT event_id FROM hidden_events").all()).results) || []).map(r => r.event_id));
}
const prestaList = async env => (await env.DB.prepare("SELECT id, label, keywords, months, kind, position FROM prestations ORDER BY position, id").all()).results || [];

let calCache = { at: 0, url: "", events: null };
async function loadEvents(env) {
  if (!env.CALENDAR_ICS_URL) return { events: [], error: "no_calendar" };
  const now = Date.now();
  if (calCache.events && calCache.url === env.CALENDAR_ICS_URL && now - calCache.at < 5 * 60e3) return { events: calCache.events };
  const r = await fetch(env.CALENDAR_ICS_URL, { cf: { cacheTtl: 300 } });
  if (!r.ok) return { events: calCache.events || [], error: "calendar_http_" + r.status };
  const text = await r.text();
  if (!text.includes("BEGIN:VCALENDAR")) return { events: calCache.events || [], error: "calendar_not_ics" };
  const excluded = (env.EXCLUDE_KEYWORDS ?? "Formation").split(",").map(s => s.trim());
  const events = parseIcs(text, excluded, now - 120 * 864e5, now + 240 * 864e5);
  calCache = { at: now, url: env.CALENDAR_ICS_URL, events };
  return { events };
}

// ---------- Routes ----------
export async function onRequest(context) {
  try { return await handle(context); }
  catch (e) {
    const msg = String((e && e.message) || e);
    if (msg.startsWith("mail_")) return json({ error: "mail_failed", detail: msg.slice(0, 300) }, 502);
    return json({ error: "server", detail: msg.slice(0, 300) }, 500);
  }
}

async function handle({ request, env, params }) {
  if (!env.DB) return json({ error: "no_database" }, 500);
  const route = (params.path || []).join("/");
  const method = request.method;
  const site = new URL(request.url).origin;
  if (method !== "GET") {
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: "bad_origin" }, 403);
    if (!(request.headers.get("content-type") || "").includes("application/json")) return json({ error: "json_required" }, 415);
  }
  const userCount = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first()).n;

  if (route === "health" && method === "GET") {
    const r = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    const tables = (r.results || []).map(x => x.name);
    const missing = ["users", "sessions", "tokens", "coverage", "prestations", "event_flags", "settings"].filter(t => !tables.includes(t));
    let calendar = "missing", count = 0;
    if (env.CALENDAR_ICS_URL) { const c = await loadEvents(env); calendar = c.error || "ok"; count = c.events.length; }
    const mail = env.MAIL_LOG === "1" ? "log" : (env.RESEND_API_KEY && env.MAIL_FROM ? "ok" : "missing");
    return json({ database: "ok", missing, setupEmail: env.SETUP_EMAIL ? "ok" : "missing", calendar, events: count, mail,
      ready: !missing.length && calendar === "ok" && mail !== "missing" });
  }

  if (route === "status" && method === "GET") return json({ needsSetup: (await userCount()) === 0 });

  if (route === "setup" && method === "POST") {
    if ((await userCount()) > 0) return json({ error: "already_setup" }, 409);
    const { email, name, password } = await body(request);
    const mail = String(email || "").trim().toLowerCase();
    if (!env.SETUP_EMAIL) return json({ error: "no_setup_email" }, 403);
    if (mail !== env.SETUP_EMAIL.trim().toLowerCase()) return json({ error: "not_setup_email" }, 403);
    if (!cleanName(name)) return json({ error: "bad_name" }, 400);
    if (!validPassword(password)) return json({ error: "weak_password" }, 400);
    const salt = randomHex(16);
    const res = await env.DB.prepare("INSERT INTO users (email, name, pw_hash, salt, role, created_at) VALUES (?, ?, ?, ?, 'admin', ?)")
      .bind(mail, cleanName(name), await hashPassword(password, salt), salt, Date.now()).run();
    const u = { id: res.meta.last_row_id, email: mail, name: cleanName(name), role: "admin" };
    return json(me(u), 201, { "set-cookie": await openSession(env, u.id) });
  }

  if (route === "me" && method === "GET") {
    const u = await currentUser(env, request);
    return u ? json(me(u)) : json({ error: "signed_out" }, 401);
  }
  if (route === "me" && method === "PUT") {
    const u = await currentUser(env, request);
    if (!u) return json({ error: "signed_out" }, 401);
    const name = cleanName((await body(request)).name);
    if (!name) return json({ error: "bad_name" }, 400);
    await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(name, u.id).run();
    return json({ ...me(u), name });
  }

  if (route === "login" && method === "POST") {
    const { email, password } = await body(request);
    const mail = String(email || "").trim().toLowerCase();
    const row = await env.DB.prepare("SELECT id, email, name, role, pw_hash, salt FROM users WHERE email = ?").bind(mail).first();
    const ok = await checkPassword(String(password || ""), row ? row.salt : "0000000000000000", row ? row.pw_hash : "");
    if (!row || !ok) return json({ error: "bad_credentials" }, 401);
    return json(me(row), 200, { "set-cookie": await openSession(env, row.id) });
  }
  if (route === "logout" && method === "POST") {
    const token = readCookie(request, COOKIE);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  }

  if (route === "forgot" && method === "POST") {
    const mail = String((await body(request)).email || "").trim().toLowerCase();
    const row = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(mail).first();
    if (row) {
      const last = await env.DB.prepare("SELECT created_at FROM tokens WHERE kind = 'reset' AND user_id = ?").bind(row.id).first();
      if (!last || Date.now() - last.created_at > 60e3) {
        const token = await newToken(env, { kind: "reset", userId: row.id, ms: RESET_MINUTES * 6e4 });
        await sendMail(env, mail, "reset", `${site}/?reset=${token}`);
      }
    }
    return json({ ok: true }); // même réponse dans tous les cas
  }
  if (route === "reset" && method === "POST") {
    const { token, password } = await body(request);
    if (!validPassword(password)) return json({ error: "weak_password" }, 400);
    const t = await findToken(env, token, "reset");
    if (!t) return json({ error: "bad_token" }, 400);
    const salt = randomHex(16);
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET pw_hash = ?, salt = ? WHERE id = ?").bind(await hashPassword(password, salt), salt, t.user_id),
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(t.user_id),
      env.DB.prepare("DELETE FROM tokens WHERE kind = 'reset' AND user_id = ?").bind(t.user_id),
    ]);
    const u = await env.DB.prepare("SELECT id, email, name, role FROM users WHERE id = ?").bind(t.user_id).first();
    return json(me(u), 200, { "set-cookie": await openSession(env, u.id) });
  }

  // Invitation : lecture puis acceptation.
  if (route === "invite" && method === "GET") {
    const t = await findToken(env, new URL(request.url).searchParams.get("token"), "invite");
    return t ? json({ email: t.email }) : json({ error: "bad_token" }, 400);
  }
  if (route === "accept" && method === "POST") {
    const { token, name, password } = await body(request);
    const t = await findToken(env, token, "invite");
    if (!t) return json({ error: "bad_token" }, 400);
    if (!cleanName(name)) return json({ error: "bad_name" }, 400);
    if (!validPassword(password)) return json({ error: "weak_password" }, 400);
    if (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(t.email).first()) return json({ error: "email_taken" }, 409);
    const salt = randomHex(16);
    const res = await env.DB.prepare("INSERT INTO users (email, name, pw_hash, salt, role, created_at) VALUES (?, ?, ?, ?, 'member', ?)")
      .bind(t.email, cleanName(name), await hashPassword(password, salt), salt, Date.now()).run();
    await env.DB.prepare("DELETE FROM tokens WHERE kind = 'invite' AND email = ?").bind(t.email).run();
    const u = { id: res.meta.last_row_id, email: t.email, name: cleanName(name), role: "member" };
    return json(me(u), 201, { "set-cookie": await openSession(env, u.id) });
  }

  // Consultation du planning : « public/events » est ouverte à tous (lecture seule, sans compte).
  if (route === "public/events" && method === "GET") return json(await planning(env, null));

  // ----- À partir d'ici : membres connectés -----
  const user = await currentUser(env, request);
  if (!user) return json({ error: "signed_out" }, 401);

  if (route === "events" && method === "GET") return json(await planning(env, user));

  if (route === "coverage") {
    const b = await body(request);
    const id = String(b.event_id || "").slice(0, 300);
    if (!id) return json({ error: "bad_event" }, 400);
    if (method === "POST") {
      const { events } = await loadEvents(env);
      const ev = events.find(e => e.id === id);
      if (!ev || (await hiddenIds(env)).has(id)) return json({ error: "bad_event" }, 404);
      await env.DB.prepare("INSERT OR IGNORE INTO coverage (event_id, user_id, status, link, title, start, updated_at) VALUES (?, ?, 'shooting', '', ?, ?, ?)")
        .bind(id, user.id, ev.title.slice(0, 200), ev.start, Date.now()).run();
      return json({ ok: true });
    }
    if (method === "PUT") {
      if (!STATUSES.includes(b.status)) return json({ error: "bad_status" }, 400);
      const link = String(b.link || "").trim();
      if (link && (!/^https:\/\/\S+$/.test(link) || link.length > 500)) return json({ error: "bad_link" }, 400);
      const r = await env.DB.prepare("UPDATE coverage SET status = ?, link = ?, updated_at = ? WHERE event_id = ? AND user_id = ?").bind(b.status, link, Date.now(), id, user.id).run();
      return r.meta.changes ? json({ ok: true }) : json({ error: "not_joined" }, 404);
    }
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM coverage WHERE event_id = ? AND user_id = ?").bind(id, user.id).run();
      return json({ ok: true });
    }
  }

  if (route === "account" && method === "DELETE") {
    if (user.role === "admin" && (await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").first()).n <= 1)
      return json({ error: "last_admin" }, 409);
    await removeUser(env, user.id);
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  }

  if (route === "export" && method === "GET") {
    const cov = (await env.DB.prepare("SELECT event_id, title, start, status, link, updated_at FROM coverage WHERE user_id = ?").bind(user.id).all()).results || [];
    return json({ email: user.email, name: user.name, role: user.role, coverage: cov }, 200, { "content-disposition": 'attachment; filename="mes-donnees-miprod.json"' });
  }

  // ----- Administration -----
  if (route.startsWith("admin/")) {
    if (user.role !== "admin") return json({ error: "forbidden" }, 403);
    const b = method === "GET" ? {} : await body(request);
    if (route === "admin/members" && method === "GET") {
      const users = (await env.DB.prepare("SELECT u.id, u.email, u.name, u.role, u.created_at, (SELECT COUNT(*) FROM coverage c WHERE c.user_id = u.id) AS events FROM users u ORDER BY u.name").all()).results || [];
      const invites = (await env.DB.prepare("SELECT email, expires_at, created_at FROM tokens WHERE kind = 'invite' AND expires_at > ? ORDER BY created_at DESC").bind(Date.now()).all()).results || [];
      return json({ users, invites, mail: mailReady(env) ? "ok" : "missing" });
    }
    if (route === "admin/prestations" && method === "GET") {
      const cfg = await settings(env);
      return json({ prestations: await prestaList(env), recipient: cfg.recipient });
    }
    if (route === "admin/prestations" && method === "POST") {
      await settings(env);
      const label = String(b.label || "").trim().slice(0, 80), keywords = cleanKeywords(b.keywords), months = parseMonths(b.months), kind = KINDS.includes(b.kind) ? b.kind : "photo";
      if (b.delete && b.id) { await env.DB.prepare("DELETE FROM prestations WHERE id = ?").bind(+b.id).run(); return json({ ok: true }); }
      if (!label || !keywords) return json({ error: "bad_presta" }, 400);
      if (b.id) await env.DB.prepare("UPDATE prestations SET label = ?, keywords = ?, months = ?, kind = ? WHERE id = ?").bind(label, keywords, months, kind, +b.id).run();
      else await env.DB.prepare("INSERT INTO prestations (label, keywords, months, kind, position) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM prestations))").bind(label, keywords, months, kind).run();
      return json({ ok: true, months });
    }
    if (route === "admin/settings" && method === "POST") {
      const r = String(b.recipient || "").replace(/\s+/g, " ").trim().slice(0, 60);
      if (!r) return json({ error: "bad_name" }, 400);
      await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('recipient', ?)").bind(r).run();
      return json({ ok: true, recipient: r });
    }
    // Réglage d'un évènement : prestation forcée (1), retirée (0) ou automatique (null) ; contenu envoyé ou non.
    if (route === "admin/flag" && method === "POST") {
      const id = String(b.event_id || "").slice(0, 300);
      if (!id) return json({ error: "bad_event" }, 400);
      const { events } = await loadEvents(env);
      const ev = events.find(e => e.id === id) || await env.DB.prepare("SELECT title, start FROM coverage WHERE event_id = ?").bind(id).first() || await env.DB.prepare("SELECT title, start FROM event_flags WHERE event_id = ?").bind(id).first();
      if (!ev) return json({ error: "bad_event" }, 404);
      const cur = await env.DB.prepare("SELECT presta, sent_at, sent_by FROM event_flags WHERE event_id = ?").bind(id).first() || { presta: null, sent_at: null, sent_by: null };
      const presta = "presta" in b ? (b.presta === null ? null : b.presta ? 1 : 0) : cur.presta;
      const sentAt = "sent" in b ? (b.sent ? Date.now() : null) : cur.sent_at, sentBy = "sent" in b ? (b.sent ? user.id : null) : cur.sent_by;
      await env.DB.prepare("INSERT OR REPLACE INTO event_flags (event_id, presta, sent_at, sent_by, title, start) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(id, presta, sentAt, sentBy, String(ev.title).slice(0, 200), ev.start).run();
      return json({ ok: true });
    }
    // Retirer un évènement du site (hide: true) ou le rétablir (hide: false). Le calendrier n'est pas modifié,
    // et les inscriptions des membres sont conservées : elles réapparaissent si l'évènement est rétabli.
    if (route === "admin/hide" && method === "POST") {
      const id = String(b.event_id || "").slice(0, 300);
      if (!id) return json({ error: "bad_event" }, 400);
      await hiddenIds(env);
      if (b.hide === false) {
        await env.DB.prepare("DELETE FROM hidden_events WHERE event_id = ?").bind(id).run();
        return json({ ok: true });
      }
      const { events } = await loadEvents(env);
      const ev = events.find(e => e.id === id) || await env.DB.prepare("SELECT title, start FROM coverage WHERE event_id = ?").bind(id).first() || await env.DB.prepare("SELECT title, start FROM event_flags WHERE event_id = ?").bind(id).first();
      if (!ev) return json({ error: "bad_event" }, 404);
      await env.DB.prepare("INSERT OR REPLACE INTO hidden_events (event_id, title, start, hidden_by, hidden_at) VALUES (?, ?, ?, ?, ?)")
        .bind(id, String(ev.title).slice(0, 200), ev.start, user.id, Date.now()).run();
      return json({ ok: true });
    }
    if (route === "admin/hidden" && method === "GET") {
      await hiddenIds(env);
      const rows = (await env.DB.prepare("SELECT h.event_id, h.title, h.start, h.hidden_at, u.name AS hidden_by FROM hidden_events h LEFT JOIN users u ON u.id = h.hidden_by ORDER BY h.start DESC").all()).results || [];
      return json({ hidden: rows });
    }
    if (route === "admin/invite" && method === "POST") {
      const mail = String(b.email || "").trim().toLowerCase();
      if (!validEmail(mail)) return json({ error: "bad_email" }, 400);
      if (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(mail).first()) return json({ error: "email_taken" }, 409);
      const token = await newToken(env, { kind: "invite", email: mail, by: user.id, ms: INVITE_DAYS * 864e5 });
      const link = `${site}/?invite=${token}`;
      let mailed = false, mailError = null;
      if (b.send !== false && mailReady(env)) { try { await sendMail(env, mail, "invite", link); mailed = true; } catch (e) { mailError = String(e.message || e).slice(0, 200); } }
      return json({ link, mailed, mailError });
    }
    if (route === "admin/revoke" && method === "POST") {
      await env.DB.prepare("DELETE FROM tokens WHERE kind = 'invite' AND email = ?").bind(String(b.email || "").toLowerCase()).run();
      return json({ ok: true });
    }
    if (route === "admin/role" && method === "POST") {
      if (!["admin", "member"].includes(b.role)) return json({ error: "bad_role" }, 400);
      if (+b.id === user.id && b.role !== "admin") return json({ error: "self" }, 409);
      await env.DB.prepare("UPDATE users SET role = ? WHERE id = ?").bind(b.role, +b.id).run();
      return json({ ok: true });
    }
    if (route === "admin/remove" && method === "POST") {
      if (+b.id === user.id) return json({ error: "self" }, 409);
      await removeUser(env, +b.id);
      return json({ ok: true });
    }
  }

  return json({ error: "not_found" }, 404);
}

// Planning (évènements + équipes). user = null pour un visiteur sans compte : il voit les évènements,
// les noms des membres qui les couvrent et leur étape, mais pas les liens vers les fichiers.
async function planning(env, user) {
    const hidden = await hiddenIds(env);
    const { events: all, error } = await loadEvents(env);
    const events = all.filter(e => !hidden.has(e.id));
    const cov = (await env.DB.prepare("SELECT c.event_id, c.user_id, c.status, c.link, c.title, c.start, c.updated_at, u.name FROM coverage c JOIN users u ON u.id = c.user_id").all()).results || [];
    const byEvent = new Map();
    for (const c of cov) { if (!byEvent.has(c.event_id)) byEvent.set(c.event_id, []); byEvent.get(c.event_id).push({ user_id: c.user_id, name: c.name, status: c.status, link: user ? c.link || "" : "", updated_at: user ? c.updated_at : null, me: !!user && c.user_id === user.id }); }
    const cfg = await settings(env), prestas = await prestaList(env);
    const flags = new Map((((await env.DB.prepare("SELECT f.event_id, f.presta, f.sent_at, u.name AS sent_by FROM event_flags f LEFT JOIN users u ON u.id = f.sent_by").all()).results) || []).map(f => [f.event_id, f]));
    const decorate = e => {
      const f = flags.get(e.id), auto = matchPresta(prestas, e.title, e.start);
      const on = f && f.presta !== null ? !!f.presta : !!auto;
      return { ...e, presta: on ? { label: auto ? auto.label : "Prestation", kind: auto ? auto.kind : "photo", auto: !(f && f.presta !== null) } : null,
        prestaAuto: auto ? auto.label : null, sent: f && f.sent_at ? { at: f.sent_at, by: user ? f.sent_by || "" : "" } : null };
    };
    const ids = new Set(events.map(e => e.id));
    const list = events.map(e => decorate({ ...e, team: byEvent.get(e.id) || [] }));
    // Évènements suivis mais sortis du calendrier ou de la fenêtre : on garde leur fiche.
    for (const [id, team] of byEvent) if (!ids.has(id) && !hidden.has(id)) { const c = cov.find(x => x.event_id === id); list.push(decorate({ id, title: c.title, start: c.start, end: null, allDay: false, location: "", description: "", archived: true, team })); }
    list.sort((a, b) => a.start.localeCompare(b.start));
    return { events: list, recipient: cfg.recipient, calendarError: error || null, now: new Date().toISOString(), guest: !user };
}

async function removeUser(env, id) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id),
    env.DB.prepare("DELETE FROM tokens WHERE user_id = ? OR invited_by = ?").bind(id, id),
    env.DB.prepare("DELETE FROM coverage WHERE user_id = ?").bind(id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id),
  ]);
}

