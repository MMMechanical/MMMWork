const test = require('node:test'), assert = require('node:assert');
const { dayStart, hash } = require('./core');
const { world } = require('./world');
let n = 0; const M = (o = {}) => ({ id: 'i' + ++n, internetMessageId: '<' + n + '>', conversationId: 'c' + n, subject: 'נושא ' + n, from: { emailAddress: { name: 'דנה', address: 'Dana@x.co' } }, receivedDateTime: '2026-12-25T07:00:00Z', webLink: 'https://outlook.live.com/owa/?ItemID=1', parentFolderId: 'in', isDraft: false, ...o });
const adr = a => ({ emailAddress: { name: a, address: a } });

test('day starts, summer and winter', () => { assert.equal(dayStart('2026-12-25').toISOString(), '2026-12-24T22:00:00.000Z'); assert.equal(dayStart('2026-07-01').toISOString(), '2026-06-30T21:00:00.000Z'); });
test('every mail is counted once and placed', async () => {
  const w = world(); await w.connect(); await w.db.doc('mailSkip/a').set({ addr: 'news@z.com' });
  w.inbox = [M(), M({ from: adr('noreply@misradit.com') }), M({ from: adr('News@z.com') }), M({ parentFolderId: 'P' }), M({ parentFolderId: 'junkemail' }), M({ parentFolderId: 'sentitems' }), M({ subject: '' })];
  await w.m.run(); await w.m.run();
  const r = w.get('mailRuns/auto-2026-12-25'); assert.deepEqual([r.total, r.tasks, r.filed, r.unsure], [6, 2, 3, 1]);
  assert.equal(w.tasks().length, 2); assert.ok(w.tasks().every(t => t.status === 'sug')); assert.equal(w.get('mailState/status').err, ''); assert.equal(w.get('meta/mailAuth').refreshToken, 'r2');
  assert.ok(w.calls.every(([m, u]) => m === 'GET' || u.startsWith('https://login.microsoftonline.com/')), 'mailbox is only read');
});
test('reply moves waiting task back, closed thread opens a new one, person edits are kept', async () => {
  const w = world(); await w.connect(); w.inbox = [M({ conversationId: 'T' })]; await w.m.run();
  const id = w.tasks()[0].id; await w.db.doc('officeTasks/' + id).update({ status: 'wait', owner: 'מעיין', due: '2026-12-30' });
  w.inbox.push(M({ conversationId: 'T' })); await w.m.run(); let t = w.get('officeTasks/' + id); assert.deepEqual([t.status, t.owner, t.due, w.tasks().length], ['open', 'מעיין', '2026-12-30', 1]);
  w.sent = [{ id: 's', internetMessageId: '<s>', conversationId: 'T', sentDateTime: '2026-12-25T07:30:00Z' }]; await w.m.run(); await w.m.run();
  t = w.get('officeTasks/' + id); assert.equal(t.status, 'open'); assert.equal(t.log.filter(l => l.text.includes('נשלחה')).length, 1);
  await w.db.doc('officeTasks/' + id).update({ status: 'done' }); w.inbox.push(M({ conversationId: 'T' })); await w.m.run(); assert.equal(w.tasks().length, 2); assert.equal(w.get('officeTasks/' + id).status, 'done');
});
test('late mail around midnight and after an outage is not lost', async () => {
  const w = world(); await w.connect(); await w.m.run(); w.down = true; w.t = new Date('2026-12-26T09:00:00Z'); await assert.rejects(w.m.run()); assert.ok(w.get('mailState/status').err); assert.equal(w.get('meta/mailLock'), undefined);
  w.down = false; w.t = new Date('2026-12-28T09:00:00Z'); w.inbox = [M({ receivedDateTime: '2026-12-25T21:59:00Z' }), M({ receivedDateTime: '2026-12-25T22:01:00Z' }), M({ receivedDateTime: '2026-12-27T10:00:00Z' })]; await w.m.run();
  assert.equal(w.tasks().length, 3); assert.equal(w.get('mailRuns/auto-2026-12-25').total, 1); assert.equal(w.get('mailRuns/auto-2026-12-26').total, 1); assert.equal(w.get('mailRuns/auto-2026-12-28').total, 0);
});
test('one mail that fails is retried and shows in the count', async () => {
  const w = world(); await w.connect(); w.inbox = [M(), M()]; const o = w.db.runTransaction; let k = 0; w.db.runTransaction = f => ++k === 2 ? Promise.reject(new Error('x')) : o(f); await w.m.run();
  let r = w.get('mailRuns/auto-2026-12-25'); assert.deepEqual([r.total, r.tasks], [2, 1]); assert.match(w.get('mailState/status').err, /1 מיילים/);
  w.db.runTransaction = o; await w.m.run(); r = w.get('mailRuns/auto-2026-12-25'); assert.deepEqual([r.total, r.tasks], [2, 2]);
});
test('revoked access, lock, bad input', async () => {
  const w = world(); assert.deepEqual(await w.m.run(), { connected: false }); await assert.rejects(w.m.start({ clientId: 'x', from: '2026-12-25' })); await w.connect();
  w.grant = false; await assert.rejects(w.m.run()); assert.match(w.get('mailState/status').err, /לחבר מחדש/);
  w.grant = true; await w.db.doc('meta/mailLock').set({ until: w.t.getTime() + 1000 }); assert.deepEqual(await w.m.run(), { busy: true });
});

