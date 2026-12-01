// Trackify Sender Desktop — main process (v1.3).
// Security: the window has no Node access (contextIsolation + sandbox) and can only call the
// validated actions below via preload.js. The Trackify token and SMTP passwords are encrypted
// with the OS keychain (safeStorage) and never sent to the window. Activation is bound to this
// computer (hashed machine id), so a key or token can't be reused on another computer.
const { app, BrowserWindow, ipcMain, safeStorage, shell, dialog, Menu, Tray, Notification, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const dns = require('node:dns').promises;
const { execFile } = require('node:child_process');
const nodemailer = require('nodemailer');
const { autoUpdater } = require('electron-updater');
const replies = require('./replies');
const ICON = path.join(__dirname, 'assets', 'icon.png');

const API = 'https://snzkdduemsvzefpjsxnq.supabase.co/functions/v1/desktop-api';
const SITE = 'https://trackify.email';
let win = null;
if (!app.requestSingleInstanceLock()) app.quit();

// ------------------------------------------------------------------ storage
const dataFile = () => path.join(app.getPath('userData'), 'trackify-sender.json');
let store = { token_enc: null, me: null, mailboxes: [], lists: [], templates: [], campaigns: [], log: [], replies: [], spamtests: [], dns: {} };
const load = () => { try { store = { ...store, ...JSON.parse(fs.readFileSync(dataFile(), 'utf8')) }; } catch { /* first run */ } };
let saveTimer = null;
const saveNow = () => { fs.mkdirSync(path.dirname(dataFile()), { recursive: true }); fs.writeFileSync(dataFile(), JSON.stringify(store), { mode: 0o600 }); };
const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 400); };
const enc = (s) => {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this computer.');
  return safeStorage.encryptString(String(s)).toString('base64');
};
const dec = (b) => (b ? safeStorage.decryptString(Buffer.from(b, 'base64')) : null);
const token = () => { try { return dec(store.token_enc); } catch { return null; } };
const uid = () => crypto.randomUUID();
const str = (v, max = 500) => String(v ?? '').slice(0, max);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send('event', { channel, payload }); };
const log = (entry) => { const e = { at: new Date().toISOString(), ...entry }; store.log = [e, ...(store.log || [])].slice(0, 1000); save(); send('log', e); };

// ------------------------------------------------------------------ this computer's id
let machineId = null;
const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { timeout: 5000, windowsHide: true }, (e, out) => res(e ? '' : String(out))));
async function getMachineId() {
  if (machineId) return machineId;
  let raw = '';
  if (process.platform === 'win32') raw = (await run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'])).match(/MachineGuid\s+REG_SZ\s+([\w-]+)/i)?.[1] || '';
  else if (process.platform === 'darwin') raw = (await run('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])).match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1] || '';
  else { try { raw = fs.readFileSync('/etc/machine-id', 'utf8').trim(); } catch { /* none */ } }
  if (!raw) { store.fallback_id = store.fallback_id || uid(); save(); raw = store.fallback_id; }
  machineId = crypto.createHash('sha256').update(`trackify-sender:${raw}`).digest('hex');
  return machineId;
}

// ------------------------------------------------------------------ Trackify API
async function api(action, payload = {}, auth = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) {
    const t = token(); if (!t) throw new Error('not_activated');
    headers.Authorization = `Bearer ${t}`; headers['X-Trackify-Machine'] = await getMachineId();
  }
  const res = await fetch(API, { method: 'POST', headers, body: JSON.stringify({ action, ...payload }) });
  const data = await res.json().catch(() => ({}));
  if (auth && res.status === 401) { store.token_enc = null; store.me = null; save(); send('auth', { activated: false, reason: 'This computer was deactivated. Enter your activation key again.' }); throw new Error('This computer was deactivated.'); }
  if (!res.ok || data.error) { const err = new Error(data.message || data.error || `Trackify error ${res.status}`); err.code = data.error; err.status = res.status; throw err; }
  return data;
}

// ------------------------------------------------------------------ plan limits
// Same as the cloud Sender (daily emails + mailboxes) unless the Gold key is active.
// The daily limit is enforced by Trackify (unsubscribe links are issued per recipient).
const limits = () => store.me?.limits || null;
const isGold = () => !!limits()?.gold;
const mailboxCap = () => (isGold() || !limits() ? Infinity : Math.max(1, limits().mailboxes || 1));

// ------------------------------------------------------------------ helpers
// Any port. security: "ssl" (implicit TLS, usually 465) | "starttls" (required, 587/25/2525)
// | "auto" (STARTTLS if the server offers it) | "none" (plain — only for local/test servers).
const SECURITY = ['ssl', 'starttls', 'auto', 'none'];
const secOf = (m) => (SECURITY.includes(m.security) ? m.security : (m.secure ? 'ssl' : 'starttls'));
const transport = (m) => {
  const s = secOf(m);
  return nodemailer.createTransport({
    host: m.host, port: Number(m.port), secure: s === 'ssl', requireTLS: s === 'starttls', ignoreTLS: s === 'none',
    auth: { user: m.user, pass: dec(m.pass_enc) }, tls: { minVersion: 'TLSv1.2', servername: m.host },
    connectionTimeout: 20000, greetingTimeout: 15000, socketTimeout: 60000, pool: false,
  });
};
// Warm-up: start low and add a few emails per day, up to the mailbox's max per day.
const warmDay = (m) => (m.warmup?.on && m.warmup.started_at ? Math.floor((Date.now() - Date.parse(m.warmup.started_at)) / 864e5) + 1 : 0);
const dayCap = (m) => (m.warmup?.on ? Math.min(m.perDay, m.warmup.start + m.warmup.step * (warmDay(m) - 1)) : m.perDay);
const boxOpen = (m) => !m.hours?.on || inWindow({ days: m.hours.days, from: m.hours.from, to: m.hours.to });
// IMAP server for reply detection, guessed from the SMTP host (user can change it).
const IMAP_GUESS = { 'smtp.gmail.com': 'imap.gmail.com', 'smtp.office365.com': 'outlook.office365.com', 'smtp-mail.outlook.com': 'outlook.office365.com',
  'smtp.hostinger.com': 'imap.hostinger.com', 'smtp.zoho.com': 'imap.zoho.com', 'smtp.zoho.eu': 'imap.zoho.eu', 'smtp.mail.yahoo.com': 'imap.mail.yahoo.com', 'smtp.ionos.com': 'imap.ionos.com' };
const guessImap = (host) => IMAP_GUESS[String(host).toLowerCase()] || (/^smtp\./i.test(host) && !/brevo|sendgrid|mailgun|amazonaws|postmark|sparkpost|mailjet/i.test(host) ? String(host).replace(/^smtp\./i, 'imap.') : '');
const usable = (m) => !m.error && !m.blocked;
const publicMailbox = (m) => ({ id: m.id, label: m.label, host: m.host, port: m.port, security: secOf(m), user: m.user, fromName: m.fromName, fromEmail: m.fromEmail, perHour: m.perHour, perDay: m.perDay,
  imap: { on: !!m.imap?.on, host: m.imap?.host || guessImap(m.host), port: m.imap?.port || 993, user: m.imap?.user || '', ownPass: !!m.imap?.pass_enc, lastCheck: m.imap?.lastCheck || null, error: m.imap?.error || null },
  error: m.error || null, blocked: m.blocked || null,
  hours: m.hours || { on: false, from: 8, to: 18, days: [1, 2, 3, 4, 5] }, warmup: m.warmup || { on: false, start: 10, step: 5 }, weight: m.weight || 1,
  warmDay: warmDay(m), dayCap: dayCap(m), open: boxOpen(m),
  sentToday: (m.sent || []).filter((t) => Date.now() - t < 864e5).length, sentHour: (m.sent || []).filter((t) => Date.now() - t < 36e5).length });
function personalize(tpl, c, unsubUrl) {
  const first = (c.name || '').trim().split(/\s+/)[0] || '';
  return String(tpl)
    .replace(/\{\{\s*unsubscribe(_url)?\s*\}\}/gi, unsubUrl || '#')
    .replace(/\{\{\s*email\s*\}\}/gi, esc(c.email))
    .replace(/\{\{\s*first_name\s*\}\}/gi, esc(first))
    .replace(/\{\{\s*name\s*\}\}/gi, esc(c.name || ''))
    .replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_m, k) => (c.fields && c.fields[k] != null ? esc(c.fields[k]) : ''));
}
const toText = (html) => html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h\d|li)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n{3,}/g, '\n\n').trim();
function inWindow(s) {
  if (!s) return true;
  let tz = s.tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { tz = 'UTC'; }
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(new Date());
  const wd = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.find((p) => p.type === 'weekday')?.value] || 1;
  const hr = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
  return (s.days || [1, 2, 3, 4, 5]).includes(wd) && hr >= (s.from ?? 8) && hr < (s.to ?? 18);
}
const ROLE = /^(info|admin|support|sales|contact|hello|office|noreply|no-reply|postmaster|abuse|webmaster|billing|careers|jobs|marketing|team)@/i;

