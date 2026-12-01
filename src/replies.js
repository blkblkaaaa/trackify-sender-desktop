// Reply & bounce detection over IMAP (read-only).
// For each mailbox with IMAP turned on we look at new messages in INBOX and match them to the
// emails we sent (Message-ID in In-Reply-To / References, or the sender's address):
//   - a real reply  -> recipient marked "replied", the sequence stops, reply shown in the app
//   - auto-reply    -> shown as "Auto-reply" (out of office), the sequence continues
//   - unsubscribe   -> "please remove me" style replies stop the sequence and add a suppression
//   - bounce report -> recipient marked "bounced" and suppressed (late bounces from the server)
// Nothing is ever deleted, moved or marked as read in the mailbox.
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');

const AUTO_SUBJECT = /^(auto(matic)?[ -]?reply|out of (the )?office|absence|abwesen|r[ée]ponse automatique|vacation|away from)/i;
const UNSUB_WORDS = /\b(unsubscribe|remove me|take me off|stop emailing|don'?t (contact|email) me|not interested)\b/i;
const BOUNCE_FROM = /(mailer-daemon|postmaster|mail delivery (subsystem|system))/i;
const normId = (s) => String(s || '').trim().replace(/^<|>$/g, '').toLowerCase();

// "On Mon, X wrote:" and quoted lines are removed so the preview shows only the new text.
function newText(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const l of lines) {
    if (/^\s*>/.test(l)) break;
    if (/^\s*(On .+wrote:|Le .+a écrit\s*:|-----\s*Original Message|From:\s.+|De\s?:\s.+|Sent from my )/i.test(l)) break;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 600);
}

function imapConfig(box, dec) {
  const port = Number(box.imap?.port) || 993;
  return {
    host: box.imap.host, port, secure: port === 993 || box.imap.security === 'ssl',
    auth: { user: box.imap.user || box.user, pass: (box.imap.pass_enc ? dec(box.imap.pass_enc) : dec(box.pass_enc)) },
    logger: false, tls: { minVersion: 'TLSv1.2', servername: box.imap.host }, socketTimeout: 60000, connectionTimeout: 20000,
  };
}

async function testImap(box, dec) {
  const client = new ImapFlow(imapConfig(box, dec));
  await client.connect();
  try { await client.mailboxOpen('INBOX', { readOnly: true }); } finally { await client.logout().catch(() => {}); }
  return true;
}

// Index of everything we sent from this mailbox: Message-ID -> recipient, and address -> recipient.
function indexFor(store, boxId) {
  const byId = new Map(); const byEmail = new Map();
  for (const c of store.campaigns) {
    for (const r of c.recipients) {
      if (r.mailbox_id !== boxId) continue;
      for (const id of r.msg_ids || (r.message_id ? [r.message_id] : [])) byId.set(normId(id), { c, r });
      if ((r.history || []).some((h) => h.ok)) byEmail.set(r.email.toLowerCase(), { c, r });
    }
  }
  return { byId, byEmail };
}

async function checkMailbox(box, ctx) {
  const { store, dec } = ctx;
  const { byId, byEmail } = indexFor(store, box.id);
  if (!byId.size && !byEmail.size) return 0;
  const client = new ImapFlow(imapConfig(box, dec));
  let found = 0;
  await client.connect();
  try {
    const mb = await client.mailboxOpen('INBOX', { readOnly: true });
    box.imap.state = box.imap.state || {};
    const st = box.imap.state;
    if (st.uidValidity !== String(mb.uidValidity)) { st.uidValidity = String(mb.uidValidity); st.lastUid = 0; }
    let range;
    if (st.lastUid) range = `${st.lastUid + 1}:*`;
    else {
      // first run: only messages since the oldest campaign that used this mailbox
      const first = store.campaigns.filter((c) => c.started_at && c.recipients.some((r) => r.mailbox_id === box.id)).map((c) => Date.parse(c.started_at)).sort()[0];
      const uids = await client.search({ since: new Date((first || Date.now()) - 864e5) }, { uid: true });
      if (!uids || !uids.length) { st.lastUid = mb.uidNext ? mb.uidNext - 1 : 0; return 0; }
      range = uids.slice(-300).join(',');
    }
    let seen = 0;
    for await (const msg of client.fetch(range, { uid: true, source: true }, { uid: true })) {
      if (msg.uid <= (st.lastUid || 0)) continue;
      st.lastUid = Math.max(st.lastUid || 0, msg.uid);
      if (++seen > 300) break;
      if (!msg.source || msg.source.length > 3 * 1024 * 1024) continue;
      let p;
      try { p = await simpleParser(msg.source, { skipImageLinks: true, skipHtmlToText: false, skipTextLinks: true }); } catch { continue; }
      const fromAddr = (p.from?.value?.[0]?.address || '').toLowerCase();
      const fromName = p.from?.value?.[0]?.name || '';
      const subject = String(p.subject || '');
      const text = p.text || '';
      const ids = [p.inReplyTo, ...(Array.isArray(p.references) ? p.references : p.references ? [p.references] : [])].map(normId).filter(Boolean);
      // late bounce (delivery status notification)
      if (BOUNCE_FROM.test(fromAddr) || BOUNCE_FROM.test(fromName) || /multipart\/report/i.test(p.headers.get('content-type')?.value || '')) {
        const hit = ids.map((i) => byId.get(i)).find(Boolean)
          || [...String(text).matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)].map((m) => byEmail.get(m[0].toLowerCase())).find(Boolean);
        if (hit && hit.r.status !== 'bounced') {
          hit.r.status = 'bounced'; hit.r.error = 'Bounced (delivery report)';
          ctx.onEvent({ kind: 'bounce', c: hit.c, r: hit.r, box, subject, text: newText(text).slice(0, 300), at: p.date });
          found++;
        }
        continue;
      }
      const hit = ids.map((i) => byId.get(i)).find(Boolean) || byEmail.get(fromAddr);
      if (!hit) continue;
      if ((hit.r.replies || []).includes(msg.uid + ':' + st.uidValidity)) continue;
      hit.r.replies = [...(hit.r.replies || []), msg.uid + ':' + st.uidValidity].slice(-20);
      const autoHdr = String(p.headers.get('auto-submitted') || '').toLowerCase();
      const isAuto = (autoHdr && autoHdr !== 'no') || p.headers.has('x-autoreply') || p.headers.has('x-autorespond') || AUTO_SUBJECT.test(subject.replace(/^(re|aw|tr|fw|fwd):\s*/i, ''));
      const body = newText(text);
      const kind = isAuto ? 'auto' : UNSUB_WORDS.test(body) ? 'unsubscribe' : 'reply';
      ctx.onEvent({ kind, c: hit.c, r: hit.r, box, from: fromAddr, name: fromName, subject, text: body, at: p.date });
      found++;
    }
  } finally { await client.logout().catch(() => {}); }
  return found;
}

module.exports = { checkMailbox, testImap, newText };
