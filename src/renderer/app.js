// Trackify Sender Desktop v1.3 — window logic. Talks to the app only through window.trackify.
const $ = (id) => document.getElementById(id);
const call = (name, arg) => window.trackify.call(name, arg);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const errMsg = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const fmt = (n) => Number(n || 0).toLocaleString();
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const ago = (d) => { const s = Math.round((Date.now() - new Date(d)) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`; };
const S = { activated: false, me: null, mailboxes: [], lists: [], templates: [], view: 'overview', logCampaign: '' };
const toast = (msg) => { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 4500); };
const modal = (title, html, wide = false) => { $('modal-title').textContent = title; $('modal-body').innerHTML = html; $('modal').querySelector('.modal-card').classList.toggle('wide', wide); $('modal').classList.remove('hidden'); };
$('modal-close').onclick = () => $('modal').classList.add('hidden');

// ------------------------------------------------------------------ navigation
function show(view) {
  view = { plan: 'settings', dashboard: 'overview' }[view] || view;
  if (!document.getElementById(`view-${view}`)) view = 'overview';
  S.view = view;
  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  $(`view-${S.activated ? view : 'activate'}`).classList.remove('hidden');
  document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b.dataset.view === view || (view === 'new' && b.dataset.view === 'campaigns') || (view === 'log' && b.dataset.view === 'reports') || (view === 'plan' && b.dataset.view === 'settings')));
  $('main').scrollTop = 0;
  $('side').querySelector('nav').style.visibility = S.activated ? 'visible' : 'hidden';
  if (!S.activated) return;
  ({ overview: loadOverview, reports: loadDashboard, campaigns: loadCampaigns, new: openWizard, lists: loadLists, templates: loadTemplates, mailboxes: loadBoxes, log: loadLog,
     settings: loadSettings, plan: loadSettings, deliverability: loadDeliverability, replies: loadReplies }[view] || (() => {}))();
}
document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
document.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); if (g) { e.preventDefault(); if (g.dataset.goto === 'log') S.logCampaign = g.dataset.camp || ''; show(g.dataset.goto); } });
function renderAccount() {
  $('ws').innerHTML = S.activated ? `<span class="ws-dot"></span><span class="ws-name">${esc(S.me?.email || 'My account')}</span><span class="ws-plan">${esc((S.me?.plan || '').toUpperCase())}${S.me?.limits?.gold ? ' ★' : ''}</span>` : '';
  $('account').innerHTML = S.activated ? '<button id="logout">Sign out of this computer</button>' : '<span>Not activated</span>';
  const lo = $('logout'); if (lo) lo.onclick = async () => { if (confirm('Sign out? You will need your activation key again.')) { await call('auth:logout'); S.activated = false; renderAccount(); show('overview'); } };
}

// ------------------------------------------------------------------ activation
$('act-key').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 27); });
$('act-get').onclick = (e) => { e.preventDefault(); call('open:site', 'key'); };
$('act-go').onclick = async () => {
  $('act-err').textContent = ''; $('act-go').disabled = true; $('act-go').textContent = 'Activating…';
  try { const r = await call('auth:activate', $('act-key').value); S.activated = true; S.me = r.me; renderAccount(); toast('Activated ✓ Welcome to Trackify Sender'); await refreshShared(); show(S.mailboxes.length ? 'overview' : 'mailboxes'); }
  catch (e) { $('act-err').textContent = errMsg(e); }
  $('act-go').disabled = false; $('act-go').textContent = 'Activate';
};

async function refreshShared() { [S.mailboxes, S.lists, S.templates] = await Promise.all([call('mailbox:list'), call('list:all'), call('template:all')]); }

// ------------------------------------------------------------------ dashboard
async function loadDashboard() {
  $('kpis').innerHTML = '<div class="kpi"><span>Loading…</span></div>';
  const d = await call('stats:dashboard');
  const tot = d.campaigns.reduce((a, c) => ({ sent: a.sent + c.sent, opens: a.opens + (c.remote?.unique_opens || 0), clicks: a.clicks + (c.remote?.unique_clicks || 0), bounced: a.bounced + c.bounced, reached: a.reached + c.total - c.active - c.skipped }), { sent: 0, opens: 0, clicks: 0, bounced: 0, reached: 0 });
  const people = d.campaigns.reduce((t, c) => t + c.total - c.active, 0) || 0;
  const sentToday = d.mailboxes.reduce((t, m) => t + m.sentToday, 0);
  $('kpis').innerHTML = [
    ['Emails sent', fmt(tot.sent), `${fmt(sentToday)} today`], ['People opened', fmt(tot.opens), `${pct(tot.opens, people)} open rate`], ['People clicked', fmt(tot.clicks), `${pct(tot.clicks, people)} click rate`],
    ['Bounced', fmt(tot.bounced), `${pct(tot.bounced, people)} of contacts`],
    d.limits ? (d.limits.gold ? ['Daily limit', '∞', 'Unlock Everything ★'] : ['Plan limit today', `${fmt(d.limits.used_today)}`, `of ${fmt(d.limits.daily)} new recipients`]) : ['Running campaigns', fmt(d.campaigns.filter((c) => ['running', 'scheduled'].includes(c.status)).length), `${d.campaigns.length} total`],
  ].map(([l, v, s]) => `<div class="kpi"><span>${l}</span><b>${v}</b><small>${s}</small></div>`).join('');
  // chart: opens per day (14 days), all campaigns
  const days = [...Array(14)].map((_, i) => new Date(Date.now() - (13 - i) * 864e5).toISOString().slice(0, 10));
  const series = days.map((day) => d.campaigns.reduce((t, c) => t + (c.remote?.daily?.[day] || 0), 0));
  const max = Math.max(1, ...series);
  $('chart').innerHTML = series.map((v, i) => `<div class="bar" style="height:${Math.max(2, (v / max) * 100)}%" data-v="${v}"><span>${days[i].slice(8)}</span></div>`).join('');
  $('recent').innerHTML = d.recent.length ? d.recent.map((r) => `<li><span class="dot ${r.kind}"></span><span style="flex:1">${esc(r.email || 'Someone')} ${r.kind === 'click' ? 'clicked' : 'opened'} <span class="muted">· ${esc(r.campaign)}</span></span><span class="muted small">${ago(r.at)}</span></li>`).join('') : '<li class="muted">No opens yet.</li>';
  $('dash-table').innerHTML = d.campaigns.length ? `<table class="t"><thead><tr><th>Campaign</th><th>Status</th><th>Contacts</th><th>Sent</th><th>Opened</th><th>Clicked</th><th>Replied</th><th>Bounced</th></tr></thead><tbody>${
    d.campaigns.map((c) => { const reached = c.total - c.active || c.sent; return `<tr><td><b>${esc(c.name)}</b><div class="muted small">${esc(c.list_name || '')} · ${c.steps} step${c.steps > 1 ? 's' : ''}</div></td><td><span class="pill ${c.status}">${c.status}</span></td><td>${fmt(c.total)}</td><td>${fmt(c.sent)}</td><td>${fmt(c.remote?.unique_opens || 0)} <span class="muted small">${pct(c.remote?.unique_opens || 0, reached)}</span></td><td>${fmt(c.remote?.unique_clicks || 0)} <span class="muted small">${pct(c.remote?.unique_clicks || 0, reached)}</span></td><td>${fmt(c.replied)} <span class="muted small">${pct(c.replied, reached)}</span></td><td>${fmt(c.bounced)}</td></tr>`; }).join('')}</tbody></table>` : '<p class="muted">No campaigns yet.</p>';
  const ab = Object.entries(d.ab);
  $('ab-card').classList.toggle('hidden', !ab.length);
  $('ab').innerHTML = ab.map(([id, r]) => { const c = d.campaigns.find((x) => x.id === id); const ra = r.a.sent ? r.a.opened / r.a.sent : 0; const rb = r.b.sent ? r.b.opened / r.b.sent : 0; const w = ra === rb ? '' : ra > rb ? 'A' : 'B';
    return `<p><b>${esc(c?.name || '')}</b></p><table class="t"><tr><th></th><th>Subject</th><th>Sent</th><th>Open rate</th></tr><tr><td>A ${w === 'A' ? '🏆' : ''}</td><td>${esc(r.a.subject)}</td><td>${r.a.sent}</td><td>${pct(r.a.opened, r.a.sent)}</td></tr><tr><td>B ${w === 'B' ? '🏆' : ''}</td><td>${esc(r.b.subject)}</td><td>${r.b.sent}</td><td>${pct(r.b.opened, r.b.sent)}</td></tr></table>`; }).join('');
  loadReportsExtra().catch(() => {});
  $('box-usage').innerHTML = d.mailboxes.length ? d.mailboxes.map((m) => `<div class="row between" style="margin-bottom:8px"><span>${esc(m.label)} <span class="muted small">${esc(m.fromEmail)}</span></span><span class="muted small">${m.sentToday} / ${m.dayCap} today${m.warmup.on ? ` (warm-up day ${m.warmDay})` : ''} · ${m.sentHour} / ${m.perHour} this hour${m.open ? '' : ' · outside sending hours'}</span></div><div class="progress" style="margin:0 0 10px"><div style="width:${Math.min(100, (m.sentToday / Math.max(1, m.dayCap)) * 100)}%"></div></div>`).join('') : '<p class="muted">No mailboxes yet. <a href="#" data-goto="mailboxes">Add one</a>.</p>';
}
$('dash-refresh').onclick = loadDashboard;
async function loadReportsExtra() {
  const r = await call('reports:get');
  $('rep-boxes').innerHTML = r.mailboxes.length ? `<table class="t"><thead><tr><th>Mailbox</th><th>Sent today</th><th>Sent 7 days</th><th>Contacted</th><th>Replied</th><th>Reply rate</th><th>Bounced</th><th>Replies</th></tr></thead><tbody>${r.mailboxes.map((m) =>
    `<tr><td><b>${esc(m.label)}</b><div class="muted small">${esc(m.fromEmail)}</div></td><td>${fmt(m.sentToday)} / ${fmt(m.dayCap)}</td><td>${fmt(m.sent7)}</td><td>${fmt(m.contacted)}</td><td>${fmt(m.replied)}</td><td>${pct(m.replied, m.contacted)}</td><td>${fmt(m.bounced)} <span class="muted small">${pct(m.bounced, m.contacted)}</span></td><td>${m.imap.on ? (m.imap.error ? '<span class="r-error">error</span>' : '<span class="r-sent">on</span>') : '<span class="muted">off</span>'}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No mailboxes yet.</p>';
}

// ------------------------------------------------------------------ campaigns
async function loadCampaigns() {
  const list = await call('campaign:all');
  $('camp-list').innerHTML = (list.length ? '<div class="row between" style="margin-bottom:12px"><span></span><button class="btn primary" data-goto="new">＋ New campaign</button></div>' : '') + (list.length ? list.map((c) => {
    const done = c.total - c.active; const p = c.total ? Math.round((done / c.total) * 100) : 0;
    const when = c.status === 'scheduled' && c.schedule?.startAt ? ` · starts ${new Date(c.schedule.startAt).toLocaleString()}` : '';
    const why = c.status === 'paused' && c.pause_reason ? ` · ${({ app_closed: 'paused when the app was closed', login: 'mailbox login failed', user: 'paused by you' })[c.pause_reason] || ''}` : '';
    return `<div class="camp"><div class="row between"><div><b>${esc(c.name)}</b> <span class="pill ${c.status}">${c.status}</span><span class="muted small">${why}</span><div class="meta">${esc(c.list_name || '')} · ${fmt(c.total)} contacts · ${c.steps} step${c.steps > 1 ? 's' : ''}${c.ab ? ' · A/B subject' : ''}${when}</div></div>
      <div class="row gap">${['draft', 'paused'].includes(c.status) ? `<button class="btn primary" data-start="${c.id}">${c.status === 'draft' ? 'Launch' : 'Resume'}</button>` : ''}${['running', 'scheduled'].includes(c.status) ? `<button class="btn ghost" data-pause="${c.id}">Pause</button>` : ''}
      <button class="btn ghost" data-goto="log" data-camp="${esc(c.name)}">Activity</button><button class="btn ghost" data-export="${c.id}">Export CSV</button><button class="btn danger" data-del="${c.id}">Delete</button></div></div>
      <div class="bar2"><div style="width:${p}%"></div></div>
      <div class="meta">Sent ${fmt(c.sent)} · in sequence ${fmt(c.active)} · <b class="ok-t">replied ${fmt(c.replied)}</b> · finished ${fmt(c.done)} · bounced ${fmt(c.bounced)} · unsubscribed ${fmt(c.unsubscribed)} · failed ${fmt(c.failed)}</div></div>`;
  }).join('') : '<div class="card center"><h2>No campaigns yet</h2><p class="muted">Create your first campaign in a few steps.</p><button class="btn primary" data-goto="new">New campaign</button></div>');
  $('camp-list').querySelectorAll('[data-start]').forEach((b) => b.onclick = async () => { try { const c = await call('campaign:start', b.dataset.start); toast(c.status === 'scheduled' ? 'Campaign scheduled' : 'Campaign launched — keep the app open'); loadCampaigns(); } catch (e) { toast(errMsg(e)); } });
  $('camp-list').querySelectorAll('[data-pause]').forEach((b) => b.onclick = async () => { await call('campaign:pause', b.dataset.pause); loadCampaigns(); });
  $('camp-list').querySelectorAll('[data-export]').forEach((b) => b.onclick = () => call('campaign:export', b.dataset.export));
  $('camp-list').querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => { if (confirm('Delete this campaign from this computer? Emails already sent are not affected.')) { await call('campaign:delete', b.dataset.del); loadCampaigns(); } });
}

// ------------------------------------------------------------------ wizard
const W = { step: 1, editors: [], attachments: [] };
function stepCard(i, data = {}) {
  const div = document.createElement('div'); div.className = 'step-card';
  div.innerHTML = `<div class="step-head"><span class="step-num">Step ${i + 1}</span>
    ${i === 0 ? '<span class="muted small">Sent first</span>' : `<span class="muted small">Wait</span><input type="number" min="1" max="60" value="${data.delayDays || 3}" class="w-delay" style="width:70px"><span class="muted small">days, then send</span>
      <select class="w-cond"><option value="not_opened">only if not opened</option><option value="not_clicked">only if not clicked</option><option value="always">to everyone still in the sequence</option><option value="opened">only if opened</option></select>
      <button class="btn danger w-remove" style="margin-left:auto">Remove</button>`}
    <button class="btn ghost w-tpl" ${i === 0 ? 'style="margin-left:auto"' : ''}>Use template</button></div>
    <label>Subject ${i > 0 ? '<span class="muted small">(leave empty to reply in the same thread: "Re: …")</span>' : ''}<input class="w-subject" value="${esc(data.subject || '')}" placeholder="${i === 0 ? 'Quick question, {{first_name}}' : 'Re: previous subject'}"></label>
    ${i === 0 ? `<label>A/B test — subject B <span class="muted small">(optional, half of your contacts get it)</span><input class="w-subjectB" value="${esc(data.subjectB || '')}" placeholder="Leave empty for no A/B test"></label>` : ''}
    <div class="w-editor"></div>`;
  if (i > 0) div.querySelector('.w-cond').value = data.condition || 'not_opened';
  const editor = window.createEditor(data.html, { onChange: () => {} });
  div.querySelector('.w-editor').appendChild(editor.el);
  div.querySelector('.w-tpl').onclick = () => pickTemplate((t) => { editor.setHtml(t.html); if (t.subject) div.querySelector('.w-subject').value = t.subject; });
  const rm = div.querySelector('.w-remove'); if (rm) rm.onclick = () => { const idx = W.editors.findIndex((x) => x.div === div); W.editors.splice(idx, 1); div.remove(); renumber(); };
  W.editors.push({ div, editor });
}
function renumber() { W.editors.forEach((x, i) => { x.div.querySelector('.step-num').textContent = `Step ${i + 1}`; }); }
function readSteps() {
  return W.editors.map(({ div, editor }, i) => ({ subject: div.querySelector('.w-subject').value, subjectB: i === 0 ? div.querySelector('.w-subjectB').value : '', html: editor.getHtml(),
    delayDays: i === 0 ? 0 : Number(div.querySelector('.w-delay').value), condition: i === 0 ? 'always' : div.querySelector('.w-cond').value }));
}
async function openWizard() {
  await refreshShared();
  if (!W.started) {
    W.started = true; W.editors = []; $('w-steps').innerHTML = '';
    stepCard(0); $('w-steps').appendChild(W.editors[0].div);
    $('w-tz').value = Intl.DateTimeFormat().resolvedOptions().timeZone;
    $('w-days').innerHTML = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d, i) => `<label><input type="checkbox" value="${i + 1}" ${i < 5 ? 'checked' : ''}><span>${d}</span></label>`).join('');
  }
  $('w-list').innerHTML = S.lists.length ? S.lists.map((l) => `<option value="${l.id}">${esc(l.name)} — ${fmt(l.count)} contacts</option>`).join('') : '<option value="">No lists yet — create one in Contact lists</option>';
  const cap = boxCap();
  $('w-boxcap').textContent = Number.isFinite(cap) && S.mailboxes.length > cap ? `Your plan sends from ${cap} mailbox${cap === 1 ? '' : 'es'} (the first in your list). Unlock Everything removes this limit.` : '';
  $('w-boxes').innerHTML = S.mailboxes.length ? S.mailboxes.map((m, i) => { const locked = i >= cap; return `<label class="check ${locked ? 'locked' : ''}"><input type="checkbox" value="${m.id}" ${locked ? 'disabled' : 'checked'}> ${esc(m.label)} <span class="muted small">&nbsp;${esc(m.fromEmail)} · ${m.perHour}/h · ${m.dayCap}/day${m.warmup.on ? ' · warm-up' : ''}${m.hours.on ? ` · ${m.hours.from}:00–${m.hours.to}:00` : ''}${m.weight > 1 ? ` · weight ${m.weight}` : ''}${locked ? ' · 🔒 plan limit' : ''}</span></label>`; }).join('') : '<p class="muted">Add a mailbox first (Mailboxes).</p>';
  wizGo(W.step);
}
$('w-addstep').onclick = () => { if (W.editors.length >= 8) return toast('Up to 8 steps'); const tpl = window.TRACKIFY_TEMPLATES.find((t) => t.id === 'follow-up'); stepCard(W.editors.length, { html: tpl.html, delayDays: 3, condition: 'not_opened' }); $('w-steps').appendChild(W.editors[W.editors.length - 1].div); };
$('w-start').onchange = () => $('w-startat').classList.toggle('hidden', $('w-start').value !== 'later');
$('w-attach').onclick = async () => { try { const files = await call('attach:pick'); W.attachments = files; $('w-attlist').textContent = files.map((f) => `${f.name} (${Math.round(f.size / 1024)} KB)`).join(', ') || 'No files'; } catch (e) { toast(errMsg(e)); } };
function wizGo(n) {
  W.step = n;
  document.querySelectorAll('.wiz').forEach((w) => w.classList.toggle('hidden', Number(w.dataset.step) !== n));
  document.querySelectorAll('#wiz-nav button').forEach((b) => b.classList.toggle('active', Number(b.dataset.wiz) === n));
  $('w-prev').style.visibility = n > 1 ? 'visible' : 'hidden'; $('w-next').style.visibility = n < 4 ? 'visible' : 'hidden';
  if (n === 4) review();
}
document.querySelectorAll('#wiz-nav button').forEach((b) => b.onclick = () => wizGo(Number(b.dataset.wiz)));
$('w-prev').onclick = () => wizGo(Math.max(1, W.step - 1)); $('w-next').onclick = () => wizGo(Math.min(4, W.step + 1));

// pre-send content check (inspired by spam-checkers in cold email tools)
const SPAM = ['free', '100% free', 'act now', 'buy now', 'click here', 'limited time', 'urgent', 'winner', 'guarantee', 'risk-free', 'no obligation', 'earn money', 'make money', 'cash', 'cheap', 'discount', 'order now', 'special promotion', 'congratulations', 'double your', 'once in a lifetime', '$$$', 'miracle', 'unsecured credit'];
function checkContent(steps, address) {
  const issues = []; let score = 100;
  const add = (lvl, text, pts) => { issues.push([lvl, text]); score -= pts; };
  steps.forEach((s, i) => {
    const n = `Step ${i + 1}`; const text = s.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); const subj = s.subject || '';
    if (i === 0 && !subj.trim()) add('bad', `${n}: subject is empty`, 25);
    if (subj.length > 70) add('warn', `${n}: subject is long (${subj.length} chars) — aim for under 50`, 5);
    if (/[A-Z]{6,}/.test(subj) || (subj.match(/!/g) || []).length > 1) add('warn', `${n}: avoid CAPS and multiple "!" in the subject`, 6);
    const hits = SPAM.filter((w) => `${subj} ${text}`.toLowerCase().includes(w)); if (hits.length) add('warn', `${n}: spam-trigger words: ${hits.slice(0, 5).join(', ')}`, Math.min(15, hits.length * 4));
    const links = (s.html.match(/href=/gi) || []).length - 1; if (links > 3) add('warn', `${n}: ${links} links — 1–3 is safest for cold email`, 6);
    if (/bit\.ly|tinyurl|goo\.gl|t\.co\//i.test(s.html)) add('bad', `${n}: public link shorteners hurt deliverability`, 12);
    const imgs = (s.html.match(/<img/gi) || []).length; if (imgs && text.length < 200) add('warn', `${n}: mostly images and little text`, 8);
    if (!/\{\{\s*unsubscribe/.test(s.html)) add('bad', `${n}: missing {{unsubscribe}} link`, 20);
    if (text.split(' ').length > 220) add('warn', `${n}: long email (${text.split(' ').length} words) — short emails get more replies`, 4);
    if (i === 0 && !/\{\{\s*(first_name|name)/.test(s.html + subj)) add('warn', `${n}: not personalised — add {{first_name}}`, 4);
  });
  if ((address || '').length < 8) add('bad', 'Postal address missing (required in the footer)', 10);
  if (!issues.length) issues.push(['ok', 'Looks great — no issues found']);
  return { score: Math.max(0, score), issues };
}
async function review() {
  const steps = readSteps(); const list = S.lists.find((l) => l.id === $('w-list').value);
  const { score, issues } = checkContent(steps, $('w-address').value);
  const color = score >= 80 ? 'var(--green)' : score >= 60 ? 'var(--amber)' : 'var(--red)';
  $('w-score').innerHTML = `<div class="score"><div class="ring" style="border:4px solid ${color};color:${color}">${score}</div><div><b style="font-size:16px">${score >= 80 ? 'Ready to send' : score >= 60 ? 'Could be better' : 'Fix these first'}</b><div class="muted small">Content & compliance score</div></div></div>`;
  $('w-issues').innerHTML = issues.map(([l, t]) => `<li class="${l}">${l === 'ok' ? '✓' : l === 'warn' ? '⚠' : '✕'} ${esc(t)}</li>`).join('');
  const boxes = [...$('w-boxes').querySelectorAll('input:checked')].length; const days = [...$('w-days').querySelectorAll('input:checked')].map((x) => x.nextElementSibling.textContent).join(', ');
  const lim = S.me?.limits; const left = lim && !lim.gold ? Math.max(0, lim.daily - lim.used_today) : null;
  $('w-summary').innerHTML = `<p>${list ? `<b>${fmt(list.count)}</b> contacts from <b>${esc(list.name)}</b>` : '<span class="error">No list selected</span>'} · <b>${steps.length}</b> step${steps.length > 1 ? 's' : ''}${steps[0].subjectB ? ' · A/B subject test' : ''}<br>${boxes} mailbox${boxes === 1 ? '' : 'es'} · ${esc($('w-rotation').selectedOptions[0]?.text.split(' —')[0] || '')} rotation · ${days} ${$('w-from').value}:00–${$('w-to').value}:00 (${esc($('w-tz').value)})<br>${$('w-start').value === 'later' ? `Starts ${esc($('w-startat').value.replace('T', ' '))}` : 'Starts when you launch'}${W.attachments.length ? ` · ${W.attachments.length} attachment(s)` : ''}${left != null ? `<br>Plan limit: <b>${fmt(left)}</b> new recipients left today — the rest continue automatically on the next days.` : ''}</p>`;
}
['w-address'].forEach((id) => $(id).addEventListener('input', () => W.step === 4 && review()));
$('w-test').onclick = async () => {
  const steps = readSteps(); const box = [...$('w-boxes').querySelectorAll('input:checked')][0]?.value;
  try { await call('mailbox:test', { id: box, to: $('w-testto').value, subject: steps[0].subject, html: steps[0].html }); toast('Test sent — check your inbox (and spam folder)'); } catch (e) { toast(errMsg(e)); }
};
$('w-create').onclick = async () => {
  $('w-err').textContent = '';
  try {
    const c = await call('campaign:create', { name: $('w-name').value, list_id: $('w-list').value, steps: readSteps(), address: $('w-address').value, consent: $('w-consent').checked,
      mailbox_ids: [...$('w-boxes').querySelectorAll('input:checked')].map((i) => i.value), rotation: $('w-rotation').value, delayMin: $('w-min').value, delayMax: $('w-max').value, attachments: W.attachments,
      schedule: { startAt: $('w-start').value === 'later' && $('w-startat').value ? new Date($('w-startat').value).toISOString() : null, days: [...$('w-days').querySelectorAll('input:checked')].map((x) => Number(x.value)), from: $('w-from').value, to: $('w-to').value, tz: $('w-tz').value } });
    W.started = false; W.step = 1; W.attachments = []; $('w-attlist').textContent = '';
    toast(`Campaign "${c.name}" created — click Launch when ready`); show('campaigns');
  } catch (e) { $('w-err').textContent = errMsg(e); }
};

// ------------------------------------------------------------------ templates
const tplPreview = (html) => `<div class="tpl-prev"><iframe sandbox="" tabindex="-1" srcdoc="${esc(`<!doctype html><html><body style='margin:0;padding:10px;font:14px/1.6 Arial,sans-serif;color:#111;background:#fff'>${String(html).replace(/\{\{\s*first_name\s*\}\}/gi, 'Alex').replace(/\{\{\s*company\s*\}\}/gi, 'Acme').replace(/\{\{\s*unsubscribe\s*\}\}/gi, '#')}</body></html>`)}"></iframe></div>`;
const allTemplates = () => [...S.templates.map((t) => ({ ...t, tag: 'My templates', saved: true })), ...window.TRACKIFY_TEMPLATES];
function pickTemplate(onPick) {
  const all = allTemplates(); let filter = 'All';
  const tags = ['All', ...new Set(all.map((t) => t.tag))];
  modal('Choose a template', `<div class="presets" id="pk-filters">${tags.map((t) => `<button class="chip ${t === 'All' ? 'on' : ''}" data-f="${esc(t)}">${esc(t)}</button>`).join('')}</div><div class="tpl-grid" id="pk-grid"></div>`);
  const draw = () => {
    $('pk-grid').innerHTML = all.map((t, i) => (filter === 'All' || t.tag === filter ? `<div class="tpl">${tplPreview(t.html)}<div class="body"><div class="tag">${esc(t.tag)}</div><b>${esc(t.name)}</b><div class="row gap" style="margin-top:8px"><button class="btn primary" data-pick="${i}">Use this</button></div></div></div>` : '')).join('');
    $('pk-grid').querySelectorAll('[data-pick]').forEach((b) => b.onclick = () => { onPick(all[Number(b.dataset.pick)]); $('modal').classList.add('hidden'); });
  };
  $('pk-filters').querySelectorAll('[data-f]').forEach((b) => b.onclick = () => { filter = b.dataset.f; $('pk-filters').querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b)); draw(); });
  draw();
}
function editTemplate(t) {
  // Built-in templates are copied into "My templates"; saved ones are updated in place.
  modal(t?.saved ? 'Edit template' : t ? `Customise “${t.name}”` : 'New template',
    `<div class="grid2 tight"><label>Template name<input id="te-name" value="${esc(t?.saved ? t.name : t ? `${t.name} (my version)` : '')}" placeholder="Spring newsletter"></label><label>Subject<input id="te-subject" value="${esc(t?.subject || '')}" placeholder="Leave empty for a reply in the same thread"></label></div>
     <p class="muted small">Tip: click any button, link or image in the email to change its link, text or colours. Use 👁 Preview to check desktop and mobile.</p>
     <div id="te-editor"></div><div class="row gap" style="margin-top:12px"><button class="btn primary" id="te-save">Save template</button><span class="muted small">Saved templates appear under “My templates” and in every campaign step.</span></div><p class="error" id="te-err"></p>`, true);
  const ed = window.createEditor(t?.html || ''); $('te-editor').appendChild(ed.el);
  $('te-save').onclick = async () => {
    const html = ed.getHtml();
    if (!/\{\{\s*unsubscribe/.test(html)) { $('te-err').textContent = 'Keep an {{unsubscribe}} link in the email (required to send it).'; return; }
    await call('template:save', { id: t?.saved ? t.id : '', name: $('te-name').value || 'My template', subject: $('te-subject').value, html });
    $('modal').classList.add('hidden'); toast('Template saved'); loadTemplates();
  };
}
let tplFilter = 'All';
async function loadTemplates() {
  S.templates = await call('template:all');
  const all = allTemplates();
  const tags = ['All', ...new Set(all.map((t) => t.tag))];
  if (!tags.includes(tplFilter)) tplFilter = 'All';
  $('tpl-filters').innerHTML = tags.map((t) => `<button class="chip ${t === tplFilter ? 'on' : ''}" data-f="${esc(t)}">${esc(t)}${t === 'All' ? ` · ${all.length}` : ''}</button>`).join('');
  $('tpl-filters').querySelectorAll('[data-f]').forEach((b) => b.onclick = () => { tplFilter = b.dataset.f; loadTemplates(); });
  $('tpl-grid').innerHTML = all.map((t, i) => (tplFilter === 'All' || t.tag === tplFilter ? `<div class="tpl">${tplPreview(t.html)}<div class="body"><div class="row between"><div class="tag">${esc(t.tag)}</div>${t.kind ? `<span class="muted small">${t.kind === 'designed' ? 'Designed' : 'Plain text style'}</span>` : ''}</div><b>${esc(t.name)}</b><p class="muted small">${esc(t.subject || 'Reply in the same thread')}</p>
    <div class="row gap"><button class="btn ${t.saved ? 'ghost' : 'primary'}" data-tedit="${i}">${t.saved ? 'Edit' : 'Customise'}</button>${t.saved ? `<button class="btn danger" data-tdel="${t.id}">Delete</button>` : ''}</div></div></div>` : '')).join('');
  $('tpl-grid').querySelectorAll('[data-tedit]').forEach((b) => b.onclick = () => editTemplate(all[Number(b.dataset.tedit)]));
  $('tpl-grid').querySelectorAll('[data-tdel]').forEach((b) => b.onclick = async () => { if (confirm('Delete this template?')) { await call('template:delete', b.dataset.tdel); loadTemplates(); } });
}
$('t-new').onclick = () => editTemplate(null);

// ------------------------------------------------------------------ lists
function parseContacts(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim()); if (!lines.length) return [];
  const split = (l) => { const out = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if ((ch === ',' || ch === ';' || ch === '\t') && !q) { out.push(cur.trim()); cur = ''; } else cur += ch; } out.push(cur.trim()); return out; };
  const head = split(lines[0]).map((h) => h.toLowerCase().trim());
  if (!head.includes('email')) return lines.flatMap((l) => (l.match(/[^\s,;<>"]+@[^\s,;<>"]+\.[a-z]{2,}/gi) || []).map((email) => ({ email, name: '', fields: {} })));
  const ei = head.indexOf('email'); const ni = head.findIndex((h) => ['name', 'full_name', 'fullname', 'first_name'].includes(h));
  return lines.slice(1).map((l) => { const c = split(l); const fields = {}; head.forEach((h, i) => { if (h) fields[h.replace(/[^a-z0-9_]/g, '_')] = c[i] || ''; }); return { email: c[ei] || '', name: ni >= 0 ? c[ni] : '', fields }; });
}
let parsed = [];
const countList = () => { parsed = parseContacts($('l-text').value); $('l-count').textContent = `${fmt(parsed.length)} rows found`; };
$('l-text').addEventListener('input', countList);
$('l-file').addEventListener('change', async (e) => { const f = e.target.files[0]; if (!f) return; $('l-text').value = await f.text(); if (!$('l-name').value) $('l-name').value = f.name.replace(/\.\w+$/, ''); countList(); });
$('l-save').onclick = async () => {
  $('l-err').textContent = ''; $('l-save').disabled = true; $('l-save').textContent = 'Cleaning…';
  try {
    const l = await call('list:create', { name: $('l-name').value, contacts: parsed, removeRole: $('l-role').checked, checkMx: $('l-mx').checked });
    const r = l.report;
    $('l-report').innerHTML = `<div class="report"><div><b>${fmt(r.kept)}</b>kept</div><div><b>${fmt(r.invalid)}</b>invalid</div><div><b>${fmt(r.duplicates)}</b>duplicates</div><div><b>${fmt(r.role)}</b>role addresses</div><div><b>${fmt(r.no_mx)}</b>dead domains</div><div><b>${fmt(r.suppressed)}</b>unsubscribed/bounced</div></div>`;
    $('l-text').value = ''; parsed = []; $('l-count').textContent = ''; toast(`List saved: ${fmt(r.kept)} clean contacts`); loadLists();
  } catch (e) { $('l-err').textContent = errMsg(e); }
  $('l-save').disabled = false; $('l-save').textContent = 'Clean & save list';
};
async function loadLists() {
  S.lists = await call('list:all');
  $('lists').innerHTML = S.lists.length ? S.lists.map((l) => `<div class="list"><div class="item"><div class="grow"><b>${esc(l.name)}</b><span class="muted small">${fmt(l.count)} contacts · ${new Date(l.created_at).toLocaleDateString()}${l.report ? ` · removed ${fmt(l.report.input - l.report.kept)}` : ''}</span></div><button class="btn danger" data-ldel="${l.id}">Delete</button></div></div>`).join('') : '<p class="muted">No lists yet. Import your first one →</p>';
  $('lists').querySelectorAll('[data-ldel]').forEach((b) => b.onclick = async () => { if (confirm('Delete this list?')) { await call('list:delete', b.dataset.ldel); loadLists(); } });
}

// ------------------------------------------------------------------ mailboxes
const PRESETS = {
  gmail: { host: 'smtp.gmail.com', port: 465, security: 'ssl', perHour: 20, perDay: 150 }, outlook: { host: 'smtp.office365.com', port: 587, security: 'starttls', perHour: 20, perDay: 150 },
  hostinger: { host: 'smtp.hostinger.com', port: 465, security: 'ssl', perHour: 20, perDay: 100 }, zoho: { host: 'smtp.zoho.com', port: 465, security: 'ssl', perHour: 20, perDay: 150 },
  brevo: { host: 'smtp-relay.brevo.com', port: 587, security: 'starttls', perHour: 60, perDay: 300 }, ses: { host: 'email-smtp.us-east-1.amazonaws.com', port: 587, security: 'starttls', perHour: 200, perDay: 2000 },
};
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
$('b-days').innerHTML = DAYS.map((d, i) => `<label><input type="checkbox" value="${i + 1}" ${i < 5 ? 'checked' : ''}><span>${d}</span></label>`).join('');
const toggleBoxExtras = () => { $('b-hours').classList.toggle('hidden', !$('b-hours-on').checked); $('b-warm').classList.toggle('hidden', !$('b-warm-on').checked); warmHint(); };
const warmHint = () => {
  const st = Number($('b-warm-start').value) || 10; const step = Number($('b-warm-step').value) || 5; const max = Number($('b-day').value) || 200;
  const days = Math.max(1, Math.ceil((max - st) / step) + 1);
  $('b-warm-hint').textContent = `Day 1: ${Math.min(st, max)} emails · day 7: ${Math.min(max, st + step * 6)} · reaches ${max}/day after about ${days} day${days === 1 ? '' : 's'}.`;
};
['b-hours-on', 'b-warm-on'].forEach((id) => $(id).addEventListener('change', toggleBoxExtras));
['b-warm-start', 'b-warm-step', 'b-day'].forEach((id) => $(id).addEventListener('input', warmHint));
$('b-port').addEventListener('change', () => { const p = Number($('b-port').value); if (p === 465 || p === 2465) $('b-security').value = 'ssl'; else if ([587, 25, 2525, 2587].includes(p)) $('b-security').value = 'starttls'; });
$('b-security').addEventListener('change', () => { $('b-sechint').textContent = $('b-security').value === 'none' ? '⚠ No encryption: your password and emails travel in clear text. Use only for a local or test server.' : 'Any port works. Usually 465 = SSL/TLS, 587 / 25 / 2525 = STARTTLS.'; });
document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => { const p = PRESETS[b.dataset.preset]; setTimeout(guessImap, 0); $('b-host').value = p.host; $('b-port').value = p.port; $('b-security').value = p.security; $('b-hour').value = p.perHour; $('b-day').value = p.perDay; if (!$('b-label').value) $('b-label').value = b.textContent; warmHint(); }));
const boxCap = () => (S.me?.limits && !S.me.limits.gold ? Math.max(1, S.me.limits.mailboxes || 1) : Infinity);
const SECNAME = { ssl: 'SSL/TLS', starttls: 'STARTTLS', auto: 'Auto TLS', none: 'no encryption' };
const toggleImap = () => $('b-imap').classList.toggle('hidden', !$('b-imap-on').checked);
$('b-imap-on').addEventListener('change', toggleImap);
const IMAP_GUESS = { 'smtp.gmail.com': 'imap.gmail.com', 'smtp.office365.com': 'outlook.office365.com', 'smtp.hostinger.com': 'imap.hostinger.com', 'smtp.zoho.com': 'imap.zoho.com', 'smtp.zoho.eu': 'imap.zoho.eu', 'smtp.mail.yahoo.com': 'imap.mail.yahoo.com' };
const RELAY = /brevo|sendgrid|mailgun|amazonaws|postmark|sparkpost|mailjet/i;
const guessImap = () => { const h = $('b-host').value.trim().toLowerCase(); const g = IMAP_GUESS[h] || (/^smtp\./.test(h) && !RELAY.test(h) ? h.replace(/^smtp\./, 'imap.') : '');
  if (!$('b-imap-host').dataset.touched) $('b-imap-host').value = g; if (RELAY.test(h) && !$('b-id').value) { $('b-imap-on').checked = false; toggleImap(); } };
$('b-host').addEventListener('input', guessImap); $('b-imap-host').addEventListener('input', () => { $('b-imap-host').dataset.touched = '1'; });
function resetBoxForm() {
  $('box-form').reset(); delete $('b-imap-host').dataset.touched; toggleImap(); $('b-id').value = ''; $('b-pass').placeholder = '••••••••'; $('b-security').value = 'starttls'; $('box-form').querySelector('h2').textContent = 'Add a mailbox';
  $('b-days').querySelectorAll('input').forEach((x, i) => { x.checked = i < 5; }); toggleBoxExtras();
}
async function loadBoxes() {
  S.mailboxes = await call('mailbox:list');
  const cap = boxCap();
  $('box-list').innerHTML = (Number.isFinite(cap) ? `<p class="muted small">Your plan: ${Math.min(S.mailboxes.length, cap)} of ${cap} mailbox${cap === 1 ? '' : 'es'} used. <a href="#" data-goto="settings">Unlimited with Unlock Everything</a></p>` : '')
    + (S.mailboxes.length ? S.mailboxes.map((m, i) => `<div class="item ${i >= cap ? 'locked' : ''}"><div class="grow"><b>${esc(m.label)}${i >= cap ? ' 🔒' : ''}</b><span class="muted small">${esc(m.fromEmail)} · ${esc(m.host)}:${m.port} · ${SECNAME[m.security] || m.security}</span>
      ${m.error ? `<span class="r-error small">⚠ ${esc(m.error)}</span>` : ''}${m.blocked ? `<span class="r-error small">⚠ ${esc(m.blocked)}</span>` : ''}
      <span class="muted small">${m.imap.on ? (m.imap.error ? `<span class="r-error">Replies: ${esc(m.imap.error)}</span>` : `↩ Replies detected${m.imap.lastCheck ? ` · checked ${ago(m.imap.lastCheck)}` : ''}`) : '↩ Reply detection off'}</span>
      <span class="muted small">${m.sentToday}/${m.dayCap} today${m.warmup.on ? ` · 🔥 warm-up day ${m.warmDay} (→ ${m.perDay}/day)` : ''}${m.hours.on ? ` · 🕘 ${m.hours.from}:00–${m.hours.to}:00 ${m.hours.days.map((d) => DAYS[d - 1]).join(' ')}` : ''}${m.weight > 1 ? ` · weight ${m.weight}` : ''}</span></div>
      ${m.error || m.blocked ? `<button class="btn ghost" data-retry="${m.id}">Retry</button>` : ''}<button class="btn ghost" data-edit="${m.id}">Edit</button><button class="btn danger" data-del="${m.id}">Remove</button></div>`).join('') : '<p class="muted">No mailbox yet. Add your first one →</p>');
  $('box-list').querySelectorAll('[data-retry]').forEach((b) => b.onclick = async () => { await call('mailbox:retry', b.dataset.retry); loadBoxes(); });
  $('box-list').querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => { if (confirm('Remove this mailbox?')) { await call('mailbox:delete', b.dataset.del); loadBoxes(); } });
  $('box-list').querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => { const m = S.mailboxes.find((x) => x.id === b.dataset.edit);
    $('box-form').querySelector('h2').textContent = `Edit ${m.label}`;
    $('b-id').value = m.id; $('b-label').value = m.label; $('b-from').value = m.fromEmail; $('b-fromname').value = m.fromName || ''; $('b-host').value = m.host; $('b-port').value = m.port; $('b-security').value = m.security; $('b-user').value = m.user;
    $('b-pass').value = ''; $('b-pass').placeholder = 'Leave empty to keep the saved password'; $('b-hour').value = m.perHour; $('b-day').value = m.perDay; $('b-weight').value = m.weight || 1;
    $('b-hours-on').checked = m.hours.on; $('b-from-h').value = m.hours.from; $('b-to-h').value = m.hours.to; $('b-days').querySelectorAll('input').forEach((x) => { x.checked = m.hours.days.includes(Number(x.value)); });
    $('b-warm-on').checked = m.warmup.on; $('b-warm-start').value = m.warmup.start; $('b-warm-step').value = m.warmup.step; toggleBoxExtras();
    $('b-imap-on').checked = m.imap.on; $('b-imap-host').value = m.imap.host || ''; $('b-imap-host').dataset.touched = '1'; $('b-imap-port').value = m.imap.port || 993; $('b-imap-user').value = m.imap.user || ''; $('b-imap-pass').value = '';
    $('b-imap-pass').placeholder = m.imap.ownPass ? 'Leave empty to keep the saved password' : 'same as SMTP'; toggleImap(); $('b-label').focus(); });
}
$('box-form').onsubmit = async (e) => {
  e.preventDefault(); $('b-error').textContent = ''; $('b-save').disabled = true; $('b-save').textContent = 'Testing login…';
  try {
    await call('mailbox:save', { id: $('b-id').value, label: $('b-label').value, fromEmail: $('b-from').value, fromName: $('b-fromname').value, host: $('b-host').value, port: $('b-port').value, security: $('b-security').value,
      user: $('b-user').value, password: $('b-pass').value, perHour: $('b-hour').value, perDay: $('b-day').value, weight: $('b-weight').value,
      hours: { on: $('b-hours-on').checked, from: $('b-from-h').value, to: $('b-to-h').value, days: [...$('b-days').querySelectorAll('input:checked')].map((x) => Number(x.value)) },
      warmup: { on: $('b-warm-on').checked, start: $('b-warm-start').value, step: $('b-warm-step').value },
      imap: { on: $('b-imap-on').checked, host: $('b-imap-host').value, port: $('b-imap-port').value, user: $('b-imap-user').value, password: $('b-imap-pass').value } });
    resetBoxForm(); toast('Mailbox connected ✓'); loadBoxes();
  } catch (err) { const m = errMsg(err); $('b-error').textContent = /plan includes|Port must|Sending hours|Fill in|Enter the|reading replies|isn't registered/.test(m) ? m : `Couldn't log in: ${m}`; }
  $('b-save').disabled = false; $('b-save').textContent = 'Test & save';
};
toggleBoxExtras(); toggleImap();

// ------------------------------------------------------------------ plan & unlock
async function loadPlan(fresh = true) {
  if (fresh) { try { S.me = await call('auth:refresh'); renderAccount(); } catch (e) { toast(errMsg(e)); } }
  const l = S.me?.limits || {}; const gold = !!l.gold;
  const bar = (used, max) => `<div class="progress"><div style="width:${max ? Math.min(100, (used / max) * 100) : 0}%"></div></div>`;
  $('plan-info').innerHTML = `<p><span class="pill done">${esc((S.me?.plan || '').toUpperCase())}</span> ${gold ? '<span class="gold-badge">★ GOLD — everything unlocked</span>' : ''}</p>
    <div class="limit"><div class="row between"><span>New recipients today</span><b>${gold ? `${fmt(l.used_today)} · unlimited` : `${fmt(l.used_today)} / ${fmt(l.daily)}`}</b></div>${gold ? '' : bar(l.used_today, l.daily)}</div>
    <div class="limit"><div class="row between"><span>Mailboxes</span><b>${gold ? `${S.mailboxes.length} · unlimited` : `${Math.min(S.mailboxes.length, l.mailboxes || 0)} / ${fmt(l.mailboxes)}`}</b></div>${gold ? '' : bar(S.mailboxes.length, l.mailboxes)}</div>
    <p class="muted small">Mailbox and daily limits are checked by Trackify. The daily limit resets at midnight UTC. When it's reached, campaigns wait and continue automatically the next day. Follow-ups to people already contacted don't use extra quota.</p>
    <button class="btn ghost" id="plan-billing">Change plan ↗</button>`;
  $('plan-billing').onclick = () => call('open:site', 'billing');
  $('gold-card').innerHTML = gold
    ? `<div class="gold-hero">★</div><h2>Unlock Everything is active</h2><p class="muted">Unlimited emails per day and unlimited mailboxes on this computer. Thank you for supporting Trackify!</p>`
    : `<div class="gold-hero">★</div><h2>Unlock Everything</h2><p class="muted">One payment of <b>$49</b>, no subscription on top of your plan:</p>
      <ul class="gold-list"><li>∞ Unlimited emails per day</li><li>∞ Unlimited SMTP mailboxes &amp; rotation</li><li>✓ Every future desktop feature</li></ul>
      ${l.purchased ? '<p class="muted small">✓ Purchased — generate your Gold key on the website, then paste it below.</p>' : ''}
      <button class="btn gold" id="gold-buy">${l.purchased ? 'Get my Gold key ↗' : 'Buy for $49 ↗'}</button>
      <label style="margin-top:16px">Gold key<input id="gold-key" class="keyinput sm" placeholder="GOLD-XXXXX-XXXXX-XXXXX-XXXXX" autocomplete="off" spellcheck="false"></label>
      <button class="btn primary" id="gold-go">Activate Gold key</button><p class="error" id="gold-err"></p>`;
  if (!gold) {
    $('gold-buy').onclick = () => call('open:site', 'key');
    $('gold-key').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 28); });
    $('gold-go').onclick = async () => {
      $('gold-err').textContent = ''; $('gold-go').disabled = true; $('gold-go').textContent = 'Activating…';
      try { S.me = await call('gold:activate', $('gold-key').value); renderAccount(); toast('★ Unlock Everything activated — no more limits'); loadPlan(false); }
      catch (e) { $('gold-err').textContent = errMsg(e); $('gold-go').disabled = false; $('gold-go').textContent = 'Activate Gold key'; }
    };
  }
}
$('plan-refresh').onclick = () => loadPlan(true);