// ------------------------------------------------------------------ list cleaning
const mxCache = new Map();
async function hasMx(domain) {
  if (mxCache.has(domain)) return mxCache.get(domain);
  let ok = false;
  try { ok = (await dns.resolveMx(domain)).length > 0; } catch { try { ok = (await dns.resolve4(domain)).length > 0; } catch { ok = false; } }
  mxCache.set(domain, ok); return ok;
}
async function cleanContacts(contacts, { removeRole = true, checkMx = true } = {}) {
  const report = { input: contacts.length, invalid: 0, duplicates: 0, role: 0, no_mx: 0, suppressed: 0, kept: 0 };
  const seen = new Set(); const out = [];
  let suppressed = new Set();
  try { suppressed = new Set((await api('suppressions')).emails); } catch { /* offline: skip */ }
  for (const c of contacts) {
    const email = str(c.email, 254).trim().toLowerCase();
    if (!EMAIL_RE.test(email)) { report.invalid++; continue; }
    if (seen.has(email)) { report.duplicates++; continue; }
    seen.add(email);
    if (removeRole && ROLE.test(email)) { report.role++; continue; }
    if (suppressed.has(email)) { report.suppressed++; continue; }
    out.push({ email, name: str(c.name, 120), fields: typeof c.fields === 'object' && c.fields ? c.fields : {} });
  }
  if (checkMx) {
    const domains = [...new Set(out.map((c) => c.email.split('@')[1]))];
    for (let i = 0; i < domains.length; i += 15) await Promise.all(domains.slice(i, i + 15).map(hasMx));
    const before = out.length;
    const kept = out.filter((c) => mxCache.get(c.email.split('@')[1]) !== false);
    report.no_mx = before - kept.length;
    report.kept = kept.length;
    return { contacts: kept, report };
  }
  report.kept = out.length;
  return { contacts: out, report };
}

