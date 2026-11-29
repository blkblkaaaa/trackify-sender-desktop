// Trackify Sender Desktop — window logic. Talks to the app only through window.trackify.
const $ = (id) => document.getElementById(id);
const call = (name, arg) => window.trackify.call(name, arg);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let state = { connected: false, me: null, mailboxes: [], contacts: [] };

const toast = (msg) => { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 4500); };
const errMsg = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// ------------------------------------------------------------------ navigation
function show(view) {
  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  $(`view-${state.connected ? view : 'connect'}`).classList.remove('hidden');
  document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  document.querySelector('.side nav').style.visibility = state.connected ? 'visible' : 'hidden';
  if (view === 'campaign') refreshCampaign();
  if (view === 'new') renderBoxChecks();
}
document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => show(b.dataset.goto)));

function renderAccount() {
  $('account').innerHTML = state.connected
    ? `<span>Connected as</span><b>${esc(state.me?.email || '')}</b><span>${esc((state.me?.plan || '').toUpperCase())} plan</span><br><button id="logout">Disconnect</button>`
    : '<span>Not connected</span>';
  const lo = $('logout');
  if (lo) lo.onclick = async () => { if (confirm('Disconnect this computer from Trackify?')) { await call('auth:logout'); state.connected = false; renderAccount(); show('campaign'); } };
}

// ------------------------------------------------------------------ connect (magic setup)
$('connect').onclick = async () => {
  $('connect').disabled = true;
  try {
    const { user_code } = await call('auth:start');
    $('code').textContent = user_code; $('code-box').classList.remove('hidden');
  } catch (e) { toast(errMsg(e)); $('connect').disabled = false; }
};

// ------------------------------------------------------------------ mailboxes
const PRESETS = {
  gmail: { host: 'smtp.gmail.com', port: 465, secure: true, perHour: 40, perDay: 400 },
  outlook: { host: 'smtp.office365.com', port: 587, secure: false, perHour: 30, perDay: 300 },
  hostinger: { host: 'smtp.hostinger.com', port: 465, secure: true, perHour: 20, perDay: 100 },
  brevo: { host: 'smtp-relay.brevo.com', port: 587, secure: false, perHour: 100, perDay: 300 },
  ses: { host: 'email-smtp.us-east-1.amazonaws.com', port: 587, secure: false, perHour: 200, perDay: 2000 },
};
document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
  const p = PRESETS[b.dataset.preset];
  $('b-host').value = p.host; $('b-port').value = p.port; $('b-secure').checked = p.secure; $('b-hour').value = p.perHour; $('b-day').value = p.perDay;
  if (!$('b-label').value) $('b-label').value = b.textContent;
}));
async function loadBoxes() {
  state.mailboxes = await call('mailbox:list');
  $('box-list').innerHTML = state.mailboxes.length ? state.mailboxes.map((m) => `
    <div class="item"><div class="grow"><b>${esc(m.label)}</b><span class="muted small">${esc(m.fromEmail)} · ${esc(m.host)}:${m.port} · ${m.perHour}/h, ${m.perDay}/day</span></div>
    <button class="btn ghost" data-edit="${m.id}">Edit</button><button class="btn danger" data-del="${m.id}">Remove</button></div>`).join('')
    : '<p class="muted">No mailbox yet. Add your first one →</p>';
  $('box-list').querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => { if (confirm('Remove this mailbox?')) { await call('mailbox:delete', b.dataset.del); loadBoxes(); } });
  $('box-list').querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => {
    const m = state.mailboxes.find((x) => x.id === b.dataset.edit);
    $('b-id').value = m.id; $('b-label').value = m.label; $('b-from').value = m.fromEmail; $('b-fromname').value = m.fromName || '';
    $('b-host').value = m.host; $('b-port').value = m.port; $('b-secure').checked = m.secure; $('b-user').value = m.user; $('b-pass').value = '';
    $('b-pass').placeholder = 'Leave empty to keep the saved password'; $('b-hour').value = m.perHour; $('b-day').value = m.perDay;
  });
}
$('box-form').onsubmit = async (e) => {
  e.preventDefault(); $('b-error').textContent = ''; $('b-save').disabled = true; $('b-save').textContent = 'Testing login…';
  try {
    await call('mailbox:save', { id: $('b-id').value, label: $('b-label').value, fromEmail: $('b-from').value, fromName: $('b-fromname').value, host: $('b-host').value,
      port: $('b-port').value, secure: $('b-secure').checked, user: $('b-user').value, password: $('b-pass').value, perHour: $('b-hour').value, perDay: $('b-day').value });
    $('box-form').reset(); $('b-id').value = ''; $('b-pass').placeholder = '••••••••'; toast('Mailbox connected ✓'); loadBoxes();
  } catch (err) { $('b-error').textContent = `Couldn't log in: ${errMsg(err)}`; }
  $('b-save').disabled = false; $('b-save').textContent = 'Test & save';
};