// ------------------------------------------------------------------ log + events
const LOGTXT = { sent: ['Sent', 'r-sent'], reply: ['Reply', 'r-sent'], bounce: ['Bounced', 'r-bounce'], error: ['Error', 'r-error'], wait: ['Waiting', 'r-wait'], info: ['Info', 'r-wait'] };
const logRow = (l) => { const [t, cls] = LOGTXT[l.kind] || [l.kind, '']; return `<tr><td class="muted">${new Date(l.at).toLocaleString()}</td><td class="${cls}">${t}${l.step ? ` · step ${l.step}` : ''}</td><td>${esc(l.campaign || '')}</td><td>${esc(l.email || '')}</td><td class="muted">${esc(l.via || '')}</td><td class="muted small">${esc(l.text || '')}</td></tr>`; };
async function loadLog() {
  const rows = await call('log:all', { campaign: S.logCampaign });
  $('log-sub').textContent = S.logCampaign ? `Everything that happened in "${S.logCampaign}".` : 'Every send, reply, bounce and error, as it happens.';
  $('log-all').classList.toggle('hidden', !S.logCampaign);
  $('log-body').innerHTML = rows.map(logRow).join('') || '<tr><td colspan="6" class="muted">Nothing yet.</td></tr>';
}
$('log-all').onclick = () => { S.logCampaign = ''; loadLog(); };
window.trackify.on(({ channel, payload }) => {
  if (channel === 'log' && S.view === 'log' && (!S.logCampaign || payload.campaign === S.logCampaign)) $('log-body').insertAdjacentHTML('afterbegin', logRow(payload));
  if (channel === 'replies') { setBadge(payload.unread); if (S.view === 'replies') loadReplies(); if (S.view === 'overview') loadOverview(); }
  if (channel === 'goto') show(payload);
  if (channel === 'campaigns' && S.view === 'overview') loadOverview();
  if (channel === 'campaigns' && S.view === 'campaigns') loadCampaigns();
  if (channel === 'limits' && S.me) { S.me.limits = payload; if (S.view === 'settings') loadPlan(false); }
  if (channel === 'auth' && !payload.activated) { S.activated = false; renderAccount(); show('overview'); if (payload.reason) toast(payload.reason); }
});
setInterval(() => { if (!S.activated) return; if (S.view === 'reports') loadDashboard().catch(() => {}); if (S.view === 'overview') loadOverview().catch(() => {}); }, 30000);

