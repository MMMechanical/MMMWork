const test = require('node:test'), assert = require('node:assert');
const { make, dayStart, hash } = require('./core');
function fakeDb() {
  const D = new Map(), c = x => JSON.parse(JSON.stringify(x));
  const ref = p => ({ path: p, get: async () => snap(p), set: async d => { D.set(p, c(d)); }, update: async d => { if (!D.has(p)) throw new Error('missing'); D.set(p, { ...D.get(p), ...c(d) }); }, delete: async () => { D.delete(p); } });
  const snap = p => ({ exists: D.has(p), data: () => D.has(p) ? c(D.get(p)) : undefined, ref: ref(p), id: p.split('/').pop() });
  const q = (n, f = () => true) => ({ get: async () => ({ docs: [...D.keys()].filter(k => k.startsWith(n + '/') && k.split('/').length === 2 && f(D.get(k))).map(snap) }), where: (a, _, v) => q(n, x => x[a] === v) });
  return { D, doc: ref, collection: n => q(n), runTransaction: async f => { const w = []; const r = await f({ get: r => r.get(), set: (r, d) => w.push(() => r.set(d)), update: (r, d) => w.push(() => r.update(d)) }); for (const x of w) await x(); return r; } };
}
function world() {
  const w = { inbox: [], sent: [], t: new Date('2026-12-25T08:00:00Z'), pend: 1, grant: true, down: false, calls: [], rt: 0 };
  const J = (d, s = 200) => ({ ok: s < 400, status: s, headers: new Map(), json: async () => d });
  w.fetch = async (u, o = {}) => {
    w.calls.push([o.method || 'GET', u]);
    if (u.endsWith('/devicecode')) return J({ user_code: 'ABCD', device_code: 'dc', verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 5 });
    if (u.endsWith('/token')) { if (o.body.includes('device_code')) return w.pend-- > 0 ? J({ error: 'authorization_pending' }, 400) : J({ access_token: 'a', refresh_token: 'r0' }); return w.grant ? J({ access_token: 'a', refresh_token: 'r' + ++w.rt }) : J({ error: 'invalid_grant' }, 400); }
    if (w.down) return J({}, 403);
    if (u.includes('/me?')) return J({ mail: 'x@live.com' });
    const wk = u.match(/mailFolders\/(sentitems|drafts|junkemail|deleteditems)\?/); if (wk) return J({ id: wk[1] });
    if (u.includes('/me/mailFolders?')) return J({ value: [{ id: 'P', displayName: 'פרטי' }, { id: 'in', displayName: 'Inbox' }] });
    if (u.includes('page=2')) return J({ value: w.page2 });
    const since = decodeURIComponent(u).match(/ge (\S+?)&/)[1], S = u.includes('/sentitems/messages');
    const v = (S ? w.sent : w.inbox).filter(m => (S ? m.sentDateTime : m.receivedDateTime) >= since);
    if (!S && v.length > 3) { w.page2 = v.slice(3); return J({ value: v.slice(0, 3), '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/messages?page=2' }); }
    return J({ value: v });
  };
  w.db = fakeDb(); w.m = make({ db: w.db, fetch: w.fetch, now: () => w.t });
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