// ------------------------------------------------------------------ new campaign
function parseContacts(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (!lines.length) return [];
  const split = (l) => { const out = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if ((ch === ',' || ch === ';' || ch === '\t') && !q) { out.push(cur.trim()); cur = ''; } else cur += ch; } out.push(cur.trim()); return out; };
  const first = split(lines[0]).map((h) => h.toLowerCase());
  const hasHeader = first.includes('email');
  if (!hasHeader) return lines.flatMap((l) => (l.match(/[^\s,;<>"]+@[^\s,;<>"]+\.[a-z]{2,}/gi) || []).map((email) => ({ email, name: '', fields: {} })));
  const ei = first.indexOf('email'); const ni = first.findIndex((h) => ['name', 'full_name', 'fullname'].includes(h));
  return lines.slice(1).map((l) => { const c = split(l); const fields = {}; first.forEach((h, i) => { if (h) fields[h.replace(/[^a-z0-9_]/g, '_')] = c[i] || ''; }); return { email: c[ei] || '', name: ni >= 0 ? c[ni] : '', fields }; });
}
const updateCount = () => { state.contacts = parseContacts($('n-contacts').value); const v = state.contacts.filter((c) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c.email)).length; $('n-count').textContent = `${v} valid contact${v === 1 ? '' : 's'}`; };
$('n-contacts').addEventListener('input', updateCount);
$('n-file').addEventListener('change', async (e) => { const f = e.target.files[0]; if (!f) return; $('n-contacts').value = await f.text(); updateCount(); });
const preview = () => {
  const sample = state.contacts[0] || { email: 'anna@acme.com', name: 'Anna Smith', fields: {} };
  const first = (sample.name || 'Anna').split(' ')[0];
  const html = $('n-html').value.replace(/\{\{\s*unsubscribe(_url)?\s*\}\}/gi, '#').replace(/\{\{\s*first_name\s*\}\}/gi, esc(first)).replace(/\{\{\s*name\s*\}\}/gi, esc(sample.name)).replace(/\{\{\s*email\s*\}\}/gi, esc(sample.email))
    .replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (m, k) => esc(sample.fields?.[k] ?? ''));
  $('n-preview').srcdoc = `<base target="_blank"><div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;padding:16px;color:#111">${html}<div style="margin-top:24px;font-size:12px;color:#888">${esc($('n-address').value)} · <a href="#">Unsubscribe</a></div></div>`;
};
['n-html', 'n-address', 'n-contacts'].forEach((id) => $(id).addEventListener('input', preview));
function renderBoxChecks() {
  $('n-boxes').innerHTML = state.mailboxes.length ? state.mailboxes.map((m) => `<label class="check"><input type="checkbox" value="${m.id}" checked> ${esc(m.label)} <span class="muted small">&nbsp;${esc(m.fromEmail)} · ${m.perHour}/h</span></label>`).join('')
    : '<p class="muted">Add a mailbox first (Mailboxes tab).</p>';
  preview();
}
$('n-create').onclick = async () => {
  $('n-error').textContent = '';
  try {
    const mailbox_ids = [...$('n-boxes').querySelectorAll('input:checked')].map((i) => i.value);
    const s = await call('campaign:create', { name: $('n-name').value, subject: $('n-subject').value, html: $('n-html').value, address: $('n-address').value,
      consent: $('n-consent').checked, mailbox_ids, contacts: state.contacts, delayMin: $('n-min').value, delayMax: $('n-max').value });
    toast(`Campaign ready: ${s.total} contacts`); show('campaign');
  } catch (e) { $('n-error').textContent = errMsg(e); }
};

