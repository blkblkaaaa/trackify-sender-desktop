// Trackify Sender Desktop — main process.
// Security model: the window has no Node access (contextIsolation + sandbox); it can only
// call the small, validated API in preload.js. Secrets (Trackify token, SMTP passwords) are
// encrypted with the OS keychain (safeStorage) and never sent to the window.
const { app, BrowserWindow, ipcMain, safeStorage, shell, dialog, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const nodemailer = require('nodemailer');

const API = 'https://snzkdduemsvzefpjsxnq.supabase.co/functions/v1/desktop-api';
const SITE = 'https://trackify.email';
let win = null;

if (!app.requestSingleInstanceLock()) app.quit();

// ------------------------------------------------------------------ storage
const dataFile = () => path.join(app.getPath('userData'), 'trackify-sender.json');
let store = { token_enc: null, me: null, mailboxes: [], campaign: null };
const load = () => { try { store = { ...store, ...JSON.parse(fs.readFileSync(dataFile(), 'utf8')) }; } catch { /* first run */ } };
const save = () => { fs.mkdirSync(path.dirname(dataFile()), { recursive: true }); fs.writeFileSync(dataFile(), JSON.stringify(store), { mode: 0o600 }); };
const enc = (s) => {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this computer.');
  return safeStorage.encryptString(String(s)).toString('base64');
};
const dec = (b) => (b ? safeStorage.decryptString(Buffer.from(b, 'base64')) : null);
const token = () => { try { return dec(store.token_enc); } catch { return null; } };
const publicMailbox = (m) => ({ id: m.id, label: m.label, host: m.host, port: m.port, secure: m.secure, user: m.user, fromName: m.fromName, fromEmail: m.fromEmail, perHour: m.perHour, perDay: m.perDay });

// ------------------------------------------------------------------ Trackify API
async function api(action, payload = {}, auth = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) { const t = token(); if (!t) throw new Error('not_connected'); headers.Authorization = `Bearer ${t}`; }
  const res = await fetch(API, { method: 'POST', headers, body: JSON.stringify({ action, ...payload }) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { store.token_enc = null; store.me = null; save(); send('auth', { connected: false }); throw new Error('Your Trackify connection expired. Connect again.'); }
  if (res.status === 402) throw new Error(data.message || 'Trackify Sender Desktop needs a Pro plan.');
  if (!res.ok || data.error) throw new Error(data.message || data.error || `Trackify error ${res.status}`);
  return data;
}
const send = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send('event', { channel, payload }); };

// ------------------------------------------------------------------ helpers
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const str = (v, max = 500) => String(v ?? '').slice(0, max);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const transport = (m) => nodemailer.createTransport({
  host: m.host, port: Number(m.port), secure: !!m.secure,
  auth: { user: m.user, pass: dec(m.pass_enc) },
  requireTLS: !m.secure, tls: { minVersion: 'TLSv1.2' },
  connectionTimeout: 20000, greetingTimeout: 15000, socketTimeout: 60000,
});

// ------------------------------------------------------------------ send engine
const engine = { running: false, paused: false, stopAsked: false };
function personalize(tpl, c, unsubUrl) {
  const first = (c.name || '').trim().split(/\s+/)[0] || '';
  return tpl
    .replace(/\{\{\s*unsubscribe(_url)?\s*\}\}/gi, unsubUrl)
    .replace(/\{\{\s*email\s*\}\}/gi, esc(c.email))
    .replace(/\{\{\s*first_name\s*\}\}/gi, esc(first))
    .replace(/\{\{\s*name\s*\}\}/gi, esc(c.name || ''))
    .replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (m, k) => (c.fields && c.fields[k] != null ? esc(c.fields[k]) : ''));
}

