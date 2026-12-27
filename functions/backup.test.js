const test = require('node:test'), assert = require('node:assert'), { makeBackup } = require('./backup'), { world } = require('./world');
const mem = () => { const F = new Map(); return { F, put: async (p, b, m) => { F.set(p, { b, m }); }, get: async p => { if (!F.has(p)) throw new Error('404'); return F.get(p).b; }, list: async x => [...F].filter(([k]) => k.startsWith(x)).map(([path, v]) => ({ path, meta: v.m })), del: async p => { F.delete(p); } }; };
function setup() { const w = world(), files = mem(); let t = new Date('2026-12-27T00:30:00Z'); w.db.listCollections = async () => [...new Set([...w.db.D.keys()].map(k => k.split('/')[0]))].map(id => ({ id, get: () => w.db.collection(id).get() })); return { db: w.db, files, at: x => { t = new Date(x); }, B: makeBackup({ db: w.db, files, now: () => t }) }; }
test('copy, change, bring back; the replaced version is kept; keys are not copied', async () => {
  const s = setup(); await s.db.doc('jobs/a').set({ id: 'a', no: '1412', price: '11300', history: [{ t: '1', text: 'x', by: 'y' }] }); await s.db.doc('jobs/b').set({ id: 'b', no: '1413' }); await s.db.doc('meta/mailAuth').set({ refresh: 'SECRET' });
  const r = await s.B.bakRun(); assert.equal(r.jobs, 2); assert.equal(r.day, '2026-12-27'); const raw = require('node:zlib').gunzipSync(s.files.F.get('backups/2026-12-27.json.gz').b).toString(); assert.ok(!raw.includes('SECRET')); assert.ok(raw.includes('11300'));
  await s.db.doc('jobs/a').set({ id: 'a', no: '1412', price: '' }); const p = await s.B.bakPeek({ day: '2026-12-27', no: '1412' }); assert.equal(p.old.price, '11300'); assert.equal(p.now.price, ''); assert.equal(s.db.D.get('jobs/a').price, '');
  await s.B.bakRestore({ day: '2026-12-27', no: '1412', by: 'מנהל' }); const j = s.db.D.get('jobs/a'); assert.equal(j.price, '11300'); assert.equal(j.history.length, 2); assert.match(j.history[0].text, /27\.12\.2026/); assert.ok([...s.files.F.keys()].some(k => k.startsWith('backups/before-restore/'))); assert.equal(s.db.D.get('jobs/b').no, '1413');
  await s.db.doc('jobs/b').delete(); await s.B.bakRestore({ day: '2026-12-27', no: '1413' }); assert.equal(s.db.D.get('jobs/b').no, '1413');
  assert.deepEqual((await s.B.bakList()).map(x => [x.day, x.jobs]), [['2026-12-27', 2]]);
});
test('bad input, an empty database, and old copies', async () => {
  const s = setup(); await assert.rejects(s.B.bakRun(), /no jobs/); assert.equal(s.files.F.size, 0); await s.db.doc('jobs/a').set({ id: 'a', no: '7' });
  for (const d of ['2026-09-01T00:30:00Z', '2026-09-02T00:30:00Z', '2026-12-26T00:30:00Z', '2026-12-27T00:30:00Z']) { s.at(d); await s.B.bakRun(); }
  assert.deepEqual((await s.B.bakList()).map(x => x.day), ['2026-12-27', '2026-12-26', '2026-09-01']);
  for (const a of [{ day: '../x', no: '7' }, { day: '2026-12-25', no: '7' }, { day: '2026-12-27', no: '8' }, { day: '2026-12-27', no: 'x' }]) await assert.rejects(s.B.bakPeek(a), e => e.constructor.name === 'UserError');
});
