// Mail -> office tasks: reads mail only, never moves or deletes.
// The only thing it sends is the monthly payment letter to customers, and only after a manager turned it on (see "monthly letters").
// Every incoming mail gets a record in meta/mail/seen, so the daily count is a real check.
// Everything under meta/ is closed to app users by firestore.rules; the sign-in token lives there.
const { createHash } = require('node:crypto');
const LOGIN = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPE = 'offline_access User.Read Mail.Read', SEND = SCOPE + ' Mail.Send';
const B = require('./billing');
const I = require('./imports');
const Q = require('./quotes');
const LOGO = require('node:fs').readFileSync(require('node:path').join(__dirname, 'logo.png')).toString('base64');
const { find, pdfText, strip } = require('./scan');
const AI = require('./aimail');
const LOCK_MS = 6 * 60 * 1000;

const hash = s => createHash('sha256').update(String(s)).digest('hex').slice(0, 32);
const dayIL = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
// UTC moment at which a given Israeli calendar day starts (DST-safe)
function dayStart(day) {
  for (const h of [3, 2]) { const t = new Date(new Date(day + 'T00:00:00Z').getTime() - h * 3600e3); if (dayIL(t) === day && dayIL(t.getTime() - 1) !== day) return t; }
  return new Date(day + 'T00:00:00Z');
}
class UserError extends Error {}