// ------------------------------------------------------------------ updates
function renderUpdate(u) {
  const bar = $('update-bar'); if (!u || u.state === 'idle') { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  if (u.state === 'downloading') { $('update-text').textContent = `Downloading Trackify Sender ${u.version}${u.percent != null ? ` — ${u.percent}%` : ''}…`; $('update-btn').classList.add('hidden'); }
  if (u.state === 'ready') { $('update-text').textContent = `Version ${u.version} is ready. Restart to update (or it installs when you close the app).`; $('update-btn').textContent = 'Restart & update'; $('update-btn').classList.remove('hidden'); }
  if (u.state === 'available-manual') { $('update-text').textContent = `Trackify Sender ${u.version} is available.`; $('update-btn').textContent = 'Download update'; $('update-btn').classList.remove('hidden'); }
}
$('update-btn').onclick = async () => {
  const running = (await call('campaign:all')).some((c) => c.status === 'running');
  if (running && !confirm('A campaign is sending. Restarting pauses it — you can resume it after the update. Continue?')) return;
  call('update:install');
};
window.trackify.on(({ channel, payload }) => { if (channel === 'update') renderUpdate(payload); });
call('update:state').then(renderUpdate).catch(() => {});

// ------------------------------------------------------------------ start
(async () => {
  const info = await call('app:info');
  S.activated = info.activated; S.me = info.me;
  if (!info.secure) toast('Secure storage is unavailable on this computer — passwords cannot be saved.');
  renderAccount();
  if (S.activated) { call('auth:refresh').then((me) => { S.me = me; renderAccount(); }).catch(() => {}); await refreshShared(); }
  show('overview');
})();


// ------------------------------------------------------------------ v1.3: overview
const setBadge = (n) => { const b = $('reply-badge'); b.textContent = n > 99 ? '99+' : String(n || ''); b.classList.toggle('hidden', !n); };
const statusPill = (c) => { const m = { running: ['ok', '✓ Sending'], scheduled: ['info', 'Scheduled'], done: ['ok', '✓ Complete'], paused: ['warn', 'Paused'], draft: ['', 'Draft'] }[c.status] || ['', c.status];
  if (c.status === 'paused' && ['login', 'app_closed'].includes(c.pause_reason)) m[0] = 'warn', m[1] = '⚠ Needs review';
  return `<span class="spill ${m[0]}">${m[1]}</span>`; };
async function loadOverview() {
  const d = await call('overview:get');
  setBadge(d.unread);
  $('ov-issues').innerHTML = d.issues.length ? `<div class="attn"><div class="attn-ico">!</div><div class="grow"><b>${d.issues.length === 1 ? '1 thing needs' : `${d.issues.length} things need`} attention</b><div class="attn-list">${d.issues.slice(0, 3).map((i) => `<div class="attn-${i.level}">${esc(i.title)} <span class="muted">· ${esc(i.detail || '')}</span></div>`).join('')}</div></div>
    <button class="btn primary" id="ov-fix">${d.issues[0].action === 'resumeAll' ? 'Resume campaigns' : 'Review issue'}</button></div>` : '<div class="allgood">✓ All mailboxes and campaigns are healthy</div>';
  const fix = $('ov-fix');
  if (fix) fix.onclick = async () => { const i = d.issues[0]; if (i.action === 'resumeAll') { const r = await call('campaign:resumeAll'); toast(`${r.resumed} campaign(s) resumed`); loadOverview(); } else show(i.view || 'mailboxes'); };
  const q = d.queue;
  $('ov-queue').innerHTML = q.length ? q.map((c) => { const done = c.total - c.active - c.replied; const p = c.total ? Math.round(((c.total - c.active) / c.total) * 100) : 0;
    return `<div class="q-item"><div class="row between"><h3>${esc(c.name)}</h3><span class="q-pct">${p}%</span></div>${statusPill(c)}
      <div class="q-bar"><div style="width:${p}%"></div></div><p class="muted">${fmt(c.sent)} sent · ${fmt(c.active)} waiting · ${fmt(c.replied)} replied${c.bounced ? ` · ${fmt(c.bounced)} bounced` : ''}</p>
      <div class="row gap">${c.status === 'running' || c.status === 'scheduled' ? `<button class="btn ghost" data-qpause="${c.id}">❚❚ Pause</button>` : `<button class="btn primary" data-qstart="${c.id}">▶ Resume</button>`}<button class="btn ghost" data-goto="log" data-camp="${esc(c.name)}">View activity</button></div></div>`; }).join('')
    : `<div class="empty"><p class="muted">Nothing is sending right now.</p><button class="btn primary" data-goto="new">＋ New campaign</button></div>`;
  $('ov-queue').querySelectorAll('[data-qpause]').forEach((b) => b.onclick = async () => { await call('campaign:pause', b.dataset.qpause); loadOverview(); });
  $('ov-queue').querySelectorAll('[data-qstart]').forEach((b) => b.onclick = async () => { try { await call('campaign:start', b.dataset.qstart); loadOverview(); } catch (e) { toast(errMsg(e)); } });
  const st = d.spamtest;
  const auth = st?.report?.sections?.find((x) => x.id === 'auth')?.items || [];
  const rep = st?.report?.sections?.find((x) => x.id === 'reputation')?.items || [];
  const listed = rep.filter((i) => i.status === 'fail').length;
  const row = (label, status, text) => `<div class="dv-row"><span>${label}</span><span class="spill ${status === 'pass' ? 'ok' : status === 'fail' ? 'bad' : 'warn'}">${status === 'pass' ? '✓ ' : status === 'fail' ? '✕ ' : '! '}${esc(text)}</span></div>`;
  $('ov-deliv').innerHTML = st && st.status === 'done'
    ? `<div class="dv-score"><div class="ring sm" style="--c:${st.score >= 8 ? 'var(--green)' : st.score >= 6 ? 'var(--amber)' : 'var(--red)'}">${st.score}</div><div><b>${st.score >= 8 ? 'Ready to send' : st.score >= 6 ? 'Could be better' : 'Fix before sending'}</b><div class="muted small">${esc(st.from)} · ${ago(st.at)}</div></div></div>
       ${auth.map((i) => row(i.label, i.status, i.status === 'pass' ? 'Pass' : i.status === 'fail' ? 'Fail' : 'Check')).join('')}${row('Blacklists', listed ? 'fail' : 'pass', listed ? `${listed} listed` : 'Not listed')}`
    : st && st.status === 'waiting' ? '<p class="muted">Test running… results in about a minute.</p>'
      : '<p class="muted">Run a spam test to see if your emails land in the inbox: SPF, DKIM, DMARC, blacklists and content, scored out of 10.</p>';
  $('ov-table').innerHTML = d.campaigns.length ? `<table class="t big"><thead><tr><th>Campaign</th><th>Status</th><th>Sent</th><th>Opened</th><th>Unique clicks</th><th>Replies</th></tr></thead><tbody>${d.campaigns.map((c) =>
    `<tr><td><b>${esc(c.name)}</b></td><td>${statusPill(c)}</td><td>${c.sent ? fmt(c.sent) : '—'}</td><td>${c.remote ? fmt(c.remote.unique_opens) : '—'}</td><td>${c.remote ? fmt(c.remote.unique_clicks) : '—'}</td><td>${c.sent ? fmt(c.replied) : '—'}</td></tr>`).join('')}</tbody></table>`
    : '<p class="muted">No campaigns yet.</p>';
}

// ------------------------------------------------------------------ v1.3: replies
let rpFilter = 'reply';
async function loadReplies() {
  const all = await call('replies:all');
  const n = (k) => all.filter((r) => r.kind === k).length;
  $('rp-filters').innerHTML = [['reply', `Replies · ${n('reply')}`], ['auto', `Auto-replies · ${n('auto')}`], ['unsubscribe', `Unsubscribe requests · ${n('unsubscribe')}`], ['bounce', `Bounces · ${n('bounce')}`]]
    .map(([k, t]) => `<button class="chip ${rpFilter === k ? 'on' : ''}" data-rpf="${k}">${t}</button>`).join('');
  $('rp-filters').querySelectorAll('[data-rpf]').forEach((b) => b.onclick = () => { rpFilter = b.dataset.rpf; loadReplies(); });
  const list = all.filter((r) => r.kind === rpFilter);
  const boxes = S.mailboxes.filter((m) => m.imap?.on).length;
  $('rp-list').innerHTML = list.length ? list.slice(0, 300).map((r) => `<div class="reply ${r.read ? '' : 'unread'}" data-rid="${r.id}">
      <div class="avatar">${esc((r.name || r.from || '?').trim()[0] || '?').toUpperCase()}</div>
      <div class="grow"><div class="row between"><b>${esc(r.name || r.from)}</b><span class="muted small">${ago(r.at)}</span></div>
        <div class="muted small">${esc(r.from)} · ${esc(r.campaign)} · via ${esc(r.mailbox)}</div>
        <div class="r-subj">${esc(r.subject || '')}</div><div class="r-text">${esc(r.text || '')}</div></div></div>`).join('')
    : `<div class="card center"><h2>${rpFilter === 'reply' ? 'No replies yet' : 'Nothing here'}</h2><p class="muted">${boxes ? `Watching ${boxes} mailbox${boxes > 1 ? 'es' : ''} for replies every few minutes.` : 'Turn on reply detection in Mailboxes (IMAP) to see replies here and stop follow-ups automatically.'}</p>${boxes ? '' : '<button class="btn primary" data-goto="mailboxes">Set up reply detection</button>'}</div>`;
  $('rp-list').querySelectorAll('[data-rid]').forEach((el) => el.onclick = async () => { await call('replies:mark', { id: el.dataset.rid }); el.classList.remove('unread'); const o = await call('overview:get'); setBadge(o.unread); });
}
$('rp-readall').onclick = async () => { await call('replies:readall'); setBadge(0); loadReplies(); };
$('rp-check').onclick = async () => { $('rp-check').disabled = true; $('rp-check').textContent = 'Checking…'; try { await call('replies:check'); toast('Mailboxes checked'); } catch (e) { toast(errMsg(e)); } $('rp-check').disabled = false; $('rp-check').textContent = 'Check now'; loadReplies(); };

// ------------------------------------------------------------------ v1.3: deliverability
let stPoll = null;
const scoreColor = (x) => (x >= 8 ? 'var(--green)' : x >= 6 ? 'var(--amber)' : 'var(--red)');
function renderTest(t) {
  if (!t) return '';
  if (t.status === 'waiting') return `<div class="st-wait"><span class="spinner"></span> Waiting for the email to arrive at the test address… (usually under a minute)</div>`;
  if (t.status === 'expired') return '<p class="error">The test email never arrived. Check the mailbox can send, then try again.</p>';
  const secs = t.report?.sections || [];
  return `<div class="dv-score"><div class="ring" style="--c:${scoreColor(t.score)}">${t.score}<small>/10</small></div><div><b style="font-size:18px">${t.score >= 8 ? 'Excellent — ready to send' : t.score >= 6 ? 'Could be better' : 'Fix these before sending'}</b><div class="muted small">${esc(t.from)} · ${esc(t.campaign)}</div></div></div>
    ${secs.map((sec) => `<h3 class="sec-h">${esc(sec.title)}</h3><ul class="issues">${sec.items.map((i) => `<li class="${i.status === 'pass' ? 'ok' : i.status === 'fail' ? 'bad' : i.status === 'warn' ? 'warn' : ''}">${i.status === 'pass' ? '✓' : i.status === 'fail' ? '✕' : i.status === 'warn' ? '⚠' : 'ℹ'} <b>${esc(i.label)}</b>${i.detail ? ` — ${esc(i.detail)}` : ''}${i.fix ? `<div class="fix">Fix: ${esc(i.fix)}</div>` : ''}</li>`).join('')}</ul>`).join('')}`;
}
async function pollTest(token) {
  clearInterval(stPoll);
  const tick = async () => { try { const t = await call('spamtest:get', token); $('st-result').innerHTML = renderTest(t); if (t.status !== 'waiting') { clearInterval(stPoll); loadTestHistory(); } } catch { /* retry */ } };
  await tick(); stPoll = setInterval(tick, 5000);
}
async function loadTestHistory() {
  const h = await call('spamtest:list');
  $('st-history').innerHTML = h.length ? `<table class="t"><thead><tr><th>When</th><th>Mailbox</th><th>Email</th><th>Score</th></tr></thead><tbody>${h.map((t) => `<tr data-tok="${esc(t.token)}" class="click"><td>${ago(t.at)}</td><td>${esc(t.from)}</td><td>${esc(t.campaign)}</td><td>${t.status === 'done' ? `<b style="color:${scoreColor(t.score)}">${t.score}/10</b>` : `<span class="muted">${esc(t.status)}</span>`}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No tests yet.</p>';
  $('st-history').querySelectorAll('[data-tok]').forEach((tr) => tr.onclick = () => pollTest(tr.dataset.tok));
}
async function loadDeliverability() {
  await refreshShared();
  const camps = await call('campaign:all');
  $('st-box').innerHTML = S.mailboxes.length ? S.mailboxes.map((m) => `<option value="${m.id}">${esc(m.label)} — ${esc(m.fromEmail)}</option>`).join('') : '<option value="">Add a mailbox first</option>';
  $('st-camp').innerHTML = '<option value="">A sample cold email</option>' + camps.map((c) => `<option value="${c.id}">Step 1 of "${esc(c.name)}"</option>`).join('');
  loadTestHistory();
  const domains = [...new Set(S.mailboxes.map((m) => m.fromEmail.split('@')[1].toLowerCase()))];
  $('dns-list').innerHTML = domains.length ? domains.map((d) => `<div class="dns" id="dns-${d.replace(/[^a-z0-9]/g, '_')}"><b>${esc(d)}</b> <span class="muted small">checking…</span></div>`).join('') : '<p class="muted">Add a mailbox to check its domain.</p>';
  for (const d of domains) {
    call('dns:check', d).then((r) => {
      const el = $(`dns-${d.replace(/[^a-z0-9]/g, '_')}`); if (!el) return;
      const item = (k, label, extra) => `<li class="${r[k].ok ? 'ok' : 'bad'}">${r[k].ok ? '✓' : '✕'} <b>${label}</b>${r[k].ok ? (extra ? ` — ${esc(extra)}` : '') : `<div class="fix">Fix: ${esc(r[k].fix)}</div>`}</li>`;
      el.innerHTML = `<b>${esc(d)}</b><ul class="issues">${item('spf', 'SPF', r.spf.record)}${item('dkim', 'DKIM', r.dkim.selector ? `selector "${r.dkim.selector}"` : '')}${item('dmarc', 'DMARC', r.dmarc.policy ? `policy: ${r.dmarc.policy}` : '')}${r.mx ? '' : '<li class="warn">⚠ <b>MX</b> — this domain has no mail server, replies will bounce.</li>'}</ul>`;
    }).catch(() => {});
  }
}
$('st-run').onclick = async () => {
  $('st-err').textContent = ''; $('st-run').disabled = true; $('st-run').textContent = 'Sending test email…';
  try { const t = await call('spamtest:run', { mailbox_id: $('st-box').value, campaign_id: $('st-camp').value }); $('st-left').textContent = `${t.remaining} test${t.remaining === 1 ? '' : 's'} left today`; pollTest(t.token); loadTestHistory(); }
  catch (e) { $('st-err').textContent = errMsg(e); }
  $('st-run').disabled = false; $('st-run').textContent = 'Run spam test';
};

// ------------------------------------------------------------------ v1.3: settings
async function loadSettings() {
  await loadPlan(true);
  const info = await call('app:info');
  $('set-account').innerHTML = `<p><b>${esc(S.me?.email || '')}</b><br><span class="muted">${esc((S.me?.plan || '').toUpperCase())} plan · activated on ${esc(info.computer)}</span></p>
    <div class="row gap"><button class="btn ghost" id="set-web">Open Trackify dashboard ↗</button><button class="btn danger" id="set-out">Sign out of this computer</button></div>`;
  $('set-web').onclick = () => call('open:site', 'dashboard');
  $('set-out').onclick = async () => { if (confirm('Sign out? You will need your activation key again.')) { await call('auth:logout'); S.activated = false; renderAccount(); show('overview'); } };
  const u = await call('update:state');
  $('set-app').innerHTML = `<p>Trackify Sender <b>v${esc(info.version)}</b> · ${info.platform === 'darwin' ? 'macOS' : info.platform === 'win32' ? 'Windows' : 'Linux'}</p>
    <p class="muted small">${u.state === 'ready' ? `Version ${esc(u.version)} is downloaded and installs when you restart.` : u.state === 'downloading' ? `Downloading version ${esc(u.version)}…` : u.state === 'available-manual' ? `Version ${esc(u.version)} is available.` : 'You have the latest version. Updates install automatically.'}</p>
    <p class="muted small">Closing the window while a campaign is sending keeps the app running in the tray (next to the clock), so sending continues.</p>
    <p class="muted small">Passwords are encrypted with your computer's keychain and never leave this computer.</p>`;
}
