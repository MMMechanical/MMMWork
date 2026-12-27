const test = require('node:test'), assert = require('node:assert');
const Q = require('./quotes'), { world } = require('./world');
const PDF = Buffer.from('%PDF-1.4 test').toString('base64'), job = { no: '1395', quote: {} }, H = (id, o) => ({ id, internetMessageId: '<' + id + '>', conversationId: 'z' + id, from: { emailAddress: { name: 'לקוח', address: 'c@cust.co.il' } }, isDraft: false, parentFolderId: 'in', webLink: 'https://outlook.live.com/' + id, body: { content: '' }, ...o });
const go = async (send = true) => { const w = world(); await w.connect(send); await w.db.doc('jobs/job1').set(job); await w.db.doc('settings/app').set({}); return w; };
const S = (w, o) => w.m.quoteSend({ taskId: 'job1', to: ['c@cust.co.il'], subject: 'הצעת מחיר 1395 | מ.מ.מ', text: 'שלום <b>\nמצורף', pdf: PDF, pdfName: 'הצעת-מחיר-1395.pdf', by: 'מעיין', ...o });
test('what a returning mail means', () => {
  const T = { 'Delivered: X': 'delivered', 'נמסר: X': 'delivered', '\u200f\u200fנמסרה: X': 'delivered', 'נקראה: X': 'read', 'לא נקראה: X': 'other', 'Read: X': 'read', '\u200fנקרא: X': 'read', 'Not read: X': 'other', 'לא נקרא: X': 'other', 'Undeliverable: X': 'bounce', 'Delivery Status Notification (Failure)': 'bounce', 'Automatic reply: X': 'other', 'RE: X': 'reply', 'השב: X': 'reply' };
  for (const [s, k] of Object.entries(T)) assert.equal(Q.kind(s, 'c@cust.co.il'), k, s); assert.equal(Q.kind('\u200fנמסרה: X', 'postmaster@x.com'), 'delivered'); assert.equal(Q.kind('Delivery Status Notification (Delay)', 'mailer-daemon@x.com'), 'other');
});
test('sending: file, receipts, link; bad input is refused; nothing without permission', async () => {
  const w = await go(); w.t = new Date('2026-12-26T09:00:00Z'); const r = await S(w); assert.match(r.id, /^[a-f0-9]{32}$/);
  const m = w.mail[0]; assert.deepEqual(m.to, ['c@cust.co.il']); assert.ok(m.rcpt); assert.equal(m.files[1].name, 'הצעת-מחיר-1395.pdf'); assert.equal(m.files[1].contentBytes, PDF); assert.ok(m.html.includes('quoteAck?t=' + r.id) && m.html.includes('שלום &lt;b&gt;<br>') && m.html.includes('cid:mmmlogo'));
  assert.equal(w.get('quoteMail/' + r.id).status, 'sent'); for (const o of [{ to: [] }, { to: ['x'] }, { to: 'c@cust.co.il' }, { pdf: 'PGh0' }, { taskId: 'nope' }, { taskId: '../x' }]) await assert.rejects(S(w, o)); assert.equal(w.mail.length, 1);
  w.sendStatus = [400]; await assert.rejects(S(w), /לא נשלח/); assert.ok([...w.db.D].some(([k, v]) => k.startsWith('quoteMail/') && v.status === 'error' && !v.open)); w.sendStatus = ['drop']; assert.equal((await S(w)).status, 'check');
  const n = await go(false); await assert.rejects(S(n), /הרשאת שליחה/); assert.equal(n.mail.length, 0);
});
test('receipts, reply and bounce reach the quote; receipts are not office tasks', async () => {
  const w = await go(); w.t = new Date('2026-12-26T09:00:00Z'); const r = await S(w), sub = 'הצעת מחיר 1395 | מ.מ.מ', at = m => `2026-12-26T09:${m}:00Z`;
  w.sent = [H('s', { subject: sub, conversationId: 'C', sentDateTime: at('00'), from: { emailAddress: { address: 'x@live.com' } } })];
  w.inbox = [H('d', { subject: 'Delivered: ' + sub, receivedDateTime: at('01') }), H('r', { subject: 'נקרא: ' + sub, receivedDateTime: at('05') }), H('o', { subject: 'משהו אחר', receivedDateTime: at('06') })]; w.t = new Date(at('15')); await w.m.run();
  let q = w.get('quoteMail/' + r.id); assert.equal(q.conv, 'C'); assert.equal(q.dlvAt, at('01')); assert.equal(q.readAt, at('05')); assert.equal(q.replyAt, ''); assert.deepEqual(w.tasks().map(t => t.title), ['משהו אחר']);
  w.inbox.push(H('p', { subject: 'RE: ' + sub, conversationId: 'C', receivedDateTime: at('20') })); w.t = new Date(at('30')); await w.m.run(); q = w.get('quoteMail/' + r.id); assert.equal(q.replyAt, at('20')); assert.equal(q.bounceAt, ''); assert.equal(w.tasks().length, 2);
  const r2 = await S(w, { subject: 'הצעה 2', to: ['bad@cust.co.il'] }); w.inbox.push(H('b', { subject: 'Undeliverable mail', from: { emailAddress: { address: 'postmaster@outlook.com' } }, receivedDateTime: at('40'), body: { content: 'failed for BAD@cust.co.il, הצעת מחיר 1395' } })); w.t = new Date(at('45')); await w.m.run(); assert.equal(w.get('quoteMail/' + r2.id).bounceAt, at('40')); assert.equal(w.get('quoteMail/' + r.id).bounceAt, '');
});
test('a receipt that was taken for a bounce is corrected', async () => {
  const w = await go(); w.t = new Date('2026-12-26T09:00:00Z'); const r = await S(w), at = '2026-12-26T09:01:00Z', k = 'quoteMail/' + r.id; await w.db.doc(k).update({ bounceAt: at });
  w.inbox = [H('d', { subject: '\u200fנמסרה: הצעת מחיר 1395 | מ.מ.מ', from: { emailAddress: { address: 'postmaster@cust.co.il' } }, receivedDateTime: at })]; w.t = new Date('2026-12-26T09:15:00Z'); await w.m.run();
  assert.equal(w.get(k).bounceAt, ''); assert.equal(w.get(k).dlvAt, at); assert.equal(w.tasks().length, 0);
});
test('the confirmation page: opening does nothing, the button records once', async () => {
  const w = await go(), r = await S(w); let p = await w.m.quoteAck({ method: 'GET', token: r.id }); assert.equal(p.status, 200); assert.match(p.html, /<form method="post">/); assert.equal(w.get('quoteMail/' + r.id).ackAt, '');
  w.t = new Date('2026-12-26T10:00:00Z'); p = await w.m.quoteAck({ method: 'POST', token: r.id }); assert.match(p.html, /תודה/); w.t = new Date('2026-12-27T10:00:00Z'); await w.m.quoteAck({ method: 'POST', token: r.id }); assert.equal(w.get('quoteMail/' + r.id).ackAt, '2026-12-26T10:00:00.000Z');
  for (const t of ['x', '../jobs/job1', undefined, ['a'], 'f'.repeat(32)]) assert.equal((await w.m.quoteAck({ method: 'POST', token: t })).status, 404);
});