// ------------------------------------------------------------------ engine
const eng = { busy: false, engagement: new Map(), lastSend: new Map(), dailyWait: 0 };
const nextUtcMidnight = () => { const d = new Date(); d.setUTCHours(24, 0, 30, 0); return d.getTime(); };
const ROTATIONS = ['round_robin', 'random', 'weighted', 'fill_first'];
const campSummary = (c) => {
  const n = (s) => c.recipients.filter((r) => r.status === s).length;
  const sent = c.recipients.reduce((t, r) => t + (r.history || []).filter((h) => h.ok).length, 0);
  return { id: c.id, name: c.name, status: c.status, created_at: c.created_at, started_at: c.started_at, steps: c.steps.length, list_name: c.list_name, tracker_id: c.tracker_id,
    total: c.recipients.length, active: n('active'), done: n('done'), bounced: n('bounced'), failed: n('failed'), skipped: n('skipped'), replied: n('replied'), unsubscribed: n('unsubscribed'), sent, pause_reason: c.pause_reason || null,
    ab: c.steps[0]?.subjectB ? true : false, schedule: c.schedule, mailbox_ids: c.mailbox_ids, rotation: c.rotation || 'round_robin' };
};
async function engagement(c) {
  const cached = eng.engagement.get(c.id);
  if (cached && Date.now() - cached.at < 10 * 60e3) return cached;
  const r = await api('engagement', { tracker_id: c.tracker_id });
  const e = { at: Date.now(), opened: new Set(r.opened), clicked: new Set(r.clicked) };
  eng.engagement.set(c.id, e); return e;
}
function pickMailbox(c, rec) {
  const now = Date.now();
  // Plan limit: only the first N mailboxes of the account can send (all of them with Gold).
  const allowed = new Set(store.mailboxes.slice(0, mailboxCap()).map((m) => m.id));
  const boxes = store.mailboxes.filter((m) => c.mailbox_ids.includes(m.id) && allowed.has(m.id) && usable(m));
  const hasRoom = (m) => { m.sent = (m.sent || []).filter((t) => now - t < 864e5); return boxOpen(m) && m.sent.filter((t) => now - t < 36e5).length < m.perHour && m.sent.length < dayCap(m); };
  if (rec.mailbox_id) { const same = boxes.find((m) => m.id === rec.mailbox_id); if (same) return hasRoom(same) ? same : null; } // follow-ups stay in the same thread/mailbox
  const ready = boxes.filter(hasRoom);
  if (!ready.length) return null;
  const mode = c.rotation || 'round_robin';
  if (mode === 'random') return ready[Math.floor(Math.random() * ready.length)];
  if (mode === 'fill_first') return ready[0]; // use mailbox 1 until its limit, then the next
  if (mode === 'weighted') { // more emails from mailboxes with a higher weight
    let r = Math.random() * ready.reduce((t, m) => t + (m.weight || 1), 0);
    for (const m of ready) { r -= m.weight || 1; if (r <= 0) return m; }
    return ready[ready.length - 1];
  }
  for (let i = 0; i < boxes.length; i++) { const m = boxes[(c.rr + i) % boxes.length]; if (ready.includes(m)) { c.rr = (c.rr + i + 1) % boxes.length; return m; } }
  return null;
}
async function prepare(c) {
  if (c.tracker_id) return;
  const t = await api('campaign', { name: c.name });
  c.tracker_id = t.tracker_id; c.pixel_base = t.pixel_base;
  const urls = [...new Set(c.steps.flatMap((s) => [...String(s.html).matchAll(/href="(https?:\/\/[^"]+)"/gi)].map((x) => x[1])).filter((u) => !/\{\{/.test(u)))];
  c.links = {};
  if (urls.length) { const { links } = await api('links', { tracker_id: c.tracker_id, urls }); links.forEach((l) => { c.links[l.url] = l.tracked; }); }
  save();
}
async function sendOne(c, rec) {
  const step = c.steps[rec.step];
  // follow-up condition
  if (rec.step > 0 && step.condition && step.condition !== 'always') {
    const e = await engagement(c);
    const opened = e.opened.has(rec.email); const clicked = e.clicked.has(rec.email);
    const skip = (step.condition === 'not_opened' && opened) || (step.condition === 'not_clicked' && clicked) || (step.condition === 'opened' && !opened);
    if (skip) { rec.history.push({ step: rec.step, at: new Date().toISOString(), ok: false, skipped: true, note: `condition "${step.condition}" not met` }); return advance(c, rec); }
  }
  const box = pickMailbox(c, rec);
  if (!box) return 'wait';
  if (!rec.unsub) {
    // Small batches: each new recipient counts toward today's plan limit when its link is issued.
    const batch = [rec, ...c.recipients.filter((r) => r !== rec && !r.unsub && r.status === 'active')].slice(0, isGold() ? 200 : 20);
    let tokens;
    try { ({ tokens } = await api('unsub_tokens', { emails: batch.map((r) => r.email), campaign: c.name, from: box.fromEmail })); }
    catch (e) {
      if (e.code === 'daily_limit') {
        eng.dailyWait = nextUtcMidnight();
        if (store.me?.limits) store.me.limits.used_today = store.me.limits.daily;
        log({ kind: 'wait', campaign: c.name, text: `${e.message} Resumes automatically at ${new Date(eng.dailyWait).toLocaleTimeString()}.` });
        send('limits', limits());
        return 'wait';
      }
      if (e.code === 'mailbox_limit') {
        box.blocked = e.message; save();
        log({ kind: 'error', campaign: c.name, via: box.label, text: e.message });
        return 'wait';
      }
      throw e;
    }
    batch.forEach((r) => { if (tokens[r.email]) r.unsub = tokens[r.email]; });
    if (store.me?.limits) { store.me.limits.used_today += Object.keys(tokens).length; send('limits', limits()); }
    if (!rec.unsub) { rec.status = 'skipped'; rec.error = 'invalid address'; return 'next'; }
  }
  const variantB = rec.step === 0 && step.subjectB && rec.variant === 'B';
  let subject = personalize(variantB ? step.subjectB : step.subject, rec, rec.unsub).replace(/&amp;/g, '&');
  if (rec.step > 0 && !step.subject.trim()) subject = rec.thread_subject ? `Re: ${rec.thread_subject}` : subject;
  let html = personalize(step.html, rec, rec.unsub);
  for (const [orig, tracked] of Object.entries(c.links || {})) html = html.split(`href="${orig}"`).join(`href="${tracked}?e=${encodeURIComponent(rec.email)}"`);
  html += `<div style="margin-top:24px;font-size:12px;color:#888">${esc(c.address)} · <a href="${rec.unsub}">Unsubscribe</a></div>`;
  html += `<img src="${c.pixel_base}?e=${encodeURIComponent(rec.email)}" width="1" height="1" alt="" style="width:1px;height:1px;border:0">`;
  const mail = {
    from: { name: box.fromName || '', address: box.fromEmail }, to: rec.email, subject, html, text: toText(html),
    headers: { 'List-Unsubscribe': `<${rec.unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
  if (rec.message_id) { mail.inReplyTo = rec.message_id; mail.references = [rec.message_id]; }
  if (rec.step === 0 && c.attachments?.length) mail.attachments = c.attachments.filter((a) => fs.existsSync(a.path)).map((a) => ({ filename: a.name, path: a.path }));
  const t = transport(box);
  try {
    const info = await t.sendMail(mail);
    box.sent = [...(box.sent || []), Date.now()];
    rec.mailbox_id = box.id;
    if (rec.step === 0) { rec.message_id = info.messageId; rec.thread_subject = subject; }
    rec.msg_ids = [...(rec.msg_ids || []), info.messageId].filter(Boolean).slice(-10);
    rec.history.push({ step: rec.step, at: new Date().toISOString(), ok: true, via: box.label, variant: rec.step === 0 ? rec.variant : undefined });
    log({ kind: 'sent', campaign: c.name, email: rec.email, via: box.label, step: rec.step + 1 });
    return advance(c, rec);
  } catch (e) {
    const code = Number(e.responseCode || 0); const msg = str(e.response || e.message, 220);
    if (code >= 500 && /recipient|mailbox|user|address|not exist|unknown|5\.1\./i.test(msg)) {
      rec.status = 'bounced'; rec.error = msg; api('suppress', { emails: [rec.email], reason: 'bounce' }).catch(() => {});
      log({ kind: 'bounce', campaign: c.name, email: rec.email, via: box.label, text: msg }); return 'next';
    }
    if (code === 535 || /auth|login|credentials/i.test(msg)) {
      box.error = `Login failed: ${msg.slice(0, 120)}`; save();
      log({ kind: 'error', campaign: c.name, via: box.label, text: `Login failed for ${box.label} — this mailbox is paused until you re-save its password. Other mailboxes keep sending.` });
      if (!store.mailboxes.some((m) => c.mailbox_ids.includes(m.id) && usable(m))) { c.status = 'paused'; c.pause_reason = 'login'; }
      return 'next';
    }
    rec.tries = (rec.tries || 0) + 1;
    if (rec.tries >= 3) { rec.status = 'failed'; rec.error = msg; } else rec.next_at = Date.now() + 15 * 60e3;
    log({ kind: 'error', campaign: c.name, email: rec.email, via: box.label, text: msg }); return 'next';
  } finally { t.close(); }
}
function advance(c, rec) {
  rec.step += 1; rec.tries = 0;
  if (rec.step >= c.steps.length) { rec.status = 'done'; return 'next'; }
  rec.next_at = Date.now() + Math.max(0, Number(c.steps[rec.step].delayDays || 0)) * 864e5;
  return 'next';
}
async function tick() {
  if (eng.busy || !token()) return;
  eng.busy = true;
  try {
    for (const c of store.campaigns) {
      if (c.status === 'scheduled' && c.schedule?.startAt && Date.parse(c.schedule.startAt) <= Date.now()) { c.status = 'running'; c.started_at = new Date().toISOString(); log({ kind: 'info', campaign: c.name, text: 'Scheduled campaign started' }); }
      if (c.status !== 'running') continue;
      if (!inWindow(c.schedule)) continue;
      if (eng.dailyWait > Date.now()) continue; // plan's daily limit reached: wait for tomorrow (UTC)
      const gap = (Math.max(2, c.delayMin) + Math.random() * Math.max(0, c.delayMax - c.delayMin)) * 1000;
      if (Date.now() - (eng.lastSend.get(c.id) || 0) < gap) continue;
      try { await prepare(c); } catch (e) { log({ kind: 'error', campaign: c.name, text: e.message }); c.status = 'paused'; continue; }
      const rec = c.recipients.find((r) => r.status === 'active' && (r.next_at || 0) <= Date.now());
      if (!rec) {
        if (!c.recipients.some((r) => r.status === 'active')) { c.status = 'done'; log({ kind: 'info', campaign: c.name, text: 'Campaign finished' }); }
        continue;
      }
      const r = await sendOne(c, rec).catch((e) => { log({ kind: 'error', campaign: c.name, text: e.message }); return 'next'; });
      if (r === 'wait') { if (eng.dailyWait <= Date.now() && (!c.waiting_logged || Date.now() - c.waiting_logged > 30 * 60e3)) { c.waiting_logged = Date.now(); log({ kind: 'wait', campaign: c.name, text: 'Mailboxes are outside their sending hours or reached their hourly/daily/warm-up limit — waiting' }); } continue; }
      eng.lastSend.set(c.id, Date.now());
      save(); send('campaigns', store.campaigns.map(campSummary));
      break; // one email per tick, across all campaigns
    }
  } finally { eng.busy = false; }
}


// ------------------------------------------------------------------ replies (IMAP)
function onReplyEvent(ev) {
  const { kind, c, r, box } = ev;
  if (kind === 'reply' || kind === 'unsubscribe') {
    if (r.status === 'active' || r.status === 'done') r.status = kind === 'unsubscribe' ? 'unsubscribed' : 'replied'; // stops the sequence
    r.replied_at = r.replied_at || new Date().toISOString();
  }
  if (kind === 'unsubscribe') api('suppress', { emails: [r.email], reason: 'unsubscribe' }).catch(() => {});
  if (kind === 'bounce') api('suppress', { emails: [r.email], reason: 'bounce' }).catch(() => {});
  const item = { id: uid(), kind, campaign: c.name, campaign_id: c.id, mailbox: box.label, email: r.email, from: ev.from || r.email, name: ev.name || r.name || '',
    subject: str(ev.subject, 200), text: str(ev.text, 600), at: (ev.at ? new Date(ev.at) : new Date()).toISOString(), read: kind === 'auto' };
  store.replies = [item, ...(store.replies || [])].slice(0, 3000);
  log({ kind: kind === 'bounce' ? 'bounce' : 'reply', campaign: c.name, email: r.email, via: box.label, text: { reply: 'Replied — sequence stopped', auto: 'Auto-reply (out of office) — sequence continues', unsubscribe: 'Asked to be removed — suppressed', bounce: 'Bounced (delivery report) — suppressed' }[kind] });
  if (kind === 'reply' && Notification.isSupported()) {
    const n = new Notification({ title: `${item.name || item.from} replied`, body: `${c.name}: ${item.text.slice(0, 120)}`, icon: ICON });
    n.on('click', () => { showWindow(); send('goto', 'replies'); }); n.show();
  }
  send('replies', { unread: store.replies.filter((x) => !x.read && x.kind !== 'auto').length });
}
let repliesBusy = false;
async function checkAllReplies(force = false) {
  if (repliesBusy || !token()) return; repliesBusy = true;
  try {
    for (const box of store.mailboxes) {
      if (!box.imap?.on || !box.imap.host) continue;
      if (!force && box.imap.lastCheck && Date.now() - Date.parse(box.imap.lastCheck) < 4 * 60e3) continue;
      try { await replies.checkMailbox(box, { store, dec, onEvent: onReplyEvent }); box.imap.error = null; }
      catch (e) { box.imap.error = str(e.responseText || e.message, 160); }
      box.imap.lastCheck = new Date().toISOString(); save();
    }
    send('campaigns', store.campaigns.map(campSummary));
  } finally { repliesBusy = false; }
}

// ------------------------------------------------------------------ DNS / deliverability checks
async function txt(name) { try { return (await dns.resolveTxt(name)).map((r) => r.join('')); } catch { return []; } }
async function dnsCheck(domain) {
  const [spf, dmarc, mx] = await Promise.all([txt(domain), txt(`_dmarc.${domain}`), dns.resolveMx(domain).catch(() => [])]);
  const spfRec = spf.find((r) => /^v=spf1/i.test(r)) || null; const dmarcRec = dmarc.find((r) => /^v=DMARC1/i.test(r)) || null;
  const selectors = ['google', 'default', 'selector1', 'selector2', 'k1', 's1', 's2', 'dkim', 'mail', 'hostingermail1', 'hostingermail-a', 'zoho', 'mxvault'];
  let dkim = null;
  for (const sel of selectors) { const r = await txt(`${sel}._domainkey.${domain}`); if (r.some((x) => /p=/.test(x))) { dkim = sel; break; } }
  const policy = dmarcRec ? (dmarcRec.match(/;\s*p=(\w+)/i)?.[1] || 'none') : null;
  return { domain, at: new Date().toISOString(), mx: mx.length > 0,
    spf: { ok: !!spfRec, record: spfRec, fix: spfRec ? null : `Add a TXT record on ${domain}: "v=spf1 include:<your provider> ~all"` },
    dkim: { ok: !!dkim, selector: dkim, fix: dkim ? null : 'Turn on DKIM at your email provider and add the DKIM record it gives you (we checked common selectors only).' },
    dmarc: { ok: !!dmarcRec, record: dmarcRec, policy, fix: dmarcRec ? null : `Add a TXT record _dmarc.${domain}: "v=DMARC1; p=none; rua=mailto:dmarc@${domain}"` } };
}

// ------------------------------------------------------------------ overview issues
function issues() {
  const out = [];
  for (const m of store.mailboxes) {
    if (m.error) out.push({ level: 'bad', title: `${m.label}: login failed`, detail: 'This mailbox stopped sending. Re-enter its password.', view: 'mailboxes' });
    if (m.blocked) out.push({ level: 'bad', title: `${m.label}: not included in your plan`, detail: m.blocked, view: 'settings' });
    if (m.imap?.on && m.imap.error) out.push({ level: 'warn', title: `${m.label}: can't read replies`, detail: m.imap.error, view: 'mailboxes' });
  }
  const closed = store.campaigns.filter((c) => c.status === 'paused' && c.pause_reason === 'app_closed');
  if (closed.length) out.push({ level: 'warn', title: `${closed.length} campaign${closed.length > 1 ? 's' : ''} paused when the app was closed`, detail: closed.map((c) => c.name).join(', '), action: 'resumeAll' });
  for (const c of store.campaigns.filter((x) => x.status === 'paused' && x.pause_reason === 'login')) out.push({ level: 'bad', title: `${c.name} is paused`, detail: 'All its mailboxes failed to log in.', view: 'mailboxes' });
  if (eng.dailyWait > Date.now()) out.push({ level: 'info', title: 'Daily plan limit reached', detail: `Sending continues at ${new Date(eng.dailyWait).toLocaleTimeString()} — or get Unlock Everything.`, view: 'settings' });
  const st = (store.spamtests || [])[0];
  if (st && st.status === 'done' && Number(st.score) < 8) {
    const bad = (st.report?.sections || []).flatMap((x) => x.items || []).filter((i) => i.status === 'fail').map((i) => i.label).slice(0, 3);
    out.push({ level: 'warn', title: `Spam test scored ${st.score}/10`, detail: `${st.from}${bad.length ? ` · ${bad.join(', ')} failed` : ''}`, view: 'deliverability' });
  }
  for (const [d, r] of Object.entries(store.dns || {})) {
    const miss = ['spf', 'dkim', 'dmarc'].filter((k) => !r[k]?.ok).map((k) => k.toUpperCase());
    if (miss.length && store.mailboxes.some((m) => m.fromEmail.toLowerCase().endsWith('@' + d))) out.push({ level: 'warn', title: `${d}: ${miss.join(', ')} missing`, detail: 'Fix your DNS so emails land in the inbox.', view: 'deliverability' });
  }
  return out;
}

// ------------------------------------------------------------------ tray: keep sending with the window closed
let tray = null; let quitting = false; let trayHintShown = false;
const sendingNow = () => store.campaigns.some((c) => ['running', 'scheduled'].includes(c.status));
function showWindow() { if (!win || win.isDestroyed()) createWindow(); else { win.show(); if (win.isMinimized()) win.restore(); win.focus(); } }
function refreshTray() {
  if (!tray) return;
  const running = store.campaigns.filter((c) => c.status === 'running').length;
  tray.setToolTip(running ? `Trackify Sender — sending ${running} campaign${running > 1 ? 's' : ''}` : 'Trackify Sender');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Trackify Sender', click: showWindow },
    { label: running ? `Pause all (${running} sending)` : 'Nothing is sending', enabled: !!running, click: () => { store.campaigns.forEach((c) => { if (c.status === 'running') { c.status = 'paused'; c.pause_reason = 'user'; } }); save(); refreshTray(); send('campaigns', store.campaigns.map(campSummary)); } },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
}
function setupTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: process.platform === 'darwin' ? 18 : 16 }));
    tray.on('click', showWindow); refreshTray();
  } catch { tray = null; }
}