test('irrelevant folder, list for the office, private details stay out', async () => {
  const w = world(); await w.connect(); const p = M({ parentFolderId: 'P', subject: 'סודי' }), q = M({ subject: 'אישי' }); w.inbox = [M({ parentFolderId: 'X' }), p, q];
  await w.m.run(); const L = () => [...w.db.D].filter(([k]) => k.startsWith('mailList/')).map(x => x[1]);
  assert.deepEqual(L().map(x => x.kind).sort(), ['filed', 'filed', 'task']); assert.ok(!JSON.stringify(L()).includes('סודי'));
  q.parentFolderId = 'P'; await w.m.run(); assert.ok(![...w.db.D.values()].some(v => JSON.stringify(v).includes('אישי'))); assert.equal(w.tasks()[0].status, 'drop'); assert.equal(w.get('mailRuns/auto-2026-12-25').total, 3);
});
test('mail taken out of junk becomes a task, same day and later; deleted one is filed', async () => {
  const w = world(); await w.connect(); const J = () => M({ parentFolderId: 'junkemail' }), a = J(), b = J(), c = J(); w.inbox = [a, b, c]; await w.m.run(); assert.equal(w.tasks().length, 0);
  a.parentFolderId = 'in'; await w.m.run(); assert.equal(w.tasks().length, 1);
  w.t = new Date('2026-12-29T08:00:00Z'); await w.m.run(); b.parentFolderId = 'in'; w.inbox = [a, b]; await w.m.run(); await w.m.run(); assert.equal(w.tasks().length, 2);
  const r = w.get('mailRuns/auto-2026-12-25'); assert.deepEqual([r.total, r.tasks, r.filed, r.unsure], [3, 2, 1, 0]);
});
test('task made by a person from the list is kept and counted; records made before this version get a list row', async () => {
  const w = world(); await w.connect(); const a = M({ parentFolderId: 'junkemail' }), b = M(); w.inbox = [a, b]; await w.m.run(); const k = hash(a.internetMessageId);
  await w.db.doc('officeTasks/mail-' + k).set({ id: 'mail-' + k, status: 'open', owner: 'מעיין', title: 'x', createdAt: 'z' }); await w.db.doc('mailList/' + k).update({ kind: 'task' });
  a.parentFolderId = 'in'; await w.m.run(); assert.equal(w.get('officeTasks/mail-' + k).owner, 'מעיין'); assert.equal(w.get('mailRuns/auto-2026-12-25').tasks, 2);
  await w.db.doc('mailList/' + hash(b.internetMessageId)).delete(); await w.m.run(); assert.equal(w.get('mailList/' + hash(b.internetMessageId)).kind, 'task'); assert.equal(w.tasks().length, 2);
});

test('our numbers and the order number are found in subject, body, file text and file name', () => {
  const { find } = require('./scan'), f = x => { const r = find(x); return [r.quotes.sort().join(), r.invoices.sort().join(), r.po]; };
  assert.deepEqual(f({ subject: 'הזמנה חדשה עבורך PO26XX001234', body: '<p>שלום</p>', files: [{ name: 'a.pdf', text: 'פרויקט 24083\nבהתאם להצעתכם - 12024\nעבור' }] }), ['12024', '', 'PO26XX001234']);
  assert.deepEqual(f({ subject: 'x', files: [{ name: '20260101101010_1_12024.pdf', text: '' }] }), ['12024', '', '']);
  assert.deepEqual(f({ subject: 'הזמנת עבודה', body: 'מצורפת הזמנת עבודה עבור הצעת מחיר 12005 למלון' }), ['12005', '', '']);
  assert.deepEqual(f({ subject: 'הזמנת רכש: תיקון (הצעת מחיר 11850, 11852)' }), ['11850,11852', '', '']);
  assert.deepEqual(f({ subject: 'חשבונית מס 16001-16002 עבור' }), ['', '16001,16002', '']);
  assert.deepEqual(f({ subject: 'הזמנת רכש 4500000001' }), ['', '', '4500000001']);
  assert.deepEqual(f({ subject: 'הצעה', body: 'סה"כ 12,500.00 ש"ח, 12500.00 ש"ח, טל 0501234567' }), ['', '', '']);
});
test('live tasks are scanned once, imported ones too; files are copied only on request', async () => {
  const w = world(); await w.connect(); const a = M({ subject: 'הזמנה PO26XX001234', hasAttachments: true, files: [{ name: 'po.pdf', text: 'להצעתכם - 12024' }, { name: 'logo.png', text: 'x', inline: true }] }); w.inbox = [a];
  const b = M({ subject: 'הצעת מחיר 12005', receivedDateTime: '2026-12-21T07:00:00Z' }); w.inbox.push(b); await w.db.doc('officeTasks/imp-1').set({ id: 'imp-1', status: 'sug', title: 'x', mailUrl: 'https://outlook.live.com/owa/?ItemID=' + b.id + '&x=1' });
  await w.m.run(); const t = w.tasks().find(x => x.po); assert.deepEqual([t.qn, t.po, t.files], [['12024'], 'PO26XX001234', ['po.pdf']]); assert.deepEqual(w.get('officeTasks/imp-1').qn, ['12005']); assert.equal(w.saved.length, 0);
  const n = w.calls.length; await w.m.run(); assert.ok(!w.calls.slice(n).some(c => c[1].includes('attachments')));
  const r = await w.m.files({ taskId: t.id }); assert.deepEqual(r.files.map(f => [f.id, f.name]), [['f1', 'po.pdf']]); await assert.rejects(w.m.files({ taskId: '../x' }));
});
test('a copy of our own quote and a receipt do not become tasks, a mail we sent ourselves and an answer do', async () => {
  const w = world(); await w.connect(); const own = w.get('meta/mailAuth').account; assert.ok(own);
  w.inbox = [M({ from: adr(own), subject: 'הצעת מחיר 1415 | חברה | לקוח' }), M({ subject: '\u200fנמסרה: הצעת מחיר 1415 | חברה' }), M({ from: adr(own), subject: 'הזמנה סרוקה' }), M({ subject: 'RE: הצעת מחיר 1415 | חברה | לקוח' })];
  await w.m.run(); assert.deepEqual(w.tasks().map(t => t.title).sort(), ['RE: הצעת מחיר 1415 | חברה | לקוח', 'הזמנה סרוקה'].sort());
});

