const test = require('node:test'), assert = require('node:assert');
const { world } = require('./world');
const M = (id, o) => ({ id, internetMessageId: '<' + id + '>', conversationId: 'c' + id, subject: 'משאבה', from: { emailAddress: { name: 'לקוח', address: 'C@cust.co.il' } }, toRecipients: [{ emailAddress: { address: 'us@live.com' } }], receivedDateTime: '2026-01-0' + id + 'T08:00:00Z', isDraft: false, parentFolderId: 'in', webLink: 'https://outlook.live.com/' + id, bodyPreview: 'טקסט', hasAttachments: false, ...o });
test('mail search: received and sent, without drafts and the private folder, newest first', async () => {
  const w = world(); await assert.rejects(w.m.mailSearch({ q: 'משאבה' }), /לא מחובר/); await w.connect();
  w.inbox = [M('1'), M('2', { parentFolderId: 'P' }), M('3', { isDraft: true }), M('4', { parentFolderId: 'deleteditems', hasAttachments: true }), M('5', { subject: 'אחר' })]; w.sent = [M('6', { parentFolderId: 'sentitems' })];
  const r = await w.m.mailSearch({ q: ' "משאבה" ' }); assert.deepEqual(r.list.map(x => [x.mid, x.place, x.out, x.att]), [['6', 'נשלח', true, false], ['4', 'נמחק', false, true], ['1', 'Inbox', false, false]]); assert.equal(r.more, false);
  assert.equal(r.list[2].from, 'לקוח (c@cust.co.il)'); assert.equal(w.queries.pop(), 'משאבה'); for (const q of ['', 'א', '"":', undefined]) await assert.rejects(w.m.mailSearch({ q }), /שני תווים/);
  assert.ok(![...w.db.D.keys()].some(k => /mailList|officeTasks/.test(k)), 'nothing is stored');
});
test('numbers in a mail: a job number of ours, and a short order number in the subject', () => {
  const { find } = require('./scan');
  assert.deepEqual(find({ subject: 'הזמנה 9999 - לקוח', body: 'לפי הצעת מחיר 1499, סך 1,130.00' }), { quotes: ['1499'], invoices: [], po: '9999' });
  assert.equal(find({ subject: 'שלום', body: 'הזמנה 9999' }).po, ''); assert.deepEqual(find({ subject: 'RE: הצעת מחיר 12999 | מ.מ.מ', body: '' }).quotes, ['12999']);
});