// ------------------------------------------------------------------ auto-update
// Windows: downloads new versions from GitHub Releases in the background (integrity checked
// against the sha512 in latest.yml), installs on restart or when the app is closed.
// macOS: silent updates need a paid Apple certificate, so we show "new version available".
const RELEASES = 'https://github.com/blkblkaaaa/trackify-sender-desktop/releases/latest';
let updateState = { state: 'idle' };
const setUpdate = (u) => { updateState = u; send('update', u); };
const newer = (a, b) => { const x = a.split('.').map(Number); const y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
async function checkUpdates() {
  if (!app.isPackaged) return;
  try {
    if (process.platform === 'win32') { await autoUpdater.checkForUpdates(); return; }
    const r = await fetch('https://api.github.com/repos/blkblkaaaa/trackify-sender-desktop/releases/latest', { headers: { Accept: 'application/vnd.github+json' } });
    const rel = await r.json(); const v = String(rel.tag_name || '').replace(/^v/, '');
    if (/^\d+\.\d+\.\d+$/.test(v) && newer(v, app.getVersion())) setUpdate({ state: 'available-manual', version: v });
  } catch { /* offline: try later */ }
}
function setupUpdater() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', (i) => setUpdate({ state: 'downloading', version: i.version }));
  autoUpdater.on('download-progress', (p) => setUpdate({ state: 'downloading', version: updateState.version, percent: Math.round(p.percent || 0) }));
  autoUpdater.on('update-downloaded', (i) => setUpdate({ state: 'ready', version: i.version }));
  autoUpdater.on('error', () => { /* keep the current version; try again later */ });
}

