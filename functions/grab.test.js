const test = require('node:test'), assert = require('node:assert');
const { makeGrab, inside } = require('./grab');
const R = (b, o = {}) => new Response(b, o), pdf = Buffer.from('%PDF-1.4 hello');
const mk = (routes, ip = '93.184.216.34') => { const S = [], seen = []; const g = makeGrab({ save: async f => { S.push(f); return { id: 'f' + S.length }; }, lookup: async h => [{ address: typeof ip === 'function' ? ip(h) : ip }], fetch: async u => { seen.push(String(u)); return routes[String(u)](); } }); return { g, S, seen }; };
test('a PDF is saved with a clean name, also after a redirect', async () => {
  const w = mk({ 'https://a.com/x': () => R(null, { status: 302, headers: { location: '/files/Flygt%203102.pdf' } }), 'https://a.com/files/Flygt%203102.pdf': () => R(pdf) });
  assert.deepEqual(await w.g({ url: 'https://a.com/x' }), { id: 'f1', name: 'Flygt 3102.pdf', type: 'application/pdf', size: pdf.length });
  const v = mk({ 'https://a.com/d?id=1': () => R(pdf, { headers: { 'content-disposition': 'attachment; filename="NM 105/B.pdf"' } }) }); assert.equal((await v.g({ url: 'https://a.com/d?id=1' })).name, 'NM 105-B.pdf');
});
test('what is not a PDF, too big or refused is not saved', async () => {
  const w = mk({ 'https://a.com/h': () => R('<html>'), 'https://a.com/b': () => R(pdf, { headers: { 'content-length': String(21e6) } }), 'https://a.com/c': () => R(Buffer.alloc(21 * 1024 * 1024)), 'https://a.com/n': () => R('no', { status: 403 }) });
  await assert.rejects(w.g({ url: 'https://a.com/h' }), /אין קובץ PDF/); await assert.rejects(w.g({ url: 'https://a.com/b' }), /גדול/); await assert.rejects(w.g({ url: 'https://a.com/c' }), /גדול/); await assert.rejects(w.g({ url: 'https://a.com/n' }), /לא נותן/); assert.equal(w.S.length, 0);
});
test('inside addresses are never reached, directly or by a redirect', async () => {
  for (const a of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '0.0.0.0']) assert.ok(inside(a), a);
  for (const a of ['8.8.8.8', '2a00:1450::1']) assert.ok(!inside(a), a);
  const w = mk({ 'https://a.com/x': () => R(null, { status: 302, headers: { location: 'https://in.local/x' } }) }, h => h === 'in.local' ? '10.0.0.5' : '93.184.216.34');
  await assert.rejects(w.g({ url: 'https://a.com/x' })); assert.deepEqual(w.seen, ['https://a.com/x']);
  for (const u of ['http://a.com/x', 'https://u:p@a.com/', 'https://a.com:8080/', 'file:///etc/passwd', 'https://127.0.0.1/', 'https://[::1]/', '', 'x']) await assert.rejects(w.g({ url: u })); assert.equal(w.seen.length, 1);
});