function make({ db, fetch, save, readPdf = pdfText, now = () => new Date() }) {
  const auth = () => db.doc('meta/mailAuth'), state = () => db.doc('mailState/status');
  const seen = id => db.doc('meta/mail/seen/' + id);
  const listed = id => db.doc('mailList/' + id);
  const log = text => ({ t: now().toISOString(), by: 'מייל אוטומטי', text });

  async function form(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString(), signal: AbortSignal.timeout(20000) });
    return { ok: r.ok, data: await r.json().catch(() => ({})) };
  }
  async function start({ clientId, from }) {
    if (!/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(clientId || '')) throw new UserError('מזהה האפליקציה לא תקין.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || isNaN(new Date(from))) throw new UserError('בחרו תאריך התחלה.');
    if (now() - dayStart(from) > 31 * 864e5) throw new UserError('אפשר להתחיל עד חודש אחורה.');
    const { ok, data } = await form(LOGIN + 'devicecode', { client_id: clientId, scope: SEND });
    if (!ok) throw new UserError('מיקרוסופט לא קיבלה את מזהה האפליקציה: ' + String(data.error_description || data.error || '').slice(0, 200));
    await db.doc('meta/mailPending').set({ clientId, from, deviceCode: data.device_code, expires: now().getTime() + data.expires_in * 1000 });
    return { code: data.user_code, url: data.verification_uri, interval: data.interval || 5 };
  }
  async function poll() {
    const ps = await db.doc('meta/mailPending').get(); if (!ps.exists) throw new UserError('צריך להתחיל את החיבור מחדש.');
    const p = ps.data(); if (now().getTime() > p.expires) throw new UserError('הקוד פג. התחילו שוב.');
    const { ok, data } = await form(LOGIN + 'token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: p.clientId, device_code: p.deviceCode });
    if (!ok) {
      if (['authorization_pending', 'slow_down'].includes(data.error)) return { pending: true };
      throw new UserError(data.error === 'authorization_declined' ? 'החיבור נדחה במסך של מיקרוסופט.' : data.error === 'expired_token' ? 'הקוד פג. התחילו שוב.' : 'החיבור נכשל: ' + String(data.error_description || data.error || '').slice(0, 200));
    }
    const me = await graph(data.access_token, GRAPH + '/me?$select=mail,userPrincipalName');
    const account = me.mail || me.userPrincipalName || '';
    const was = (await auth().get()).data(), at = dayStart(p.from).toISOString(), send = /mail\.send/i.test(data.scope || '');
    // connecting the same mailbox again keeps the place where reading stopped
    await auth().set({ clientId: p.clientId, refreshToken: data.refresh_token, account, send, cursor: was && was.account === account && was.cursor < at ? was.cursor : at });
    await billState({ canSend: send });
    await db.doc('meta/mailPending').delete();
    await state().set({ connected: true, account, err: '', lastOk: '' });
    return { account };
  }
  async function disconnect() { await auth().delete(); await billState({ canSend: false, on: false }); await db.doc('meta/billing').set({ ...((await db.doc('meta/billing').get()).data() || {}), on: false }); await state().set({ connected: false, account: '', err: '', lastOk: '' }); return {}; }

  async function token(a) {
    const { ok, data } = await form(LOGIN + 'token', { grant_type: 'refresh_token', client_id: a.clientId, refresh_token: a.refreshToken, scope: a.send ? SEND : SCOPE });
    if (!ok) { if (data.error === 'invalid_grant') throw new UserError('ההרשאה למייל פגה או בוטלה. צריך לחבר מחדש.'); throw new Error('token ' + (data.error || 'failed')); }
    if (data.refresh_token) await auth().update({ refreshToken: data.refresh_token });
    return data.access_token;
  }
  async function graph(tok, url, plain) { // plain: the id came from a mail link and is not an immutable one
    if (!url.startsWith(GRAPH + '/')) throw new Error('unexpected host');
    for (let i = 0; ; i++) {
      const r = await fetch(url, { headers: { authorization: 'Bearer ' + tok, ...(plain ? {} : { prefer: 'IdType="ImmutableId"' }) }, signal: AbortSignal.timeout(30000) });
      if (r.ok) return r.json();
      if (i < 2 && (r.status === 429 || r.status >= 500)) { await new Promise(z => setTimeout(z, Math.min(20, Number(r.headers.get('retry-after')) || 2) * 1000)); continue; }
      throw new Error('graph ' + r.status);
    }
  }
  async function all(tok, url) { const out = []; while (url) { const p = await graph(tok, url); out.push(...(p.value || [])); url = p['@odata.nextLink']; } return out; }
  const list = (tok, path, field, since) => all(tok, `${GRAPH}${path}?$filter=${encodeURIComponent(`${field} ge ${since}`)}&$orderby=${field}&$top=100&$select=id,internetMessageId,conversationId,subject,from,${field},webLink,parentFolderId,isDraft`);

  const clean1 = x => String(x || '').replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim(), AUTO = /^(automatic reply|auto(matic)?[- ]?reply|autoreply|out of office|מענה אוטומטי|תשובה אוטומטית)/i;
  // Put one incoming mail somewhere: a task, a filed record, or "unsure" (junk folder).
  async function place(m, ctx) {
    const key = hash(m.internetMessageId || m.id), addr = String(m.from?.emailAddress?.address || '').toLowerCase(), name = String(m.from?.emailAddress?.name || '');
    const day = dayIL(m.receivedDateTime), rec = kind => ({ kind, day, at: m.receivedDateTime }), f = m.parentFolderId, priv = ctx.priv.has(f);
    const was = (await seen(key).get()).data()?.kind, have = (await listed(key).get()).data();
    // what the office sees in "all mail"; a mail in the private folder is shown without sender and subject
    const show = (kind, why) => listed(key).set({ id: key, day, at: m.receivedDateTime, kind, why, title: priv ? 'מייל פרטי' : String(m.subject || '').trim().slice(0, 300) || '(מייל ללא נושא)', from: priv ? '' : (name && name.toLowerCase() !== addr ? name + ' ' : '').slice(0, 120) + (addr ? `(${addr})` : ''), addr: priv ? '' : addr, mailUrl: priv ? '' : String(m.webLink || '').slice(0, 900), conv: priv ? '' : m.conversationId || '', mid: m.id, private: priv });
    const why = f === ctx.junk ? 'דואר זבל' : f === ctx.deleted ? 'נמחק' : priv ? 'פרטי' : ctx.irr.has(f) ? 'תיקיית לא רלוונטי' : addr === 'noreply@misradit.com' ? 'העתק ממשרדית' : ctx.rcpt.has(m.id) ? 'אישור מסירה או קריאה של הצעת מחיר' : ctx.skip.has(addr) ? 'שולח שמדלגים עליו' : addr && addr === ctx.own && /^הצעת מחיר\s[^|]{1,20}\|/.test(String(m.subject || '').trim()) ? 'העתק של הצעה ששלחנו' : /^(delivered|read|נמסר[הו]?|נקרא[הו]?)\s*:/i.test(String(m.subject || '').replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim()) ? 'אישור מסירה או קריאה' : '';
    if (was && priv && !have?.private) { // moved to the private folder after it was recorded: take its details out of the app
      const r = db.doc('officeTasks/mail-' + key), t = (await r.get()).data();
      if (t && t.status === 'sug') { await r.update({ title: 'מייל פרטי', from: '', addr: '', mailUrl: '', mid: '', conv: '', qn: [], inn: [], po: '', files: [], status: 'drop', updatedAt: now().toISOString() }); }
      // a mail that was added to another task: nothing of it stays there
      if (have?.conv) for (const d of (await db.collection('officeTasks').where('conv', '==', have.conv).get()).docs) { const o = d.data(); if (d.id !== 'mail-' + key && (o.mids || []).includes(m.id)) await d.ref.update({ mids: o.mids.filter(x => x !== m.id), scan: '', ...(o.aiMid === m.id ? { aiMid: '' } : {}), ...(o.ai && o.ai.mid === m.id ? { ai: { ...o.ai, sum: '', due: '', orders: [], mid: '' } } : {}), updatedAt: now().toISOString() }); }
      await show(was, why); return;
    }
    if (have?.kind === 'task' && was && was !== 'task') { await seen(key).set(rec('task')); return; } // a person turned it into a task
    if (was && !(was === 'unsure' && f !== ctx.junk)) { if (!have) await show(was, was === 'task' ? '' : why); return; }
    if (why) { const kind = f === ctx.junk ? 'unsure' : 'filed'; await seen(key).set(rec(kind)); await show(kind, why); return; }
    const conv = m.conversationId || '', live = conv ? (await db.collection('officeTasks').where('conv', '==', conv).get()).docs.find(d => ['sug', 'open', 'wait'].includes(d.data().status)) : null;
    await db.runTransaction(async t => {
      const cur0 = (await t.get(seen(key))).data(); if (cur0 && cur0.kind !== 'unsure') return;
      if ((await t.get(db.doc('officeTasks/mail-' + key))).exists) { t.set(seen(key), rec('task')); return; }
      if (live) {
        const cur = await t.get(live.ref), o = cur.exists && cur.data();
        if (o && ['sug', 'open', 'wait'].includes(o.status)) {
          // an automatic answer does not end the waiting and is not read. Every other mail is added: its files and numbers are scanned and Claude reads it
          const auto = AUTO.test(clean1(m.subject)), back = o.status === 'wait' && !auto;
          t.update(live.ref, { status: back ? 'open' : o.status, updatedAt: now().toISOString(), log: [log((auto ? 'הגיע מענה אוטומטי מ-' : back ? 'הגיעה תשובה במייל מ-' : 'הגיע מייל נוסף מ-') + (name || addr)), ...(o.log || [])],
            ...(auto || !(o.mids || o.mid) ? {} : { mids: [...(o.mids || [o.mid]).filter(x => x !== m.id), m.id].slice(-10), scan: '', aiMid: m.id, aiTry: 0 }) });
          t.set(seen(key), rec('task')); return;
        }
      }
      const at = now().toISOString();
      t.set(db.doc('officeTasks/mail-' + key), { id: 'mail-' + key, status: 'sug', title: String(m.subject || '').trim().slice(0, 300) || '(מייל ללא נושא)', from: (name && name.toLowerCase() !== addr ? name + ' ' : '') .slice(0, 120) + (addr ? `(${addr})` : ''), addr, src: 'מייל', owner: '', due: '', at: day, note: '', mailUrl: String(m.webLink || '').slice(0, 900), mid: m.id, mids: [m.id], conv, createdAt: at, updatedAt: at, log: [log('נקלט מהמייל')] });
      t.set(seen(key), rec('task'));
    });
    await show('task', '');
  }
  // A reply that was sent is only written in the task's history; a person still decides that it is done.
  async function sent(m) {
    const k = seen('s' + hash(m.internetMessageId || m.id)); if (!m.conversationId || (await k.get()).exists) return;
    for (const d of (await db.collection('officeTasks').where('conv', '==', m.conversationId).get()).docs) await db.runTransaction(async t => {
      const c = await t.get(d.ref); if (!c.exists || !['sug', 'open'].includes(c.data().status) || c.data().createdAt === undefined) return;
      t.update(d.ref, { updatedAt: now().toISOString(), log: [log('נשלחה תשובה במייל'), ...(c.data().log || [])] });
    });
    await k.set({ kind: 'sent', at: m.sentDateTime });
  }
  // ---- numbers inside the mail and its files, so that a task can be matched to an existing job ----
  const itemId = o => { if (o.mid) return o.mid; try { const u = new URL(o.mailUrl); return /^outlook\.(live|office|office365)\.com$/.test(u.hostname) ? u.searchParams.get('ItemID') || '' : ''; } catch (e) { return ''; } };
  const REAL = a => a['@odata.type'] === '#microsoft.graph.fileAttachment' && !a.isInline && a.size < 12e6;
  async function filesOf(tok, id, plain) {
    const L = (await graph(tok, `${GRAPH}/me/messages/${encodeURIComponent(id)}/attachments?$select=id,name,contentType,size,isInline`, plain)).value || [], out = [];
    for (const a of L.filter(REAL).slice(0, 6)) { const f = await graph(tok, `${GRAPH}/me/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(a.id)}`, plain); if (f.contentBytes) out.push({ name: String(a.name || 'קובץ').slice(0, 150), type: a.contentType || 'application/octet-stream', buf: Buffer.from(f.contentBytes, 'base64') }); }
    return out;
  }
  const isPdf = f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
  const midsOf = o => { if (Array.isArray(o.mids) && o.mids.length) return o.mids; const id = itemId(o); return id ? [id] : []; };
  // the files of all the mails of the task, each file once
  const uniqF = L => { const k = new Set(); return L.filter(f => { const x = f.name + '|' + f.buf.length; return !k.has(x) && k.add(x); }); };
  async function scan(tok, ref, o) {
    const uni = L => [...new Set(L)], r = { quotes: [], invoices: [], po: '' }; let F = [];
    for (const id of midsOf(o)) try {
      const m = await graph(tok, `${GRAPH}/me/messages/${encodeURIComponent(id)}?$select=subject,body,hasAttachments`, !o.mid), files = m.hasAttachments ? await filesOf(tok, id, !o.mid) : [];
      for (const f of files) f.text = isPdf(f) ? await readPdf(f.buf) : '';
      const x = find({ subject: m.subject, body: m.body && m.body.content, files }); F.push(...files); r.quotes = uni([...r.quotes, ...x.quotes]); r.invoices = uni([...r.invoices, ...x.invoices]); r.po = x.po || r.po;
    } catch (e) { if (e.message !== 'graph 404' && e.message !== 'graph 400') throw e; }
    await ref.update({ scan: now().toISOString(), qn: r.quotes, inn: r.invoices, po: r.po, files: uniqF(F).map(f => f.name) });
  }
  async function scanNew(tok) {
    let n = 0;
    for (const st of ['sug', 'open', 'wait']) for (const d of (await db.collection('officeTasks').where('status', '==', st).get()).docs) {
      let o = d.data();
      if (o.mid && o.conv && !o.mids) { // once for a task from before: find the mails that were added to its conversation
        const L = (await db.collection('mailList').where('conv', '==', o.conv).get()).docs.map(x => x.data()).filter(x => x.kind === 'task' && !x.private && x.mid && x.mid !== o.mid && !AUTO.test(clean1(x.title))).sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-9), up = { mids: [o.mid, ...L.map(x => x.mid)], ...(L.length ? { scan: '', aiMid: L[L.length - 1].mid, aiTry: 0 } : {}) };
        await d.ref.update(up); o = { ...o, ...up };
      }
      if (o.scan || !o.mailUrl || n >= 25) continue; n++;
      try { await scan(tok, d.ref, o); } catch (e) { console.error('scan failed', e.message); }
    }
  }
  // ---- Claude reads the new mails (only when a manager saved a key, and did not turn it off) ----
  // The answer is kept on the task as a suggestion. A mail in the private folder, in junk or deleted is never sent.
  async function aiNew(tok, ctx, until) {
    const set = (await db.doc('settings/ai').get()).data() || {}, key = String(set.key || '').trim(); if (!key || set.mail === false) return;
    const day = dayIL(now()), uref = db.doc('mailState/ai'), old = (await uref.get()).data() || {}, mon = day.slice(0, 7);
    const u = { day, n: old.day === day ? old.n || 0 : 0, month: mon, mn: old.month === mon ? old.mn || 0 : 0, usd: old.month === mon ? old.usd || 0 : 0, err: '', at: now().toISOString() };
    const T = (await db.collection('officeTasks').where('status', '==', 'sug').get()).docs.concat((await db.collection('officeTasks').where('status', '==', 'open').get()).docs.filter(d => !d.data().jobId || d.data().aiMid)).filter(d => { const o = d.data(); return o.mid && o.scan && (!o.aiAt || o.aiMid) && (o.aiTry || 0) < 3; }).sort((a, b) => String(b.data().createdAt || '').localeCompare(String(a.data().createdAt || '')));
    if (!T.length && !old.err) return;
    const app = (await db.doc('settings/app').get()).data() || {}; let stop = false, did = 0;
    const one = async d => {
      const o = d.data(), id = o.aiMid || o.mid, seenIt = { aiAt: now().toISOString(), aiMid: '' }; // a later mail of the conversation is read by itself
      try {
        let m; try { m = await graph(tok, `${GRAPH}/me/messages/${encodeURIComponent(id)}?$select=subject,from,body,hasAttachments,parentFolderId`); } catch (e) { if (e.message !== 'graph 404' && e.message !== 'graph 400') throw e; await d.ref.update(seenIt); return; }
        if (ctx.priv.has(m.parentFolderId) || m.parentFolderId === ctx.junk || m.parentFolderId === ctx.deleted) { await d.ref.update(seenIt); return; }
        const files = m.hasAttachments ? await filesOf(tok, id) : []; for (const f of files) f.text = isPdf(f) ? await readPdf(f.buf) : '';
        const from = m.from && m.from.emailAddress ? `${m.from.emailAddress.name || ''} <${m.from.emailAddress.address || ''}>` : '';
        const x = await AI.readMail({ fetch, key, company: String(app.company || 'מ.מ.מ הנדסה מכנית'), day, subject: m.subject, from, body: strip(m.body && m.body.content), files });
        u.n++; u.mn++; u.usd = Math.round((u.usd + x.usd) * 1e6) / 1e6; did++;
        await d.ref.update({ ...seenIt, ...(x.ai ? { ai: { ...AI.join(o.aiMid ? o.ai : null, x.ai), mid: id } } : {}) });
      } catch (e) {
        console.error('ai failed', e.message); u.err = e instanceof AI.AiError ? e.message : 'הקריאה נכשלה';
        if (e.stop) { stop = true; return; } // the account or the service, not this mail
        await d.ref.update({ aiTry: (o.aiTry || 0) + 1 }).catch(() => {});
      }
    };
    let i = 0; await Promise.all([0, 1, 2].map(async () => { while (i < T.length && !stop && u.n < 250 && Date.now() < until) await one(T[i++]); }));
    if (did || u.err !== (old.err || '')) await uref.set(u);
  }
  // Copies the files of the task's mail into the app, when a person links the task to a job.
  async function files({ taskId }) {
    if (!/^[\w-]{3,60}$/.test(taskId || '')) throw new UserError('המשימה לא נמצאה.');
    const a = (await auth().get()).data(), o = (await db.doc('officeTasks/' + taskId).get()).data(); if (!a) throw new UserError('המייל לא מחובר.');
    const ids = o ? midsOf(o) : []; if (!ids.length) throw new UserError('למשימה הזאת אין מייל.');
    const tok = await token(a), F = [], out = []; for (const id of ids) try { F.push(...await filesOf(tok, id, !o.mid)); } catch (e) { if (ids.length < 2 || e.message !== 'graph 404') throw e; }
    for (const f of uniqF(F)) out.push({ ...(await save(f)), name: f.name, type: f.type, size: f.buf.length });
    return { files: out };
  }
  async function lock() {
    const r = db.doc('meta/mailLock');
    return db.runTransaction(async t => { const s = await t.get(r); if (s.exists && s.data().until > now().getTime()) return false; t.set(r, { until: now().getTime() + LOCK_MS }); return true; });
  }
  async function run() {
    const t0 = Date.now();
    const as = await auth().get(); if (!as.exists) return { connected: false };
    if (!await lock()) return { busy: true };
    const a = as.data();
    try {
      const began = now(), tok = await token(a);
      const day0 = dayIL(new Date(a.cursor).getTime() - 3600e3 < new Date(a.cursor0 || a.cursor).getTime() ? (a.cursor0 || a.cursor) : new Date(a.cursor).getTime() - 3600e3);
      const since = dayStart(day0).toISOString();
      const well = async n => (await graph(tok, `${GRAPH}/me/mailFolders/${n}?$select=id`)).id;
      const [sentId, draftId, junk, deleted] = await Promise.all(['sentitems', 'drafts', 'junkemail', 'deleteditems'].map(well));
      const folders = []; // the office folders sit inside the inbox, so walk the whole tree
      const walk = async (url, depth) => { for (const f of await all(tok, url + '?$top=100&$select=id,displayName,childFolderCount')) { folders.push(f); if (f.childFolderCount && depth < 4 && f.id !== deleted) await walk(`${GRAPH}/me/mailFolders/${f.id}/childFolders`, depth + 1); } };
      await walk(`${GRAPH}/me/mailFolders`, 0);
      const named = n => new Set(folders.filter(f => String(f.displayName).trim() === n).map(f => f.id));
      const priv = named('פרטי'), irr = named('לא רלוונטי');
      const skip = new Set((await db.collection('mailSkip').get()).docs.map(d => String(d.data().addr || '').toLowerCase()).filter(Boolean));
      const inc = (await list(tok, '/me/messages', 'receivedDateTime', since)).filter(m => !m.isDraft && m.parentFolderId !== sentId && m.parentFolderId !== draftId);
      const out = await list(tok, '/me/mailFolders/sentitems/messages', 'sentDateTime', since);
      let rcpt = new Set(); try { rcpt = await quoteTrack(tok, inc.filter(m => !priv.has(m.parentFolderId)), out, a.account); } catch (e) { console.error('quote tracking failed', e.message); }
      let fail = 0; const ctx = { junk, deleted, priv, irr, skip, rcpt, own: String(a.account || '').toLowerCase() };
      // a mail that was taken out of junk on a later day is handled like a new one
      const inJunk = new Set((await list(tok, '/me/mailFolders/junkemail/messages', 'receivedDateTime', new Date(began - 31 * 864e5).toISOString())).map(m => hash(m.internetMessageId || m.id))), here = new Set(inc.map(m => hash(m.internetMessageId || m.id)));
      for (const d of (await db.collection('mailList').where('kind', '==', 'unsure').get()).docs) {
        const x = d.data(); if (inJunk.has(d.id) || here.has(d.id) || began - new Date(x.at) > 30 * 864e5) continue;
        try {
          let m = null; try { m = await graph(tok, `${GRAPH}/me/messages/${encodeURIComponent(x.mid)}?$select=id,internetMessageId,conversationId,subject,from,receivedDateTime,webLink,parentFolderId,isDraft`); } catch (e) { if (e.message !== 'graph 404') throw e; }
          if (m) await place(m, ctx); else { await seen(d.id).set({ kind: 'filed', day: x.day, at: x.at }); await listed(d.id).update({ kind: 'filed', why: 'נמחק' }); }
          const k = (await seen(d.id).get()).data()?.kind, r = db.doc('mailRuns/auto-' + x.day), o = (await r.get()).data();
          if (o && (k === 'task' || k === 'filed')) await r.update({ unsure: Math.max(0, o.unsure - 1), [k === 'task' ? 'tasks' : 'filed']: o[k === 'task' ? 'tasks' : 'filed'] + 1 });
        } catch (e) { console.error('junk recheck failed', e.message); }
      }
      for (const m of inc) try { await place(m, ctx); } catch (e) { fail++; console.error('place failed', e.message); }
      for (const m of out) try { await sent(m); } catch (e) { console.error('sent failed', e.message); }
      await scanNew(tok);
      try { await impSync(tok, { sentId, draftId, junk, deleted, priv }); } catch (e) { console.error('imports failed', e.message); }
      // daily count: what is in the mailbox against what was recorded
      const days = {}, uniq = new Set();
      for (const m of inc) { const k = hash(m.internetMessageId || m.id); if (uniq.has(k)) continue; uniq.add(k); const d = days[dayIL(m.receivedDateTime)] ||= { total: 0, task: 0, filed: 0, unsure: 0 }; d.total++; const s = await seen(k).get(); if (s.exists) d[s.data().kind]++; }
      days[dayIL(began)] ||= { total: 0, task: 0, filed: 0, unsure: 0 };
      for (const [d, c] of Object.entries(days)) await db.doc('mailRuns/auto-' + d).set({ id: 'auto-' + d, auto: true, at: d === dayIL(began) ? began.toISOString() : new Date(dayStart(d).getTime() + 86399e3).toISOString(), from: d, total: c.total, tasks: c.task, filed: c.filed, unsure: c.unsure, note: c.unsure ? '"לא בטוח" = דואר זבל. אפשר לראות אותם בלשונית "כל המיילים".' : '' });
      // the cursor moves only when every mail was placed, so a failed one is tried again next time
      if (!fail) await auth().update({ cursor: began.toISOString(), cursor0: a.cursor0 || a.cursor });
      for (const d of (await db.collection('mailList').where('day', '<', dayIL(began - 60 * 864e5)).get()).docs) await d.ref.delete();
      await state().set({ connected: true, account: a.account, lastOk: fail ? '' : began.toISOString(), err: fail ? fail + ' מיילים לא נקלטו. ננסה שוב בבדיקה הבאה.' : '' });
      try { await aiNew(tok, ctx, t0 + 150e3); } catch (e) { console.error('ai step failed', e.message); }
      return { total: inc.length, fail };
    } catch (e) {
      const old = (await state().get()).data() || {};
      await state().set({ connected: true, account: a.account, lastOk: old.lastOk || '', err: e instanceof UserError ? e.message : 'הבדיקה האחרונה נכשלה (' + String(e.message).slice(0, 80) + '). ננסה שוב.' });
      throw e;
    } finally { await db.doc('meta/mailLock').delete(); }
  }
  // ---- purchases from abroad: every mail about an open shipment is listed next to it ----
  async function impSync(tok, ctx, only) {
    const [all0, sets] = [await rows('imports'), (await db.doc('settings/app').get()).data() || {}], open = all0.filter(x => x.stage !== 'received' && !x.cancelled); let added = 0;
    for (const x of open) {
      if (only && x.id !== only) continue;
      const mark = db.doc('meta/mail/imports/' + hash(x.id)), was = (await mark.get()).data() || {}, have = await db.collection('importMail').where('imp', '==', x.id).get(), found = new Set(have.docs.map(d => d.id));
      const arefs = [...new Set(have.docs.map(d => d.data().aref).filter(Boolean))], q0 = I.keys(x, open, sets.suppliers || []), sig = hash(q0.concat(arefs).join('|'));
      if (!only && was.sig === sig && now() - new Date(was.at) < 55 * 60e3) continue; if (!q0.length) continue;
      const since = new Date(new Date(String((x.dates || {}).ordered || x.createdAt || '').slice(0, 10) || now()).getTime() - 21 * 864e5).toISOString(), done = new Set(), todo = q0.concat(arefs.map(a => `"${a}"`));
      while (todo.length && done.size < 12) {
        const q = todo.shift(); if (done.has(q)) continue; done.add(q);
        const L = (await graph(tok, `${GRAPH}/me/messages?$search=${encodeURIComponent(q.startsWith('"') ? q.replace(/"/g, '\\"').replace(/^|$/g, '"') : `"${q}"`)}&$top=50&$select=id,internetMessageId,conversationId,subject,from,toRecipients,receivedDateTime,webLink,parentFolderId,isDraft,hasAttachments,body`)).value || [];
        for (const m of L) {
          const id = hash(x.id + (m.internetMessageId || m.id)); if (found.has(id) || m.isDraft || m.receivedDateTime < since || m.parentFolderId === ctx.draftId || m.parentFolderId === ctx.junk || m.parentFolderId === ctx.deleted || ctx.priv.has(m.parentFolderId)) continue;
          found.add(id); const out = m.parentFolderId === ctx.sentId, addr = String(m.from?.emailAddress?.address || '').toLowerCase(), body = m.body && m.body.content;
          let c = I.classify({ subject: m.subject, body, addr, out });
          if (m.hasAttachments && (out || (c.kind === 'pay' && !c.amount))) { const F = await filesOf(tok, m.id), P = out ? '' : (await Promise.all(F.filter(isPdf).slice(0, 2).map(f => readPdf(f.buf)))).join('\n'); c = I.classify({ subject: m.subject, body, addr, out, files: F.map(f => f.name), pdf: P }); }
          await db.doc('importMail/' + id).set({ id, imp: x.id, at: m.receivedDateTime, out, from: String((out ? m.toRecipients?.[0] : m.from)?.emailAddress?.name || addr).slice(0, 80), addr: out ? '' : addr, title: String(m.subject || '').trim().slice(0, 200), conv: m.conversationId || '', mailUrl: String(m.webLink || '').slice(0, 900), ...c }); added++;
          if (c.aref && !arefs.includes(c.aref)) { arefs.push(c.aref); todo.push(`"${c.aref}"`); }
        }
      }
      await mark.set({ sig: hash(q0.concat(arefs).join('|')), at: now().toISOString() });
    }
    return added;
  }
  async function impScan({ taskId }) {
    if (!/^[\w-]{3,60}$/.test(taskId || '')) throw new UserError('המשלוח לא נמצא.'); const a = (await auth().get()).data(); if (!a) throw new UserError('המייל לא מחובר.'); const tok = await token(a);
    const well = async n => (await graph(tok, `${GRAPH}/me/mailFolders/${n}?$select=id`)).id, [sentId, draftId, junk, deleted] = await Promise.all(['sentitems', 'drafts', 'junkemail', 'deleteditems'].map(well)), F = [];
    const walk = async (u, d) => { for (const f of await all(tok, u + '?$top=100&$select=id,displayName,childFolderCount')) { F.push(f); if (f.childFolderCount && d < 4 && f.id !== deleted) await walk(`${GRAPH}/me/mailFolders/${f.id}/childFolders`, d + 1); } }; await walk(`${GRAPH}/me/mailFolders`, 0);
    return { added: await impSync(tok, { sentId, draftId, junk, deleted, priv: new Set(F.filter(f => String(f.displayName).trim() === 'פרטי').map(f => f.id)) }, taskId) };
  }
  // ---- search in the whole mailbox, received and sent. Nothing is stored; the private folder and drafts are left out ----
  async function mailSearch({ q }) {
    const w = String(q || '').replace(/["\\:()<>=*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100); if (w.length < 2) throw new UserError('רשום לפחות שני תווים לחיפוש.');
    const a = (await auth().get()).data(); if (!a) throw new UserError('המייל לא מחובר.'); const tok = await token(a);
    const well = async n => (await graph(tok, `${GRAPH}/me/mailFolders/${n}?$select=id`)).id, [sentId, draftId, junk, deleted] = await Promise.all(['sentitems', 'drafts', 'junkemail', 'deleteditems'].map(well)), F = [];
    const walk = async (u, d) => { for (const f of await all(tok, u + '?$top=100&$select=id,displayName,childFolderCount')) { F.push(f); if (f.childFolderCount && d < 4 && f.id !== deleted) await walk(`${GRAPH}/me/mailFolders/${f.id}/childFolders`, d + 1); } }; await walk(`${GRAPH}/me/mailFolders`, 0);
    const name = new Map(F.map(f => [f.id, String(f.displayName).trim()])), who = p => { const e = (p && p.emailAddress) || {}, n = String(e.name || '').trim(), ad = String(e.address || '').toLowerCase(); return (n && n.toLowerCase() !== ad ? n + ' ' : '') + (ad ? `(${ad})` : ''); };
    const L = (await graph(tok, `${GRAPH}/me/messages?$search=${encodeURIComponent(`"${w}"`)}&$top=100&$select=id,internetMessageId,conversationId,subject,from,toRecipients,receivedDateTime,webLink,parentFolderId,isDraft,hasAttachments,bodyPreview`)).value || [], seen = new Set(), out = [];
    for (const m of L) {
      const f = m.parentFolderId, id = hash(m.internetMessageId || m.id); if (m.isDraft || f === draftId || name.get(f) === 'פרטי' || seen.has(id)) continue; seen.add(id); const sent = f === sentId;
      out.push({ id, mid: m.id, at: m.receivedDateTime, out: sent, title: String(m.subject || '').trim().slice(0, 300) || '(מייל ללא נושא)', from: who(m.from).slice(0, 160), addr: String(m.from?.emailAddress?.address || '').toLowerCase(), to: (m.toRecipients || []).map(who).join(', ').slice(0, 300), text: String(m.bodyPreview || '').replace(/\s+/g, ' ').trim().slice(0, 200), att: !!m.hasAttachments, conv: m.conversationId || '', mailUrl: String(m.webLink || '').slice(0, 900), place: sent ? 'נשלח' : f === junk ? 'דואר זבל' : f === deleted ? 'נמחק' : name.get(f) || '' });
    }
    return { list: out.sort((x, y) => String(y.at).localeCompare(String(x.at))), more: L.length >= 100 };
  }
  // ---- a quote that is sent to a customer from the app, and what came back: receipts, a bounce, a reply, the customer's click ----
  async function quoteSend({ taskId, to, subject, text, pdf, pdfName, detail, by }) {
    const j = /^[\w-]{3,60}$/.test(taskId || '') ? (await db.doc('jobs/' + taskId).get()).data() : null; if (!j) throw new UserError('העבודה לא נמצאה.');
    const list = [...new Set((Array.isArray(to) ? to : []).map(x => String(x).trim()).filter(Boolean))]; if (!list.length || list.length > 6 || list.some(x => !Q.MAIL.test(x))) throw new UserError('כתובת המייל לא תקינה.');
    if (typeof pdf !== 'string' || !/^JVBER[A-Za-z0-9+/]+=*$/.test(pdf)) throw new UserError('קובץ ההצעה לא תקין.'); if (pdf.length > 4.0e6) throw new UserError('קובץ ההצעה גדול מדי למייל. סמנו פחות תמונות.');
    const { tok } = await sender(), set = (await db.doc('settings/app').get()).data() || {}, id = require('node:crypto').randomBytes(16).toString('hex'), no = String((j.quote || {}).extNo || j.no || ''), ref = db.doc('quoteMail/' + id);
    const s = String(subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200) || 'הצעת מחיר ' + no;
    // written before sending, so the link in the mail always works and nothing is sent without a trace
    await ref.set({ id, job: taskId, jobNo: String(j.no || ''), no, to: list, subject: s, by: by || '', detail: detail === true, status: 'sending', sentAt: now().toISOString(), open: true, conv: '', ackAt: '', dlvAt: '', readAt: '', replyAt: '', bounceAt: '', url: '' });
    const st = await post(tok, list, { subject: s, html: Q.letter(String(text || '').slice(0, 5000), id, B.signature(set)), receipts: true, files: [{ name: (String(pdfName || '').replace(/[\\/:*?"<>|\r\n]+/g, '-').replace(/\.pdf$/i, '').slice(0, 80) || 'quote') + '.pdf', type: 'application/pdf', b64: pdf }] });
    await ref.update({ status: st, open: st !== 'error' }); if (st === 'error') throw new UserError('המייל לא נשלח. נסו שוב.');
    return { id, status: st, to: list };
  }
  // Marks the waiting quotes from the mails of this run. Returns the ids of receipt mails: they are filed and do not become office tasks.
  async function quoteTrack(tok, inc, out, account) {
    const rc = new Set(), L = (await db.collection('quoteMail').where('open', '==', true).get()).docs; if (!L.length) return rc; const own = String(account || '').toLowerCase();
    for (const d of L) {
      const q = d.data(), t0 = new Date(q.sentAt).getTime(), up = {}; if (now() - t0 > 45 * 864e5) { await d.ref.update({ open: false }); continue; }
      let conv = q.conv; if (!conv) { const m = out.filter(m => String(m.subject || '').trim() === q.subject && Math.abs(new Date(m.sentDateTime) - t0) < 6 * 60e3).sort((a, b) => Math.abs(new Date(a.sentDateTime) - t0) - Math.abs(new Date(b.sentDateTime) - t0))[0]; if (m && m.conversationId) { conv = up.conv = m.conversationId; if (q.status === 'check') up.status = 'sent'; } }
      for (const m of inc) {
        const at = m.receivedDateTime, from = String(m.from?.emailAddress?.address || '').toLowerCase(); if (new Date(at).getTime() < t0 - 60e3 || from === own) continue;
        const kind = Q.kind(m.subject, from), same = (conv && m.conversationId === conv) || String(m.subject || '').includes(q.subject);
        if (!same) { if (kind !== 'bounce' || q.bounceAt || new Date(at) - t0 > 5 * 864e5) continue; const b = await graph(tok, `${GRAPH}/me/messages/${encodeURIComponent(m.id)}?$select=body,subject`); const x = String(b.body?.content || '').toLowerCase(); if (!q.to.some(a => x.includes(a.toLowerCase())) || !x.includes(q.no)) continue; }
        // two sendings with one subject: a receipt belongs to the latest one before it
        if (L.some(o => o.id !== d.id && o.data().subject === q.subject && new Date(o.data().sentAt).getTime() > t0 && new Date(o.data().sentAt) <= new Date(at))) continue;
        if (kind === 'delivered' || kind === 'read') rc.add(m.id);
        if ((kind === 'delivered' || kind === 'read') && q.bounceAt === at) q.bounceAt = up.bounceAt = ''; // a receipt that an older version took for a bounce
        const f = { delivered: 'dlvAt', read: 'readAt', bounce: 'bounceAt', reply: 'replyAt' }[kind]; if (!f || q[f] || up[f]) continue;
        up[f] = at; if (kind === 'reply') up.url = String(m.webLink || '').slice(0, 900);
      }
      if (Object.keys(up).length) await d.ref.update(up);
    }
    return rc;
  }
  // The page behind the link in the mail. Opening it changes nothing (mail scanners open links); only the button does.
  async function quoteAck({ method, token: t }) {
    const ref = /^[a-f0-9]{32}$/.test(String(t || '')) ? db.doc('quoteMail/' + t) : null, q = ref && (await ref.get()).data(), set = (await db.doc('settings/app').get()).data() || {};
    if (!q) return { status: 404, html: Q.page(set, 'none') };
    if (method === 'POST' && !q.ackAt) { q.ackAt = now().toISOString(); await ref.update({ ackAt: q.ackAt }); }
    return { status: 200, html: Q.page(set, q.ackAt ? 'done' : 'ask', q) };
  }
  // ---- monthly letters: what the customer has to pay this month. Off until a manager turns it on ----
  async function billState(x) { const ref = db.doc('mailState/bill'); await ref.set({ on: false, canSend: false, ...((await ref.get()).data() || {}), ...x }); }
  const cfg = async () => (await db.doc('meta/billing').get()).data() || {};
  const rows = async n => (await db.collection(n).get()).docs.map(d => ({ ...d.data(), id: d.id }));
  async function billData() { const [jobs, customers, bcalls, custDocs, payments] = await Promise.all(['jobs', 'customers', 'bcalls', 'custDocs', 'payments'].map(rows)); return { jobs, customers, bcalls, custDocs, payments, settings: (await db.doc('settings/app').get()).data() || {} }; }
  const okYm = ym => { if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(ym || '')) throw new UserError('חודש לא תקין.'); return ym; };
  const mailId = (ym, party) => ym + '_' + hash(B.key(party)).slice(0, 20);
  async function post(tok, to, l) {
    let r; try { r = await fetch(GRAPH + '/me/sendMail', { method: 'POST', headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: JSON.stringify({ message: { subject: l.subject, body: { contentType: 'HTML', content: l.html }, toRecipients: to.map(address => ({ emailAddress: { address } })), attachments: [{ '@odata.type': '#microsoft.graph.fileAttachment', name: 'logo.png', contentType: 'image/png', contentBytes: LOGO, isInline: true, contentId: 'mmmlogo' }, ...(l.files || []).map(f => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: f.name, contentType: f.type, contentBytes: f.b64 }))], ...(l.receipts ? { isDeliveryReceiptRequested: true, isReadReceiptRequested: true } : {}) }, saveToSentItems: true }), signal: AbortSignal.timeout(l.files ? 90000 : 30000) }); } catch (e) { return 'check'; } // no answer: it may have gone out
    return r.ok ? 'sent' : r.status >= 500 ? 'check' : 'error';
  }
  async function sender() { const a = (await auth().get()).data(); if (!a) throw new UserError('המייל לא מחובר.'); if (!a.send) throw new UserError('אין עדיין הרשאת שליחה. צריך לחבר את המייל מחדש.'); return { a, tok: await token(a) }; }
  async function billPreview({ ym }) {
    const data = await billData(), P = B.plan(data, okYm(ym)), c = await cfg(), out = [];
    for (const g of P) { const s = (await db.doc('custMail/' + mailId(ym, g.party)).get()).data(); out.push({ party: g.party, to: g.to, sum: g.sum, why: g.why, status: s ? s.status : '', docs: g.docs.map(d => ({ no: d.no, due: d.due, left: d.left })) }); }
    return { list: out, bank: c.bank || '', logo: true, on: !!c.on };
  }
  const own = (c, bank) => ({ ...c, bank: bank == null ? c.bank || '' : String(bank).slice(0, 600) });
  async function billSet({ on, bank, by }) {
    if (on) await sender(); const c = await cfg(); await db.doc('meta/billing').set({ ...own(c, bank), on: !!on, by: by || '', at: now().toISOString() }); await billState({ on: !!on }); return { on: !!on };
  }
  // A sample goes only to our own mailbox.
  async function billTest({ ym, party, bank }) {
    const c = own(await cfg(), bank); await db.doc('meta/billing').set(c);
    const data = await billData(), g = B.plan(data, okYm(ym)).find(x => !party || x.party === party) || { party: 'לקוח לדוגמה', sum: 1180, docs: [{ no: '12345', date: ym + '-01', due: ym + '-28', left: 1180 }] };
    const { a, tok } = await sender(), l = B.letter(g, ym, data.settings, c.bank), st = await post(tok, [a.account], { ...l, subject: 'ניסיון, לא נשלח ללקוח: ' + l.subject }); if (st !== 'sent') throw new UserError('המייל לא נשלח. נסו שוב.'); return { to: a.account, party: g.party };
  }
  async function billSend({ ym, party }) {
    okYm(ym); if (ym !== dayIL(now()).slice(0, 7)) throw new UserError('אפשר לשלוח רק את החודש הנוכחי.');
    const { tok } = await sender(), data = await billData(), { bank } = await cfg(); let sent = 0, bad = 0;
    for (const g of B.plan(data, ym)) {
      if (g.why || (party && g.party !== party)) continue; const ref = db.doc('custMail/' + mailId(ym, g.party));
      // claimed before sending, so the same customer never gets the same month twice
      const mine = await db.runTransaction(async t => { const s = await t.get(ref); if (s.exists && s.data().status !== 'error') return false; t.set(ref, { id: mailId(ym, g.party), ym, party: g.party, to: g.to, sum: g.sum, docs: g.docs.map(d => ({ no: d.no, due: d.due, left: d.left })), status: 'check', at: now().toISOString() }); return true; });
      if (!mine) continue; const st = await post(tok, g.to, B.letter(g, ym, data.settings, bank)); await ref.update({ status: st, at: now().toISOString() }); if (st === 'sent') sent++; else bad++;
    }
    await billState({ last: { ym, at: now().toISOString(), sent, bad }, err: bad ? bad + ' מיילים ללקוחות לא נשלחו או שצריך לבדוק אותם.' : '' }); return { sent, bad };
  }
  // Runs every morning at the start of the month; sends on the first Sunday-to-Thursday day.
  async function billMonthly() {
    const day = dayIL(now()), ym = day.slice(0, 7), wd = new Date(day + 'T12:00:00Z').getUTCDay(), c = await cfg(); if (!c.on || c.done === ym || +day.slice(8) > 7 || wd > 4) return { skipped: true };
    try { const r = await billSend({ ym }); if (!r.bad) await db.doc('meta/billing').update({ done: ym }); return r; }
    catch (e) { await billState({ err: 'השליחה החודשית ללקוחות לא יצאה: ' + (e instanceof UserError ? e.message : 'תקלה. ננסה שוב מחר בבוקר.') }); throw e; }
  }
  return { start, poll, run, disconnect, files, billPreview, billSet, billTest, billSend, billMonthly, impScan, mailSearch, quoteSend, quoteAck };
}
module.exports = { make, UserError, dayStart, dayIL, hash };