// ------------------------------------------------------------------ IPC (validated)
const listSummary = (l) => ({ id: l.id, name: l.name, count: l.contacts.length, created_at: l.created_at, report: l.report });
const H = {
  'app:info': async () => ({ version: app.getVersion(), platform: process.platform, activated: !!token(), me: store.me, secure: safeStorage.isEncryptionAvailable(), computer: os.hostname() }),
  'auth:activate': async (key) => {
    const k = str(key, 40).trim().toUpperCase();
    const label = `${os.hostname().slice(0, 40)} (${process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows' : 'Linux'})`;
    const r = await api('activate', { key: k, machine_id: await getMachineId(), label }, false);
    store.token_enc = enc(r.token); saveNow();
    store.me = await api('me'); save();
    return { activated: true, me: store.me };
  },
  'auth:logout': () => { store.token_enc = null; store.me = null; saveNow(); return { ok: true }; },
  'auth:refresh': async () => { store.me = await api('me'); if (isGold() || (limits() && limits().used_today < limits().daily)) eng.dailyWait = 0; save(); return store.me; },
  'gold:activate': async (key) => {
    const k = str(key, 40).trim().toUpperCase();
    if (!/^GOLD(-[A-Z0-9]{5}){4}$/.test(k)) throw new Error('A Gold key looks like GOLD-XXXXX-XXXXX-XXXXX-XXXXX.');
    await api('gold', { key: k });
    store.me = await api('me'); eng.dailyWait = 0; save();
    log({ kind: 'info', text: 'Unlock Everything activated — no more daily or mailbox limits' });
    return store.me;
  },

  'mailbox:list': () => store.mailboxes.map(publicMailbox),
  'mailbox:save': async (m) => {
    const port = Math.round(Number(m.port));
    if (!(port >= 1 && port <= 65535)) throw new Error('Port must be a number between 1 and 65535.');
    const security = SECURITY.includes(m.security) ? m.security : (port === 465 ? 'ssl' : 'starttls');
    const hrs = m.hours || {}; const days = (Array.isArray(hrs.days) ? hrs.days : [1, 2, 3, 4, 5]).map(Number).filter((d) => d >= 1 && d <= 7);
    const hours = { on: !!hrs.on, from: Math.max(0, Math.min(23, Number(hrs.from ?? 8))), to: Math.max(1, Math.min(24, Number(hrs.to ?? 18))), days: days.length ? days : [1, 2, 3, 4, 5] };
    if (hours.on && hours.from >= hours.to) throw new Error('Sending hours: "from" must be before "to".');
    const box = { id: str(m.id, 40) || uid(), label: str(m.label, 60) || str(m.fromEmail, 60), host: str(m.host, 255).trim(), port, security,
      user: str(m.user, 255).trim(), fromName: str(m.fromName, 80), fromEmail: str(m.fromEmail, 255).trim(),
      perHour: Math.max(1, Math.min(5000, Number(m.perHour) || 50)), perDay: Math.max(1, Math.min(100000, Number(m.perDay) || 500)),
      weight: Math.max(1, Math.min(10, Math.round(Number(m.weight) || 1))), hours };
    if (!box.host || !box.user || !EMAIL_RE.test(box.fromEmail)) throw new Error('Fill in host, username and a valid From email.');
    const old = store.mailboxes.find((x) => x.id === box.id);
    if (!old && store.mailboxes.length >= mailboxCap()) throw new Error(`Your plan includes ${mailboxCap()} mailbox${mailboxCap() === 1 ? '' : 'es'}. Upgrade your plan or get Unlock Everything for unlimited mailboxes.`);
    const w = m.warmup || {};
    box.warmup = { on: !!w.on, start: Math.max(1, Math.min(500, Number(w.start) || 10)), step: Math.max(1, Math.min(200, Number(w.step) || 5)),
      started_at: w.on ? (old?.warmup?.on && old.warmup.started_at ? old.warmup.started_at : new Date().toISOString()) : null };
    box.pass_enc = m.password ? enc(str(m.password, 500)) : old?.pass_enc;
    if (!box.pass_enc) throw new Error('Enter the SMTP password (or app password).');
    box.sent = old?.sent || [];
    const im = m.imap || {};
    box.imap = { on: !!im.on, host: str(im.host, 255).trim() || guessImap(box.host), port: Math.max(1, Math.min(65535, Number(im.port) || 993)), user: str(im.user, 255).trim(),
      pass_enc: im.password ? enc(str(im.password, 500)) : (old?.imap?.pass_enc || null), state: old?.imap?.state || null, lastCheck: old?.imap?.lastCheck || null };
    if (box.imap.on && !box.imap.host) throw new Error('Enter the IMAP server to detect replies (or turn reply detection off).');
    const t = transport(box); try { await t.verify(); } finally { t.close(); }
    if (box.imap.on) { try { await replies.testImap(box, dec); } catch (e) { throw new Error(`SMTP works, but reading replies failed (IMAP ${box.imap.host}:${box.imap.port}): ${str(e.responseText || e.message, 160)}`); } }
    // The plan's mailbox limit is also checked by Trackify (server-side).
    if (!old || old.fromEmail.toLowerCase() !== box.fromEmail.toLowerCase()) {
      await api('mailbox_register', { email: box.fromEmail });
      if (old) api('mailbox_release', { email: old.fromEmail }).catch(() => {});
    }
    store.mailboxes = old ? store.mailboxes.map((x) => (x.id === box.id ? box : x)) : [...store.mailboxes, box]; save();
    return publicMailbox(box);
  },
  'mailbox:delete': (id) => {
    const box = store.mailboxes.find((x) => x.id === str(id, 40));
    if (box) api('mailbox_release', { email: box.fromEmail }).catch(() => {});
    store.mailboxes = store.mailboxes.filter((x) => x.id !== str(id, 40)); save(); return { ok: true };
  },
  'mailbox:test': async ({ id, to, subject, html }) => {
    const box = store.mailboxes.find((m) => m.id === str(id, 40)); if (!box) throw new Error('Choose a mailbox.');
    if (!EMAIL_RE.test(str(to, 254))) throw new Error('Enter a valid email address for the test.');
    const sample = { email: str(to, 254), name: 'Test Recipient', fields: {} };
    const body = personalize(str(html, 500000), sample, '#');
    const t = transport(box);
    try { await t.sendMail({ from: { name: box.fromName || '', address: box.fromEmail }, to: sample.email, subject: `[TEST] ${personalize(str(subject, 300), sample, '#').replace(/&amp;/g, '&')}`, html: body, text: toText(body) }); }
    finally { t.close(); }
    return { ok: true };
  },

  'list:all': () => store.lists.map(listSummary),
  'list:create': async ({ name, contacts, removeRole, checkMx }) => {
    const raw = (Array.isArray(contacts) ? contacts : []).slice(0, 200000);
    const { contacts: cleaned, report } = await cleanContacts(raw, { removeRole: removeRole !== false, checkMx: checkMx !== false });
    if (!cleaned.length) throw new Error('No valid contacts left after cleaning.');
    const l = { id: uid(), name: str(name, 80) || `List ${new Date().toLocaleDateString()}`, contacts: cleaned, report, created_at: new Date().toISOString() };
    store.lists.unshift(l); save(); return listSummary(l);
  },
  'list:delete': (id) => { store.lists = store.lists.filter((l) => l.id !== str(id, 40)); save(); return { ok: true }; },
  'list:sample': (id) => store.lists.find((l) => l.id === str(id, 40))?.contacts.slice(0, 1)[0] || null,

  'template:all': () => store.templates,
  'template:save': (t) => { const x = { id: str(t.id, 40) || uid(), name: str(t.name, 80) || 'Template', subject: str(t.subject, 300), html: str(t.html, 500000) }; store.templates = [x, ...store.templates.filter((y) => y.id !== x.id)].slice(0, 100); save(); return x; },
  'template:delete': (id) => { store.templates = store.templates.filter((t) => t.id !== str(id, 40)); save(); return { ok: true }; },

  'attach:pick': async () => {
    const { filePaths } = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
    const files = (filePaths || []).map((p) => ({ name: path.basename(p), path: p, size: fs.statSync(p).size }));
    if (files.reduce((t, f) => t + f.size, 0) > 10 * 1024 * 1024) throw new Error('Attachments must be 10 MB or less in total.');
    return files;
  },

  'campaign:all': () => store.campaigns.map(campSummary),
  'campaign:get': (id) => { const c = store.campaigns.find((x) => x.id === str(id, 40)); return c ? { ...campSummary(c), steps_detail: c.steps, address: c.address, delayMin: c.delayMin, delayMax: c.delayMax, attachments: c.attachments } : null; },
  'campaign:create': (c) => {
    const list = store.lists.find((l) => l.id === str(c.list_id, 40)); if (!list) throw new Error('Choose a contact list.');
    const steps = (Array.isArray(c.steps) ? c.steps : []).slice(0, 8).map((s, i) => ({
      subject: str(s.subject, 300), subjectB: i === 0 ? str(s.subjectB, 300) : '', html: str(s.html, 500000),
      delayDays: i === 0 ? 0 : Math.max(1, Math.min(60, Number(s.delayDays) || 3)),
      condition: i === 0 ? 'always' : (['always', 'not_opened', 'not_clicked', 'opened'].includes(s.condition) ? s.condition : 'always'),
    }));
    if (!steps.length || !steps[0].subject.trim() || !steps[0].html.trim()) throw new Error('Step 1 needs a subject and a message.');
    if (!steps.every((s) => /\{\{\s*unsubscribe/.test(s.html))) throw new Error('Every step needs an {{unsubscribe}} link.');
    const address = str(c.address, 300); if (address.length < 8) throw new Error('Add your postal address (required by anti-spam laws).');
    if (c.consent !== true) throw new Error('Confirm the recipients agreed to hear from you or have a clear business reason to.');
    const ids = (Array.isArray(c.mailbox_ids) ? c.mailbox_ids : []).map((x) => str(x, 40)).filter((id) => store.mailboxes.some((m) => m.id === id));
    if (!ids.length) throw new Error('Choose at least one mailbox.');
    const allowed = new Set(store.mailboxes.slice(0, mailboxCap()).map((m) => m.id));
    if (ids.some((id) => !allowed.has(id))) throw new Error(`Your plan can send from ${mailboxCap()} mailbox${mailboxCap() === 1 ? '' : 'es'} (the first ones in your list). Unlock Everything removes this limit.`);
    const rotation = ROTATIONS.includes(c.rotation) ? c.rotation : 'round_robin';
    const days = (Array.isArray(c.schedule?.days) ? c.schedule.days : [1, 2, 3, 4, 5]).map(Number).filter((d) => d >= 1 && d <= 7);
    const schedule = { startAt: c.schedule?.startAt ? new Date(c.schedule.startAt).toISOString() : null, days: days.length ? days : [1, 2, 3, 4, 5],
      from: Math.max(0, Math.min(23, Number(c.schedule?.from ?? 8))), to: Math.max(1, Math.min(24, Number(c.schedule?.to ?? 18))), tz: str(c.schedule?.tz, 60) || Intl.DateTimeFormat().resolvedOptions().timeZone };
    if (schedule.from >= schedule.to) throw new Error('Sending hours: "from" must be before "to".');
    const camp = { id: uid(), name: str(c.name, 80) || steps[0].subject, list_name: list.name, steps, address, mailbox_ids: ids, schedule, rotation,
      delayMin: Math.max(5, Number(c.delayMin) || 30), delayMax: Math.max(5, Number(c.delayMax) || 90), attachments: Array.isArray(c.attachments) ? c.attachments.slice(0, 5).map((a) => ({ name: str(a.name, 120), path: str(a.path, 1000), size: Number(a.size) || 0 })) : [],
      rr: 0, status: 'draft', created_at: new Date().toISOString(),
      recipients: list.contacts.map((x, i) => ({ email: x.email, name: x.name, fields: x.fields, status: 'active', step: 0, next_at: 0, history: [], variant: steps[0].subjectB && i % 2 ? 'B' : 'A' })) };
    store.campaigns.unshift(camp); save(); return campSummary(camp);
  },
  'campaign:start': (id) => { const c = store.campaigns.find((x) => x.id === str(id, 40)); if (!c) throw new Error('Not found');
    if (!store.mailboxes.some((m) => c.mailbox_ids.includes(m.id) && usable(m))) throw new Error('No usable mailbox for this campaign — fix the mailbox password in Mailboxes first.');
    c.pause_reason = null; c.status = c.schedule?.startAt && Date.parse(c.schedule.startAt) > Date.now() ? 'scheduled' : 'running'; if (c.status === 'running') c.started_at = c.started_at || new Date().toISOString(); save(); refreshTray(); return campSummary(c); },
  'campaign:pause': (id) => { const c = store.campaigns.find((x) => x.id === str(id, 40)); if (c) { c.status = 'paused'; c.pause_reason = 'user'; save(); refreshTray(); } return c ? campSummary(c) : null; },
  'campaign:delete': (id) => { store.campaigns = store.campaigns.filter((x) => x.id !== str(id, 40)); save(); return { ok: true }; },
  'campaign:export': async (id) => {
    const c = store.campaigns.find((x) => x.id === str(id, 40)); if (!c) return { ok: false };
    const { filePath } = await dialog.showSaveDialog(win, { defaultPath: `${c.name.replace(/[^\w-]+/g, '_')}-results.csv` });
    if (!filePath) return { ok: false };
    let e = null; try { e = await engagement(c); } catch { /* offline */ }
    const rows = [['email', 'name', 'status', 'steps_sent', 'variant', 'opened', 'clicked', 'last_sent', 'error'],
      ...c.recipients.map((r) => [r.email, r.name, r.status, (r.history || []).filter((h) => h.ok).length, r.variant, e ? e.opened.has(r.email) : '', e ? e.clicked.has(r.email) : '', (r.history || []).filter((h) => h.ok).slice(-1)[0]?.at || '', r.error || ''])];
    fs.writeFileSync(filePath, rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'));
    return { ok: true };
  },
  'stats:dashboard': async () => {
    const ids = store.campaigns.map((c) => c.tracker_id).filter(Boolean);
    let remote = { campaigns: {}, recent: [] };
    if (ids.length) try { remote = await api('stats', { tracker_ids: ids }); } catch { /* offline */ }
    const abResults = {};
    for (const c of store.campaigns.filter((x) => x.steps[0]?.subjectB && x.tracker_id)) {
      try {
        const e = await engagement(c);
        const sentA = c.recipients.filter((r) => r.variant === 'A' && r.history.some((h) => h.ok && h.step === 0));
        const sentB = c.recipients.filter((r) => r.variant === 'B' && r.history.some((h) => h.ok && h.step === 0));
        abResults[c.id] = { a: { subject: c.steps[0].subject, sent: sentA.length, opened: sentA.filter((r) => e.opened.has(r.email)).length },
          b: { subject: c.steps[0].subjectB, sent: sentB.length, opened: sentB.filter((r) => e.opened.has(r.email)).length } };
      } catch { /* offline */ }
    }
    const names = Object.fromEntries(store.campaigns.map((c) => [c.tracker_id, c.name]));
    return { campaigns: store.campaigns.map((c) => ({ ...campSummary(c), remote: remote.campaigns[c.tracker_id] || null })), recent: remote.recent.map((r) => ({ ...r, campaign: names[r.tracker_id] || '' })), ab: abResults,
      mailboxes: store.mailboxes.map(publicMailbox), limits: limits() };
  },
  'log:all': (f) => { const camp = str(f?.campaign, 80); return (camp ? store.log.filter((l) => l.campaign === camp) : store.log).slice(0, 500); },
  'overview:get': async () => {
    const ids = store.campaigns.map((c) => c.tracker_id).filter(Boolean);
    let remote = { campaigns: {} };
    if (ids.length) try { remote = await api('stats', { tracker_ids: ids.slice(0, 200) }); } catch { /* offline */ }
    return { issues: issues(), queue: store.campaigns.filter((c) => ['running', 'scheduled'].includes(c.status) || (c.status === 'paused' && c.recipients.some((r) => r.status === 'active'))).slice(0, 4).map(campSummary),
      campaigns: store.campaigns.slice(0, 8).map((c) => ({ ...campSummary(c), remote: remote.campaigns[c.tracker_id] || null })),
      spamtest: (store.spamtests || [])[0] || null, unread: (store.replies || []).filter((r) => !r.read && r.kind !== 'auto').length,
      mailboxes: store.mailboxes.map(publicMailbox), limits: limits(), dailyWait: eng.dailyWait > Date.now() ? eng.dailyWait : null };
  },
  'replies:all': () => store.replies || [],
  'replies:mark': ({ id, read }) => { const r = (store.replies || []).find((x) => x.id === str(id, 40)); if (r) { r.read = read !== false; save(); } return { ok: true }; },
  'replies:readall': () => { (store.replies || []).forEach((r) => { r.read = true; }); save(); return { ok: true }; },
  'replies:check': async () => { await checkAllReplies(true); return { ok: true, count: (store.replies || []).length }; },
  'dns:check': async (domain) => { const d = str(domain, 253).toLowerCase().replace(/^.*@/, '').trim(); if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) throw new Error('Enter a domain.'); const r = await dnsCheck(d); store.dns[d] = r; save(); return r; },
  'spamtest:list': () => store.spamtests || [],
  'spamtest:run': async ({ mailbox_id, campaign_id }) => {
    const box = store.mailboxes.find((m) => m.id === str(mailbox_id, 40)); if (!box) throw new Error('Choose a mailbox.');
    const c = store.campaigns.find((x) => x.id === str(campaign_id, 40));
    const tpl = c ? c.steps[0] : { subject: 'Quick question, {{first_name}}', html: '<p>Hi {{first_name}},</p><p>I wanted to share something that could help your team save a few hours every week. Would you be open to a short call next week?</p><p>Best regards</p>' };
    const t0 = await api('spamtest_create');
    const sample = { email: t0.address, name: 'Alex Martin', fields: { company: 'Acme' } };
    const unsub = 'https://api.trackify.email/unsubscribe?t=test';
    let html = personalize(tpl.html, sample, unsub);
    if (!/unsubscribe/i.test(html)) html += `<div style="margin-top:24px;font-size:12px;color:#888">${esc(c?.address || '')} · <a href="${unsub}">Unsubscribe</a></div>`;
    const t = transport(box);
    try { await t.sendMail({ from: { name: box.fromName || '', address: box.fromEmail }, to: t0.address, subject: personalize(tpl.subject, sample, unsub).replace(/&amp;/g, '&'), html, text: toText(html),
      headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }); }
    finally { t.close(); }
    const rec = { token: t0.token, address: t0.address, mailbox: box.label, from: box.fromEmail, campaign: c?.name || 'Sample email', at: new Date().toISOString(), status: 'waiting', remaining: t0.remaining };
    store.spamtests = [rec, ...(store.spamtests || [])].slice(0, 30); save();
    return rec;
  },
  'spamtest:get': async (tok) => {
    const rec = (store.spamtests || []).find((x) => x.token === str(tok, 20)); if (!rec) throw new Error('Not found');
    if (rec.status === 'waiting') {
      const r = await api('spamtest_get', { token: rec.token });
      if (r.status && r.status !== 'waiting') { Object.assign(rec, { status: r.status, score: r.score, report: r.report, subject: r.subject }); save(); }
      else if (Date.now() - Date.parse(rec.at) > 15 * 60e3) { rec.status = 'expired'; save(); }
    }
    return rec;
  },
  'reports:get': async () => {
    const ids = store.campaigns.map((c) => c.tracker_id).filter(Boolean);
    let remote = { campaigns: {} };
    if (ids.length) try { remote = await api('stats', { tracker_ids: ids.slice(0, 200) }); } catch { /* offline */ }
    const per = store.campaigns.map((c) => ({ ...campSummary(c), remote: remote.campaigns[c.tracker_id] || null }));
    const boxes = store.mailboxes.map((m) => {
      const recs = store.campaigns.flatMap((c) => c.recipients.filter((r) => r.mailbox_id === m.id));
      return { ...publicMailbox(m), sent7: (m.sent || []).filter((t) => Date.now() - t < 7 * 864e5).length, contacted: recs.length,
        replied: recs.filter((r) => r.status === 'replied').length, bounced: recs.filter((r) => r.status === 'bounced').length };
    });
    return { campaigns: per, mailboxes: boxes, replies: (store.replies || []).filter((r) => r.kind === 'reply').length, limits: limits() };
  },
  'campaign:resumeAll': () => { let n = 0; for (const c of store.campaigns) if (c.status === 'paused' && c.pause_reason === 'app_closed') { c.status = 'running'; c.pause_reason = null; n++; } save(); refreshTray(); return { resumed: n }; },
  'mailbox:retry': (id) => { const m = store.mailboxes.find((x) => x.id === str(id, 40)); if (m) { m.error = null; m.blocked = null; save(); } return { ok: true }; },
  'update:state': () => updateState,
  'update:install': () => {
    if (updateState.state === 'ready') { saveNow(); setImmediate(() => autoUpdater.quitAndInstall(false, true)); return { ok: true }; }
    if (updateState.state === 'available-manual') { shell.openExternal(RELEASES); return { ok: true }; }
    return { ok: false };
  },
  'open:site': (where) => { const p = { dashboard: '/dashboard', analytics: '/analytics', billing: '/account/billing', help: '/docs', key: '/sender' }[where] || '/dashboard'; shell.openExternal(`${SITE}${p}`); return { ok: true }; },
};
for (const [name, fn] of Object.entries(H)) {
  ipcMain.handle(name, async (e, arg) => {
    if (!win || e.sender !== win.webContents) throw new Error('blocked');
    try { return await fn(arg ?? {}); } catch (err) { throw new Error(err.message || String(err)); }
  });
}

// ------------------------------------------------------------------ window
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 1000, minHeight: 680, backgroundColor: '#030711', title: 'Trackify Sender', show: false,
    icon: ICON,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: true },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\/(www\.)?trackify\.email\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', (e) => {
    if (quitting || !tray || !sendingNow()) return;
    e.preventDefault(); win.hide();
    if (!trayHintShown && Notification.isSupported()) { trayHintShown = true; new Notification({ title: 'Still sending', body: 'Trackify Sender keeps sending in the background. Open it from the tray icon.', icon: ICON }).show(); }
  });
}
app.on('web-contents-created', (_e, contents) => { contents.on('will-attach-webview', (e) => e.preventDefault()); });
app.whenReady().then(() => {
  load();
  for (const c of store.campaigns) if (c.status === 'running') { c.status = 'paused'; c.pause_reason = 'app_closed'; } // never auto-resume after a restart (one click on Overview)
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  createWindow();
  setupTray();
  setInterval(() => { tick().catch(() => {}); }, 3000);
  setInterval(() => { checkAllReplies().catch(() => {}); refreshTray(); }, 60e3);
  // v1.3: register mailboxes added with older versions (server-side mailbox limit)
  setTimeout(async () => { for (const m of store.mailboxes) { try { await api('mailbox_register', { email: m.fromEmail }); if (m.blocked) { m.blocked = null; } } catch (e) { if (e.code === 'mailbox_limit') m.blocked = e.message; } } save(); }, 5000);
  setInterval(() => { if (token()) api('me').then((me) => { store.me = me; if (isGold() || me.limits?.used_today < me.limits?.daily) eng.dailyWait = 0; save(); send('limits', limits()); }).catch(() => {}); }, 15 * 60e3);
  setupUpdater();
  setTimeout(checkUpdates, 8000);
  setInterval(checkUpdates, 4 * 3600e3);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('second-instance', showWindow);
app.on('before-quit', () => { quitting = true; try { saveNow(); } catch { /* ignore */ } });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
