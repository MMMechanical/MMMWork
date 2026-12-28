const { test } = require('node:test'); const assert = require('node:assert');
const { world } = require('./world'); const { tidy } = require('./aimail');
let n = 0; const M = o => ({ id: 'a' + ++n, internetMessageId: '<a' + n + '@x>', conversationId: 'ac' + n, subject: 'נושא', from: { emailAddress: { name: 'ל', address: 'c@cust.co.il' } }, receivedDateTime: '2026-12-25T07:00:00Z', webLink: 'https://outlook.live.com/x', parentFolderId: 'in', isDraft: false, body: { content: '<p>שלום</p>' }, ...o });
const on = async (w, x = {}) => { await w.connect(); await w.db.doc('settings/ai').set({ key: 'sk-test', ...x }); };
const seven = { category: 'order', summary: 'שבע הזמנות', due: '2020-01-01', orders: Array.from({ length: 7 }, (_, i) => ({ number: String(9453 + i), quotes: ['14' + (10 + i), 'abc'], net: 100.005 * (i + 1), what: 'שיפוץ', page: i + 1 })) };
test('no key or turned off: nothing is sent', async () => {
  const w = world(); await w.connect(); w.inbox = [M()]; await w.m.run(); assert.equal(w.ai.length, 0);
  const v = world(); await on(v, { mail: false }); v.inbox = [M()]; await v.m.run(); assert.equal(v.ai.length, 0);
});
test('a scan with seven orders is looked at by the stronger model, once', async () => {
  const w = world(); await on(w); w.aiAns = () => seven; w.inbox = [M({ subject: 'הזמנות', hasAttachments: true, files: [{ name: 's.pdf', text: 'x' }] })]; await w.m.run(); await w.m.run();
  assert.equal(w.ai.length, 1); assert.equal(w.ai[0].model, 'claude-sonnet-5-6'); assert.equal(w.ai[0].key, 'sk-test'); assert.ok(w.ai[0].messages[0].content.some(c => c.type === 'document'));
  const t = w.tasks()[0]; assert.equal(t.status, 'sug'); assert.equal(t.ai.orders.length, 7); assert.deepEqual(t.ai.orders[0], { po: '9453', q: ['1410'], net: 100.01, what: 'שיפוץ', page: 1 }); assert.equal(t.ai.due, '');
  const u = w.get('mailState/ai'); assert.equal(u.n, 1); assert.ok(Math.abs(u.usd - 0.003) < 1e-9); assert.equal(u.err, '');
});
test('a text mail goes to the small model, private and junk mails are not sent', async () => {
  const w = world(); await on(w); const a = M({ subject: 'רגיל' }), b = M({ subject: 'סוד' }); w.inbox = [a, M({ parentFolderId: 'P', subject: 'פרטי מאוד' }), M({ parentFolderId: 'junkemail' })]; await w.m.run();
  assert.equal(w.ai.length, 1); assert.equal(w.ai[0].model, 'claude-haiku-5-5'); assert.ok(!JSON.stringify(w.ai).includes('פרטי מאוד'));
  await w.db.doc('settings/ai').set({ key: 'k', mail: false }); w.inbox.push(b); await w.m.run(); b.parentFolderId = 'P'; await w.db.doc('settings/ai').set({ key: 'k' }); await w.m.run(); assert.ok(!JSON.stringify(w.ai).includes('סוד'));
});
test('trouble at Claude never stops the mail, and is tried again', async () => {
  const w = world(); await on(w); w.aiAns = () => ({ status: 401 }); w.inbox = [M(), M()]; await w.m.run(); assert.equal(w.tasks().length, 2); assert.match(w.get('mailState/ai').err, /מפתח/); assert.equal(w.get('mailState/status').err, '');
  w.aiAns = () => ({ category: 'meet', summary: 'פגישה', due: '2026-12-30', orders: [] }); await w.m.run(); assert.ok(w.tasks().every(t => t.ai.cat === 'meet' && t.ai.due === '2026-12-30')); assert.equal(w.get('mailState/ai').err, '');
  const v = world(); await on(v); v.aiAns = () => ({ status: 404 }); v.inbox = [M()]; for (let i = 0; i < 5; i++) await v.m.run(); assert.equal(v.ai.length, 3);
  const x = world(); await on(x); x.aiAns = b => b.output_config ? { status: 400, text: 'output_config' } : 'בבקשה: ```json {"category":"pay","summary":"s","due":"","orders":[]}```'; x.inbox = [M()]; await x.m.run(); assert.equal(x.tasks()[0].ai.cat, 'pay');
});
test('a strange answer is not kept', () => { assert.equal(tidy({ category: 'delete' }, '2026-12-28'), null); assert.equal(tidy(null, '2026-12-28'), null); assert.deepEqual(tidy({ category: 'cust', summary: 'א\u202e\nב', due: 'x', orders: [{ number: '1' }] }, '2026-12-28'), { cat: 'cust', sum: 'א ב', due: '', orders: [] }); });