// ------------------------------------------------------------------ campaign
function renderCampaign(s) {
  $('campaign-empty').classList.toggle('hidden', !!s); $('campaign-card').classList.toggle('hidden', !s);
  if (!s) return;
  $('c-name').textContent = s.name; $('c-subject').textContent = s.subject;
  const label = { ready: 'Ready', sending: 'Sending', paused: 'Paused', done: 'Done' }[s.status] || s.status;
  $('c-status').textContent = label; $('c-status').className = `pill ${s.status}`;
  const done = s.total - s.queued; $('c-bar').style.width = `${s.total ? (done / s.total) * 100 : 0}%`;
  ['sent', 'queued', 'bounced', 'failed', 'skipped'].forEach((k) => { $(`s-${k}`).textContent = s[k]; });
  $('c-start').classList.toggle('hidden', s.status === 'sending' || s.status === 'done');
  $('c-start').textContent = s.status === 'paused' ? 'Resume' : 'Start sending';
  $('c-pause').classList.toggle('hidden', s.status !== 'sending');
}
async function refreshCampaign() { renderCampaign(await call('campaign:get')); }
$('c-start').onclick = async () => { const s = await call('campaign:get'); await call(s?.status === 'paused' ? 'campaign:resume' : 'campaign:start'); setTimeout(refreshCampaign, 300); };
$('c-pause').onclick = async () => renderCampaign(await call('campaign:pause'));
$('c-export').onclick = () => call('campaign:export');
$('c-discard').onclick = async () => { if (confirm('Discard this campaign and its progress? Emails already sent are not affected.')) { await call('campaign:discard'); refreshCampaign(); } };
$('open-dash').onclick = () => call('open:dashboard', 'dashboard');

// ------------------------------------------------------------------ live log + events
const addLog = (l) => {
  const cls = { sent: 'r-sent', bounce: 'r-bounce', error: 'r-error', wait: 'r-wait' }[l.kind] || '';
  const txt = { sent: 'Sent', bounce: 'Bounced', error: 'Error', wait: 'Waiting' }[l.kind] || l.kind;
  const tr = document.createElement('tr');
  tr.innerHTML = `<td class="muted">${new Date().toLocaleTimeString()}</td><td class="${cls}">${txt}</td><td>${esc(l.email || '')}</td><td class="muted">${esc(l.via || '')}</td><td class="muted small">${esc(l.text || '')}</td>`;
  const body = $('log-body'); body.prepend(tr); while (body.children.length > 500) body.lastChild.remove();
};
window.trackify.on(({ channel, payload }) => {
  if (channel === 'auth') {
    if (payload.connected) { state.connected = true; state.me = payload.me; $('code-box').classList.add('hidden'); toast('Connected to Trackify ✓'); renderAccount(); loadBoxes(); show('mailboxes'); }
    else { state.connected = false; $('connect').disabled = false; $('code-box').classList.add('hidden'); if (payload.expired) toast('The code expired. Click Connect again.'); renderAccount(); show('campaign'); }
  }
  if (channel === 'campaign') renderCampaign(payload);
  if (channel === 'log') addLog(payload);
});

// ------------------------------------------------------------------ start
(async () => {
  const info = await call('app:info');
  state.connected = info.connected; state.me = info.me;
  if (!info.secure) toast('Secure storage is unavailable on this computer — passwords cannot be saved.');
  renderAccount();
  if (state.connected) { call('auth:refresh').then((me) => { state.me = me; renderAccount(); }).catch(() => {}); await loadBoxes(); }
  show('campaign');
})();