async function runCampaign() {
  const camp = store.campaign;
  if (!camp || engine.running) return;
  engine.running = true; engine.paused = false; engine.stopAsked = false;
  camp.status = 'sending'; save(); send('campaign', summary());
  const transports = new Map();
  try {
    // One-time preparation: tracker, suppressions, unsubscribe links, tracked links.
    if (!camp.tracker_id) {
      const t = await api('campaign', { name: camp.name });
      camp.tracker_id = t.tracker_id; camp.pixel_base = t.pixel_base;
      const urls = [...new Set([...camp.html.matchAll(/href="(https?:\/\/[^"]+)"/gi)].map((x) => x[1]).filter((u) => !/\{\{/.test(u)))];
      if (urls.length) { const { links } = await api('links', { tracker_id: camp.tracker_id, urls }); camp.links = Object.fromEntries(links.map((l) => [l.url, l.tracked])); }
      save();
    }
    const { emails: suppressed } = await api('suppressions');
    const blocked = new Set(suppressed);
    for (const c of camp.contacts) if (c.status === 'queued' && blocked.has(c.email)) { c.status = 'skipped'; c.error = 'unsubscribed or bounced before'; }

    while (!engine.stopAsked) {
      if (engine.paused) { await sleep(1000); continue; }
      const next = camp.contacts.find((c) => c.status === 'queued');
      if (!next) break;
      // pick a mailbox with room this hour/day (round robin)
      const now = Date.now();
      const boxes = store.mailboxes.filter((m) => camp.mailbox_ids.includes(m.id));
      let box = null;
      for (let i = 0; i < boxes.length; i++) {
        const m = boxes[(camp.rr + i) % boxes.length];
        m.sent = (m.sent || []).filter((t) => now - t < 864e5);
        const hour = m.sent.filter((t) => now - t < 36e5).length;
        if (hour < m.perHour && m.sent.length < m.perDay) { box = m; camp.rr = (camp.rr + i + 1) % boxes.length; break; }
      }
      if (!box) { send('log', { kind: 'wait', text: 'All mailboxes reached their hourly/daily limit — waiting…' }); await sleep(60000); continue; }

      // unsubscribe links in batches of 500
      if (!next.unsub) {
        const batch = camp.contacts.filter((c) => c.status === 'queued' && !c.unsub).slice(0, 500);
        const { tokens } = await api('unsub_tokens', { emails: batch.map((c) => c.email), campaign: camp.name });
        batch.forEach((c) => { c.unsub = tokens[c.email]; });
        if (!next.unsub) { next.status = 'skipped'; next.error = 'invalid address'; continue; }
      }

      let html = personalize(camp.html, next, next.unsub);
      for (const [orig, tracked] of Object.entries(camp.links || {})) html = html.split(`href="${orig}"`).join(`href="${tracked}?e=${encodeURIComponent(next.email)}"`);
      html += `<div style="margin-top:24px;font-size:12px;color:#888">${esc(camp.address)} · <a href="${next.unsub}">Unsubscribe</a></div>`;
      html += `<img src="${camp.pixel_base}?e=${encodeURIComponent(next.email)}" width="1" height="1" alt="" style="width:1px;height:1px;border:0">`;
      const text = html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

      if (!transports.has(box.id)) transports.set(box.id, transport(box));
      try {
        await transports.get(box.id).sendMail({
          from: { name: box.fromName || '', address: box.fromEmail }, to: next.email,
          subject: personalize(camp.subject, next, next.unsub).replace(/&amp;/g, '&'), html, text,
          headers: { 'List-Unsubscribe': `<${next.unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        });
        next.status = 'sent'; next.sent_at = new Date().toISOString(); next.via = box.label;
        box.sent = [...(box.sent || []), Date.now()];
        send('log', { kind: 'sent', email: next.email, via: box.label });
      } catch (e) {
        const code = Number(e.responseCode || 0);
        if (code >= 500 && /recipient|mailbox|user|address|not exist|unknown|5\.1\./i.test(`${e.response || e.message}`)) {
          next.status = 'bounced'; next.error = str(e.response || e.message, 200);
          api('suppress', { emails: [next.email], reason: 'bounce' }).catch(() => {});
          send('log', { kind: 'bounce', email: next.email, via: box.label, text: next.error });
        } else if (code === 535 || /auth/i.test(e.message)) {
          send('log', { kind: 'error', via: box.label, text: `Login failed for ${box.label} — check the password. Campaign paused.` });
          engine.paused = true; camp.status = 'paused';
        } else {
          next.tries = (next.tries || 0) + 1;
          if (next.tries >= 3) { next.status = 'failed'; next.error = str(e.response || e.message, 200); }
          send('log', { kind: 'error', email: next.email, via: box.label, text: str(e.response || e.message, 200) });
        }
      }
      save(); send('campaign', summary());
      const [min, max] = [Math.max(2, camp.delayMin), Math.max(camp.delayMin, camp.delayMax)];
      await sleep((min + Math.random() * (max - min)) * 1000);
    }
    if (!camp.contacts.some((c) => c.status === 'queued')) camp.status = 'done';
    else if (engine.stopAsked || engine.paused) camp.status = 'paused';
  } catch (e) {
    camp.status = 'paused';
    send('log', { kind: 'error', text: e.message });
  } finally {
    transports.forEach((t) => t.close());
    engine.running = false; save(); send('campaign', summary());
  }
}

function summary() {
  const c = store.campaign;
  if (!c) return null;
  const n = (s) => c.contacts.filter((x) => x.status === s).length;
  return { name: c.name, subject: c.subject, status: c.status, total: c.contacts.length, queued: n('queued'), sent: n('sent'), bounced: n('bounced'), failed: n('failed'), skipped: n('skipped'), tracker_id: c.tracker_id, created_at: c.created_at };
}

// ------------------------------------------------------------------ IPC (validated)
const handlers = {
  'app:info': () => ({ version: app.getVersion(), platform: process.platform, connected: !!token(), me: store.me, secure: safeStorage.isEncryptionAvailable() }),
  'auth:start': async () => {
    const r = await api('start', { label: `${os.hostname().slice(0, 40)} (${process.platform === 'darwin' ? 'Mac' : 'Windows'})` }, false);
    shell.openExternal(r.verify_url);
    (async () => {
      const until = Date.now() + r.expires_in * 1000;
      while (Date.now() < until) {
        await sleep(r.interval * 1000);
        const p = await api('poll', { device_code: r.device_code }, false).catch(() => ({ status: 'pending' }));
        if (p.status === 'approved') {
          store.token_enc = enc(p.token); save();
          store.me = await api('me').catch(() => null); save();
          send('auth', { connected: true, me: store.me }); return;
        }
        if (p.status === 'expired') break;
      }
      send('auth', { connected: false, expired: true });
    })();
    return { user_code: r.user_code };
  },
  'auth:logout': () => { store.token_enc = null; store.me = null; save(); return { ok: true }; },
  'auth:refresh': async () => { store.me = await api('me'); save(); return store.me; },
  'mailbox:list': () => store.mailboxes.map(publicMailbox),
  'mailbox:save': async (m) => {
    const box = {
      id: str(m.id, 40) || crypto.randomUUID(), label: str(m.label, 60) || str(m.fromEmail, 60), host: str(m.host, 255), port: Number(m.port) || 587,
      secure: !!m.secure, user: str(m.user, 255), fromName: str(m.fromName, 80), fromEmail: str(m.fromEmail, 255),
      perHour: Math.max(1, Math.min(1000, Number(m.perHour) || 50)), perDay: Math.max(1, Math.min(50000, Number(m.perDay) || 500)),
    };
    if (!box.host || !box.user || !EMAIL_RE.test(box.fromEmail)) throw new Error('Fill in host, username and a valid From email.');
    const old = store.mailboxes.find((x) => x.id === box.id);
    box.pass_enc = m.password ? enc(str(m.password, 500)) : old?.pass_enc;
    if (!box.pass_enc) throw new Error('Enter the SMTP password (or app password).');
    box.sent = old?.sent || [];
    await transport(box).verify(); // test the login before saving
    store.mailboxes = [...store.mailboxes.filter((x) => x.id !== box.id), box]; save();
    return publicMailbox(box);
  },
  'mailbox:delete': (id) => { store.mailboxes = store.mailboxes.filter((x) => x.id !== str(id, 40)); save(); return { ok: true }; },
  'campaign:get': () => summary(),
  'campaign:create': (c) => {
    if (engine.running) throw new Error('A campaign is already sending. Pause it first.');
    const html = str(c.html, 500000), subject = str(c.subject, 300), address = str(c.address, 300);
    if (!/\{\{\s*unsubscribe/.test(html)) throw new Error('Add {{unsubscribe}} to your email.');
    if (address.length < 8) throw new Error('Add your postal address (required by anti-spam laws).');
    if (c.consent !== true) throw new Error('Confirm the recipients agreed to hear from you.');
    const ids = (Array.isArray(c.mailbox_ids) ? c.mailbox_ids : []).map((x) => str(x, 40)).filter((id) => store.mailboxes.some((m) => m.id === id));
    if (!ids.length) throw new Error('Choose at least one mailbox.');
    const seen = new Set();
    const contacts = (Array.isArray(c.contacts) ? c.contacts : []).slice(0, 200000).map((x) => ({
      email: str(x.email, 254).trim().toLowerCase(), name: str(x.name, 120), fields: typeof x.fields === 'object' && x.fields ? x.fields : {}, status: 'queued',
    })).filter((x) => EMAIL_RE.test(x.email) && !seen.has(x.email) && seen.add(x.email));
    if (!contacts.length) throw new Error('No valid contacts.');
    store.campaign = { name: str(c.name, 80) || subject, subject, html, address, mailbox_ids: ids, contacts, rr: 0,
      delayMin: Math.max(2, Number(c.delayMin) || 20), delayMax: Math.max(2, Number(c.delayMax) || 60), status: 'ready', created_at: new Date().toISOString() };
    save();
    return summary();
  },
  'campaign:start': () => { runCampaign(); return { ok: true }; },
  'campaign:pause': () => { engine.paused = true; if (store.campaign) { store.campaign.status = 'paused'; save(); } return summary(); },
  'campaign:resume': () => { if (engine.running) { engine.paused = false; store.campaign.status = 'sending'; save(); } else runCampaign(); return summary(); },
  'campaign:discard': () => { if (engine.running) { engine.stopAsked = true; } store.campaign = null; save(); return { ok: true }; },
  'campaign:export': async () => {
    const c = store.campaign; if (!c) return { ok: false };
    const { filePath } = await dialog.showSaveDialog(win, { defaultPath: `${c.name.replace(/[^\w-]+/g, '_')}-results.csv` });
    if (!filePath) return { ok: false };
    const rows = [['email', 'name', 'status', 'sent_at', 'mailbox', 'error'], ...c.contacts.map((x) => [x.email, x.name, x.status, x.sent_at || '', x.via || '', x.error || ''])];
    fs.writeFileSync(filePath, rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n'));
    return { ok: true };
  },
  'open:dashboard': (where) => { const p = { dashboard: '/dashboard', analytics: '/analytics', billing: '/account/billing', help: '/docs' }[where] || '/dashboard'; shell.openExternal(`${SITE}${p}`); return { ok: true }; },
};
for (const [name, fn] of Object.entries(handlers)) {
  ipcMain.handle(name, async (e, arg) => {
    if (!win || e.sender !== win.webContents) throw new Error('blocked');
    try { return await fn(arg); } catch (err) { throw new Error(err.message || String(err)); }
  });
}

// ------------------------------------------------------------------ window
function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 940, minHeight: 640, backgroundColor: '#030711', title: 'Trackify Sender', show: false,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: true },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\/(www\.)?trackify\.email\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault());
});
app.whenReady().then(() => {
  load();
  if (store.campaign?.status === 'sending') store.campaign.status = 'paused'; // never auto-resume after a restart
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
