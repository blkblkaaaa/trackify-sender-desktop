// Trackify Sender Desktop — main process (v1.2).
// Security: the window has no Node access (contextIsolation + sandbox) and can only call the
// validated actions below via preload.js. The Trackify token and SMTP passwords are encrypted
// with the OS keychain (safeStorage) and never sent to the window. Activation is bound to this
// computer (hashed machine id), so a key or token can't be reused on another computer.
const { app, BrowserWindow, ipcMain, safeStorage, shell, dialog, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const dns = require('node:dns').promises;
const { execFile } = require('node:child_process');
const nodemailer = require('nodemailer');
const { autoUpdater } = require('electron-updater');

const API = 'https://snzkdduemsvzefpjsxnq.supabase.co/functions/v1/desktop-api';
const SITE = 'https://trackify.email';
let win = null;
if (!app.requestSingleInstanceLock()) app.quit();

// ------------------------------------------------------------------ storage
const dataFile = () => path.join(app.getPath('userData'), 'trackify-sender.json');
let store = { token_enc: null, me: null, mailboxes: [], lists: [], templates: [], campaigns: [], log: [] };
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
const publicMailbox = (m) => ({ id: m.id, label: m.label, host: m.host, port: m.port, security: secOf(m), user: m.user, fromName: m.fromName, fromEmail: m.fromEmail, perHour: m.perHour, perDay: m.perDay,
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
    total: c.recipients.length, active: n('active'), done: n('done'), bounced: n('bounced'), failed: n('failed'), skipped: n('skipped'), sent,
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
  const boxes = store.mailboxes.filter((m) => c.mailbox_ids.includes(m.id) && allowed.has(m.id));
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
    try { ({ tokens } = await api('unsub_tokens', { emails: batch.map((r) => r.email), campaign: c.name })); }
    catch (e) {
      if (e.code === 'daily_limit') {
        eng.dailyWait = nextUtcMidnight();
        if (store.me?.limits) store.me.limits.used_today = store.me.limits.daily;
        log({ kind: 'wait', campaign: c.name, text: `${e.message} Resumes automatically at ${new Date(eng.dailyWait).toLocaleTimeString()}.` });
        send('limits', limits());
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
      log({ kind: 'error', campaign: c.name, via: box.label, text: `Login failed for ${box.label}. Campaign paused — check the password in Mailboxes.` });
      c.status = 'paused'; return 'stop';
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
    const t = transport(box); try { await t.verify(); } finally { t.close(); }
    store.mailboxes = old ? store.mailboxes.map((x) => (x.id === box.id ? box : x)) : [...store.mailboxes, box]; save();
    return publicMailbox(box);
  },
  'mailbox:delete': (id) => { store.mailboxes = store.mailboxes.filter((x) => x.id !== str(id, 40)); save(); return { ok: true }; },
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
    c.status = c.schedule?.startAt && Date.parse(c.schedule.startAt) > Date.now() ? 'scheduled' : 'running'; if (c.status === 'running') c.started_at = c.started_at || new Date().toISOString(); save(); return campSummary(c); },
  'campaign:pause': (id) => { const c = store.campaigns.find((x) => x.id === str(id, 40)); if (c) { c.status = 'paused'; save(); } return c ? campSummary(c) : null; },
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
  'log:all': () => store.log.slice(0, 500),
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
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: true },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\/(www\.)?trackify\.email\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}
app.on('web-contents-created', (_e, contents) => { contents.on('will-attach-webview', (e) => e.preventDefault()); });
app.whenReady().then(() => {
  load();
  for (const c of store.campaigns) if (c.status === 'running') c.status = 'paused'; // never auto-resume after a restart
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  createWindow();
  setInterval(() => { tick().catch(() => {}); }, 3000);
  setInterval(() => { if (token()) api('me').then((me) => { store.me = me; if (isGold() || me.limits?.used_today < me.limits?.daily) eng.dailyWait = 0; save(); send('limits', limits()); }).catch(() => {}); }, 15 * 60e3);
  setupUpdater();
  setTimeout(checkUpdates, 8000);
  setInterval(checkUpdates, 4 * 3600e3);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('before-quit', () => { try { saveNow(); } catch { /* ignore */ } });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
