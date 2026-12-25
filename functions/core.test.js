const test = require('node:test'), assert = require('node:assert');
const { make, dayStart, hash } = require('./core');
function fakeDb() {
  const D = new Map(), c = x => JSON.parse(JSON.stringify(x));
  const ref = p => ({ path: p, get: async () => snap(p), set: async d => { D.set(p, c(d)); }, update: async d => { if (!D.has(p)) throw new Error('missing'); D.set(p, { ...D.get(p), ...c(d) }); }, delete: async () => { D.delete(p); } });
  const snap = p => ({ exists: D.has(p), data: () => D.has(p) ? c(D.get(p)) : undefined, ref: ref(p), id: p.split('/').pop() });
  const q = (n, f = () => true) => ({ get: async () => ({ docs: [...D.keys()].filter(k => k.startsWith(n + '/') && k.split('/').length === 2 && f(D.get(k))).map(snap) }), where: (a, o, v) => q(n, x => o === '<' ? x[a] < v : x[a] === v) });
  return { D, doc: ref, collection: n => q(n), runTransaction: async f => { const w = []; const r = await f({ get: r => r.get(), set: (r, d) => w.push(() => r.set(d)), update: (r, d) => w.push(() => r.update(d)) }); for (const x of w) await x(); return r; } };
}
function world() {
  const w = { saved: [], inbox: [], sent: [], t: new Date('2026-12-25T08:00:00Z'), pend: 1, grant: true, down: false, calls: [], rt: 0 };
  const J = (d, s = 200) => ({ ok: s < 400, status: s, headers: new Map(), json: async () => d });
  w.fetch = async (u, o = {}) => {
    w.calls.push([o.method || 'GET', u]);
    if (u.endsWith('/devicecode')) return J({ user_code: 'ABCD', device_code: 'dc', verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 5 });
    if (u.endsWith('/token')) { if (o.body.includes('device_code')) return w.pend-- > 0 ? J({ error: 'authorization_pending' }, 400) : J({ access_token: 'a', refresh_token: 'r0' }); return w.grant ? J({ access_token: 'a', refresh_token: 'r' + ++w.rt }) : J({ error: 'invalid_grant' }, 400); }
    if (w.down) return J({}, 403);
    if (u.includes('/me?')) return J({ mail: 'x@live.com' });
    const wk = u.match(/mailFolders\/(sentitems|drafts|junkemail|deleteditems)\?/); if (wk) return J({ id: wk[1] });
    if (u.includes('/me/mailFolders?')) return J({ value: [{ id: 'in', displayName: 'Inbox', childFolderCount: 2 }] });
    if (u.includes('/in/childFolders')) return J({ value: [{ id: 'P', displayName: 'פרטי', childFolderCount: 0 }, { id: 'O', displayName: 'משרד', childFolderCount: 1 }] });
    if (u.includes('/O/childFolders')) return J({ value: [{ id: 'X', displayName: 'לא רלוונטי', childFolderCount: 0 }] });
    if (u.includes('/junkemail/messages')) return J({ value: w.inbox.filter(m => m.parentFolderId === 'junkemail') });
    const att = u.match(/\/me\/messages\/([^/?]+)\/attachments(\/[^?]+)?/); if (att) { const m = w.inbox.find(x => x.id === decodeURIComponent(att[1])), A = m.files || []; return att[2] ? J({ contentBytes: Buffer.from(A[+att[2].slice(1)].text).toString('base64') }) : J({ value: A.map((a, i) => ({ '@odata.type': '#microsoft.graph.fileAttachment', id: String(i), name: a.name, contentType: 'application/pdf', size: 9, isInline: !!a.inline })) }); }
    const one = u.match(/\/me\/messages\/([^?]+)\?/); if (one) { const m = w.inbox.find(x => x.id === one[1]); return m ? J(m) : J({}, 404); }
    if (u.includes('page=2')) return J({ value: w.page2 });
    const since = decodeURIComponent(u).match(/ge (\S+?)&/)[1], S = u.includes('/sentitems/messages');
    const v = (S ? w.sent : w.inbox).filter(m => (S ? m.sentDateTime : m.receivedDateTime) >= since);
    if (!S && v.length > 3) { w.page2 = v.slice(3); return J({ value: v.slice(0, 3), '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/messages?page=2' }); }
    return J({ value: v });
  };
  w.db = fakeDb(); w.m = make({ db: w.db, fetch: w.fetch, now: () => w.t, readPdf: async b => b.toString(), save: async f => { w.saved.push(f.name); return { id: 'f' + w.saved.length }; } });
  w.tasks = () => [...w.db.D].filter(([k]) => k.startsWith('officeTasks/')).map(x => x[1]); w.get = p => w.db.D.get(p);
  w.connect = async () => { await w.m.start({ clientId: '11111111-2222-3333-4444-555555555555', from: '2026-12-25' }); assert.deepEqual(await w.m.poll(), { pending: true }); assert.equal((await w.m.poll()).account, 'x@live.com'); };
  return w;
}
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
