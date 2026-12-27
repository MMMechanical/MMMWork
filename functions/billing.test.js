const test = require('node:test'), assert = require('node:assert');
const B = require('./billing');
const { world } = require('./world');
test('terms and due dates', () => {
  assert.deepEqual(['שוטף + 30', 'שוטף+60', 'שוטף', 'מזומן', '90', 'ש+45', '', 'לפי סיכום'].map(B.terms), [30, 60, 0, -1, 90, 45, '', '']);
  assert.deepEqual([B.due('2027-01-10', 30), B.due('2026-12-16', 100), B.due('2026-12-31', 60), B.due('2027-01-10', 0), B.due('2027-01-10', -1), B.due('x', 30), B.due('2027-01-10', '')], ['2027-02-28', '2027-04-10', '2027-02-28', '2027-01-31', '2027-01-10', '', '']);
});
const seed = async w => {
  const S = (p, d) => w.db.doc(p).set(d);
  await S('settings/app', { company: 'חברה', vat: '18' });
  await S('customers/a', { id: 'a', name: 'לקוח א', terms: 'שוטף + 30', email: 'pay@x.co, boss@x.co' }); await S('customers/b', { id: 'b', name: 'לקוח ב', terms: 'שוטף + 30', email: '' });
  await S('customers/c', { id: 'c', name: 'לקוח ג', terms: 'שוטף + 30', email: 'c@x.co', noBill: true }); await S('customers/d', { id: 'd', name: 'לקוח ד', email: 'd@x.co' });
  const J = (i, c, x) => S('jobs/' + i, { id: i, customerId: c, stage: 'closed', invoiceDate: '2027-01-10', invoiceAmount: '1000', quote: {}, ...x });
  await J('1', 'a', { invoiceNo: '1' }); await J('2', 'a', { invoiceNo: '1', invoiceAmount: '500' }); await J('3', 'a', { invoiceNo: '2', invoiceDate: '2026-12-10' }); await J('4', 'b', { invoiceNo: '3' }); await J('5', 'c', { invoiceNo: '4' });
  await S('custDocs/o', { kind: 'open', customer: 'לקוח ד', docNo: '', date: '2026-12-31', due: '2027-02-28', total: '700' }); await S('custDocs/l', { kind: 'open', customer: 'לקוח ד', docNo: '9', date: '2026-12-31', due: '2026-12-31', total: '99' });
  await S('payments/p', { side: 'cust', alloc: [{ id: 'c:לקוח א|1', amt: 770 }] });
};
test('plan: only this month, after payments, late debts stay out', async () => {
  const w = world(); await seed(w); await w.connect(true); const p = await w.m.billPreview({ ym: '2027-02' });
  assert.deepEqual(p.list.map(g => [g.party, g.sum, g.to.join(), g.why]), [['לקוח ב', 1180, '', 'אין כתובת מייל'], ['לקוח ג', 1180, 'c@x.co', 'הלקוח מסומן "לא לשלוח"'], ['לקוח א', 1000, 'pay@x.co,boss@x.co', ''], ['לקוח ד', 700, 'd@x.co', '']]);
});
test('nothing is sent until it is on, then once a month on a working day', async () => {
  const w = world(); await seed(w); await w.connect(true); w.t = new Date('2027-02-01T06:20:00Z');
  await w.m.billMonthly(); assert.equal(w.mail.length, 0);
  assert.equal((await w.m.billTest({ ym: '2027-02', party: 'לקוח א' })).to, 'x@live.com'); assert.deepEqual(w.mail.map(m => m.to), [['x@live.com']]); assert.match(w.mail[0].subject, /^ניסיון/); assert.match(w.mail[0].html, /src="cid:mmmlogo"/); assert.equal(w.mail[0].files[0].contentId, 'mmmlogo'); assert.ok(w.mail[0].files[0].isInline && w.mail[0].files[0].contentBytes.startsWith('iVBOR'));
  await w.m.billTest({ ym: '2027-02', bank: 'בנק <b>' }); await w.m.billTest({ ym: '2027-02' }); assert.match(w.mail[2].html, /בנק &lt;b&gt;/, 'bank details are kept'); assert.equal((await w.m.billPreview({ ym: '2027-02' })).logo, true); assert.ok(!w.get('meta/billing').on, 'a sample does not turn sending on'); w.mail.length = 0;
  await w.m.billSet({ on: true, bank: 'בנק <1>' }); w.t = new Date('2027-02-01T06:20:00Z'); await w.m.billMonthly(); await w.m.billMonthly(); w.t = new Date('2027-02-02T06:20:00Z'); await w.m.billMonthly();
  assert.deepEqual(w.mail.map(m => m.to), [['pay@x.co', 'boss@x.co'], ['d@x.co']]); assert.match(w.mail[0].html, /₪1,000/); assert.match(w.mail[0].html, /בנק &lt;1&gt;/); assert.ok(!w.mail[1].html.includes('99')); assert.match(w.mail[1].html, /יתרה קודמת/);
  w.t = new Date('2027-05-01T06:20:00Z'); assert.deepEqual(await w.m.billMonthly(), { skipped: true }); // Saturday
});
test('failures: refused is tried again, unknown is not', async () => {
  const w = world(); await seed(w); await w.connect(true); w.t = new Date('2027-02-01T06:20:00Z'); await w.m.billSet({ on: true });
  w.sendStatus = [400, 'drop']; await w.m.billMonthly(); assert.match(w.get('mailState/bill').err, /2 מיילים/);
  w.t = new Date('2027-02-02T06:20:00Z'); await w.m.billMonthly(); assert.deepEqual(w.mail.map(m => m.to), [['pay@x.co', 'boss@x.co']]);
  assert.deepEqual([...w.db.D].filter(([k]) => k.startsWith('custMail/')).map(x => x[1].status).sort(), ['check', 'sent']); assert.equal(w.get('mailState/bill').err, '');
});
test('an old read-only connection keeps reading and cannot send', async () => {
  const w = world(); await seed(w); await w.connect(false); await w.m.run(); assert.equal(w.get('mailState/status').err, ''); assert.ok(w.scopes.at(-1) && !/Mail\.Send/.test(w.scopes.at(-1)));
  await assert.rejects(w.m.billSet({ on: true }), /חבר/); await assert.rejects(w.m.billSend({ ym: '2026-12' })); assert.equal(w.mail.length, 0);
});

test('building call discount is taken off the invoice total', () => {
  const t = (disc, discType) => require('./billing').openDocs({ jobs: [], customers: [], custDocs: [], payments: [], settings: { ledgerFrom: '2027-01-01' }, bcalls: [{ building: 'בניין', invoiceNo: '5', invoiceDate: '2027-01-05', disc, discType, items: [{ desc: 'עבודה', qty: 1, price: 1880 }] }] }).map(x => x.total);
  require('node:assert').deepStrictEqual([t('', ''), t('10', '%'), t('308.4', '₪')], [[2218.4], [1996.56], [1910]]);
});