test('a later mail of a conversation is read too: summary, files, orders; an automatic answer is not', async () => {
  const w = world(); await w.connect(); await w.db.doc('settings/ai').set({ key: 'k' });
  w.aiAns = b => { const t = JSON.stringify(b.messages); return t.includes('SECOND') ? { category: 'order', summary: 'שני', due: '', orders: [{ number: 'PO777', quotes: ['1434'], net: 100, what: 'x', page: 1 }] } : t.includes('THIRD') ? { category: 'cust', summary: 'שלישי', due: '', orders: [] } : { category: 'rfq', summary: 'ראשון', due: '', orders: [] }; };
  const a = M({ conversationId: 'T', body: { content: 'FIRST' }, hasAttachments: true, files: [{ name: 'a.pdf', text: 'a' }] }); w.inbox = [a]; await w.m.run(); await w.m.run();
  const id = w.tasks()[0].id, T = () => w.get('officeTasks/' + id); assert.deepEqual([T().ai.sum, T().ai.cat, T().ai.mid, w.ai.length], ['ראשון', 'rfq', a.id, 1]);
  await w.db.doc('officeTasks/' + id).update({ status: 'wait', jobId: 'J' });
  w.inbox.push(M({ conversationId: 'T', subject: 'Automatic reply: x', body: { content: 'AUTO' } })); await w.m.run(); await w.m.run(); assert.deepEqual([T().status, w.ai.length, T().mids.length], ['wait', 1, 1]);
  const b = M({ conversationId: 'T', body: { content: 'SECOND' }, hasAttachments: true, files: [{ name: 'a.pdf', text: 'a' }, { name: 'PO777.pdf', text: 'b' }] }); w.inbox.push(b); await w.m.run(); await w.m.run();
  assert.deepEqual([T().status, T().ai.sum, T().ai.cat, T().ai.mid, T().aiMid, T().files.join(), T().jobId, w.ai.length], ['open', 'שני', 'order', b.id, '', 'a.pdf,PO777.pdf', 'J', 2]);
  const c = M({ conversationId: 'T', body: { content: 'THIRD' } }); w.inbox.push(c); await w.m.run(); await w.m.run(); assert.deepEqual([T().ai.sum, T().ai.cat, T().ai.orders.length, w.ai.length], ['שלישי', 'order', 1, 3]);
  assert.equal((await w.m.files({ taskId: id })).files.length, 2); assert.equal(w.tasks().length, 1);
  c.parentFolderId = 'P'; await w.m.run(); assert.deepEqual([T().ai.sum, T().mids.length], ['', 2]);
});
test('tasks from before: mails that were already added are found once', async () => {
  const w = world(); await w.connect(); await w.db.doc('settings/ai').set({ key: 'k' }); const a = M({ conversationId: 'T' }), b = M({ conversationId: 'T' }); w.inbox = [a, b]; await w.m.run(); await w.m.run();
  const id = w.tasks()[0].id, t = w.get('officeTasks/' + id); delete t.mids; delete t.ai.mid; w.db.D.set('officeTasks/' + id, t); const n = w.ai.length; await w.m.run(); await w.m.run(); await w.m.run();
  assert.deepEqual([w.get('officeTasks/' + id).mids, w.get('officeTasks/' + id).ai.mid, w.ai.length], [[a.id, b.id], b.id, n + 1]);
});
