const test = require('node:test'), assert = require('node:assert');
const I = require('./imports'), { world } = require('./world');
const AG = 'סה"כ לא חייב במע"מ\nסה"כ חייב במע"מ\nמע"מ בשיעור 18%\nסה"כ לתשלום\n5,000.00\n800.00\n144.00\n5,944.00\n1,200.00\n400.00\n50.00\n6666.66';
test('courier, agent and supplier mails are understood', () => {
  const f = (subject, body = '', x = {}) => { const c = I.classify({ subject, body, addr: 'TrackingUpdates@fedex.com', ...x }); return [c.kind, c.eta, c.amount]; };
  assert.deepEqual(f('Your shipment has been released by customs 860000000001', '<p>Estimated delivery date</p><p>Mon, 12/28/2026</p>'), ['released', '2026-12-28', 0]);
  assert.deepEqual(f('Your shipment may be impacted by customs 860000000001', 'Estimated delivery date Will be updated soon'), ['customs', '', 0]);
  assert.deepEqual(f('We have your shipment 860000000001.', 'Estimated delivery date\n\nMon, 12/28/2026'), ['shipped', '2026-12-28', 0]);
  assert.deepEqual(f('תשלום מיסים, עמלות ועלויות שחרור ממכס עבור משלוח', '<p>הסכום הכולל לתשלום</p><p>ILS 225.00</p>', { addr: 'noreply@fedex.com' }), ['pay', '', 225]);
  assert.deepEqual(f('Your package was delivered'), ['delivered', '', 0]);
  assert.deepEqual(f('Our ref/ 1000001 בקשת תשלום c/ X s/ Y', AG, { addr: 'a@agent.net' }), ['pay', '', 5944]);
  assert.deepEqual(f('RE: Our ref/ 1000001 בקשת תשלום', 'חוזר לפדקס\nראית את התיקון?', { addr: 'a@agent.net' }), ['q', '', 0]);
  assert.deepEqual(f('Re: בקשת תשלום', 'מצ"ב תשלום<hr>____________________\nמאת: x', { out: true, files: ['תשלום.pdf'] }), ['paid', '', 0]); assert.deepEqual(f('Re: בקשת תשלום', 'זה כולל הובלה?\n____________________\nמצ"ב תשלום', { out: true })[0], 'out');
  assert.deepEqual(f('Chain', 'I have received the invoice. The payment has been transferred.', { out: true })[0], 'paid'); assert.equal(I.classify({ subject: 'x', body: '', addr: 'a@notfedex.com.evil.co' }).kind, 'msg'); assert.equal(I.agentTotal('3,708.00 108.00 600.00 3,000.00 2,900.00 91.00'), 3708);
});
const x0 = { id: 'imp1', supplier: 'Acmeco Manufacturing', track: '860000000001', stage: 'shipped', dates: { ordered: '2026-12-10' }, createdAt: '2026-12-10' }, H = (id, o) => ({ id, internetMessageId: '<' + id + '>', conversationId: 'c' + id, from: { emailAddress: { name: 'F', address: 'TrackingUpdates@fedex.com' } }, receivedDateTime: '2026-12-24T10:00:00Z', parentFolderId: 'in', isDraft: false, webLink: 'https://outlook.live.com/x', body: { content: '' }, subject: '', ...o });
test('mails are collected once; the agent file number is learned; private and old ones stay out', async () => {
  const w = world(); await w.connect(); await w.db.doc('imports/imp1').set(x0); await w.db.doc('imports/old').set({ ...x0, id: 'old', supplier: 'Other', stage: 'received' });
  w.inbox = [H('a', { subject: 'released by customs 860000000001' }), H('b', { subject: 'Our ref/ 1000002 בקשת תשלום s/ ACMECO', conversationId: 'P', from: { emailAddress: { name: 'סוכן', address: 'r@agent.net' } }, hasAttachments: true, files: [{ name: 'p.pdf', text: '3,708.00 108.00 600.00 3,000.00' }] }), H('p', { subject: '860000000001', parentFolderId: 'P' }), H('o', { subject: '860000000001', receivedDateTime: '2026-10-01T00:00:00Z' }), H('z', { subject: 'שינוי בתיק 1000002', from: { emailAddress: { name: 'סוכן', address: 'r@agent.net' } } })];
  w.sent = [H('s', { subject: 'Re: Our ref/ 1000002 בקשת תשלום', conversationId: 'P', parentFolderId: 'sentitems', sentDateTime: '2026-12-24T12:00:00Z', body: { content: 'מצ"ב תשלום' }, hasAttachments: true, files: [{ name: 'תשלום.pdf', text: 'x' }], toRecipients: [{ emailAddress: { name: 'סוכן', address: 'r@agent.net' } }] })];
  await w.m.run(); const E = () => [...w.db.D].filter(([k]) => k.startsWith('importMail/')).map(e => e[1]); assert.deepEqual(E().map(e => e.kind + ':' + e.amount).sort(), ['msg:0', 'paid:0', 'pay:3708', 'released:0']); assert.ok(E().every(e => e.imp === 'imp1')); assert.equal(w.get('mailState/status').err, '');
  const n = w.queries.length; await w.m.run(); assert.equal(w.queries.length, n, 'not searched again within the hour'); assert.equal((await w.m.impScan({ taskId: 'imp1' })).added, 0); assert.ok(w.queries.length > n);
});
test('two shipments of one supplier are told apart by number only', () => { const a = { ...x0 }, b = { ...x0, id: 'b', track: '870000000002' }; assert.deepEqual(I.keys(a, [a, b], []), ['"860000000001"']); assert.deepEqual(I.keys(a, [a], [{ name: x0.supplier, email: 's@acme.co' }]), ['"860000000001"', 'participants:s@acme.co', 'subject:Acmeco']); });
