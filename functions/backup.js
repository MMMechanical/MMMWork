// A nightly copy of all the data, and bringing one job back from it.
// The files are private: only the server reads them. Mail sign-in keys (meta) are never copied.
const zlib = require('node:zlib');
const { UserError } = require('./core');
const SKIP = new Set(['meta']), DAY = /^20\d\d-\d\d-\d\d$/, KEEP_DAYS = 60, KEEP_MONTHS = 24;
const plain = v => v && typeof v.toDate === 'function' ? { __ts: v.toDate().toISOString() } : Array.isArray(v) ? v.map(plain) : v && typeof v === 'object' && !(v instanceof Date) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v;
const dayOf = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);

// files: { put(path, buf, meta), get(path), list(prefix) -> [{ path, meta }], del(path) }
function makeBackup({ db, files, now = () => new Date() }) {
  const P = d => 'backups/' + d + '.json.gz';
  async function run() {
    const t = now(), day = dayOf(t), cols = {};
    for (const c of await db.listCollections()) { if (SKIP.has(c.id)) continue; const s = await c.get(); cols[c.id] = Object.fromEntries(s.docs.map(x => [x.id, plain(x.data())])); }
    const jobs = Object.keys(cols.jobs || {}).length; if (!jobs) throw new Error('no jobs were read, nothing was saved');
    const buf = zlib.gzipSync(JSON.stringify({ at: t.toISOString(), cols }));
    await files.put(P(day), buf, { at: t.toISOString(), jobs: String(jobs) });
    const back = JSON.parse(zlib.gunzipSync(await files.get(P(day))).toString()); if (Object.keys(back.cols.jobs).length !== jobs) throw new Error('the copy does not match');
    const old = dayOf(new Date(t - KEEP_DAYS * 864e5)), older = dayOf(new Date(t - KEEP_MONTHS * 30.5 * 864e5));
    for (const f of await list()) if (f.day < old && (!f.day.endsWith('-01') || f.day < older)) await files.del(P(f.day));
    await db.doc('settings/backup').set({ id: 'backup', at: t.toISOString(), jobs, size: buf.length });
    return { day, at: t.toISOString(), jobs, size: buf.length };
  }
  async function list() { return (await files.list('backups/')).map(f => ({ day: f.path.slice(8, 18), at: (f.meta || {}).at || '', jobs: Number((f.meta || {}).jobs) || 0, path: f.path })).filter(f => DAY.test(f.day) && f.path === P(f.day)).sort((a, b) => a.day < b.day ? 1 : -1); }
  async function find({ day, no }) {
    if (!DAY.test(day) || !/^\d{1,8}$/.test(no)) throw new UserError('בחר תאריך ורשום מספר עבודה.');
    let b; try { b = await files.get(P(day)); } catch (e) { throw new UserError('אין גיבוי מהתאריך הזה.'); }
    const jobs = JSON.parse(zlib.gunzipSync(b).toString()).cols.jobs || {}, id = Object.keys(jobs).find(k => String(jobs[k].no) === no);
    if (!id) throw new UserError('עבודה ' + no + ' לא נמצאת בגיבוי הזה.'); return { id, job: jobs[id] };
  }
  async function peek(a) { const { id, job } = await find(a), cur = await db.doc('jobs/' + id).get(); return { id, old: job, now: cur.exists ? plain(cur.data()) : null }; }
  async function restore(a) {
    const { id, job } = await find(a), ref = db.doc('jobs/' + id), cur = await ref.get(), t = now().toISOString();
    if (cur.exists) await files.put('backups/before-restore/' + t.replace(/[:.]/g, '-') + '_' + id + '.json.gz', zlib.gzipSync(JSON.stringify(plain(cur.data()))), { at: t });
    await ref.set({ ...job, updatedAt: t, history: [{ t, text: 'העבודה שוחזרה מהגיבוי של ' + a.day.split('-').reverse().join('.'), by: a.by || '' }, ...(job.history || [])] }); return { id, no: job.no };
  }
  return { bakRun: run, bakList: async () => (await list()).map(({ day, at, jobs }) => ({ day, at, jobs })), bakPeek: peek, bakRestore: restore };
}
module.exports = { makeBackup };
