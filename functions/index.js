const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { randomBytes } = require('node:crypto');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { make, UserError } = require('./core');
const { makeBackup } = require('./backup');
const { makeGrab } = require('./grab');
initializeApp();
const db = getFirestore();
// same place and id style as files that are uploaded from the app
const save = async f => { const id = randomBytes(16).toString('hex'); await getStorage().bucket(process.env.FILES_BUCKET || 'mmmechanical-722f8.firebasestorage.app').file('files/' + id).save(f.buf, { resumable: false, contentType: f.type, metadata: { metadata: { by: f.by || 'mail' } } }); return { id }; };
const docGet = makeGrab({ save: f => save({ ...f, by: 'web' }), fetch: globalThis.fetch });
const mail = make({ db, save, fetch: globalThis.fetch });
const bucket = () => getStorage().bucket(process.env.FILES_BUCKET || 'mmmechanical-722f8.firebasestorage.app');
const backup = makeBackup({ db, files: {
  put: (p, buf, metadata) => bucket().file(p).save(buf, { resumable: false, contentType: 'application/gzip', metadata: { metadata } }),
  get: async p => (await bucket().file(p).download({ decompress: false }))[0],
  list: async prefix => (await bucket().getFiles({ prefix }))[0].map(f => ({ path: f.name, meta: f.metadata.metadata })),
  del: p => bucket().file(p).delete()
} });
const OPT = { region: 'europe-west1', timeoutSeconds: 300, memory: '512MiB', maxInstances: 1 };

exports.mailSync = onSchedule({ ...OPT, schedule: 'every 15 minutes', timeZone: 'Asia/Jerusalem', retryCount: 0 }, async () => { await mail.run(); });

// The monthly payment letters to customers. Does nothing until a manager turns it on in the finance screen.
exports.billMonthly = onSchedule({ ...OPT, schedule: '20 8 1-7 * *', timeZone: 'Asia/Jerusalem', retryCount: 0 }, async () => { await mail.billMonthly(); });

// Every night: a copy of all the data, kept for 60 days (and the first of each month for two years).
exports.backupDaily = onSchedule({ ...OPT, timeoutSeconds: 540, memory: '1GiB', schedule: '30 2 * * *', timeZone: 'Asia/Jerusalem', retryCount: 2 }, async () => { const r = await backup.bakRun(); console.log('backup', r.day, r.jobs, r.size); });

// The page where a customer confirms that a quote arrived. Open to anyone who has the long random link; it shows only the quote number.
exports.quoteAck = onRequest({ region: 'europe-west1', timeoutSeconds: 30, memory: '256MiB', maxInstances: 3, invoker: 'public' }, async (req, res) => {
  res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" });
  if (!['GET', 'POST'].includes(req.method)) { res.status(405).send(''); return; }
  try { const r = await mail.quoteAck({ method: req.method, token: req.query.t }); res.status(r.status).send(r.html); } catch (e) { console.error('ack', e.message); res.status(500).send('שגיאה זמנית. נסו שוב.'); }
});

exports.mail = onCall({ ...OPT, maxInstances: 2 }, async req => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'צריך להתחבר לאפליקציה.');
  const u = (await db.doc('users/' + req.auth.uid).get()).data() || {}, act = String(req.data?.action || '');
  if (u.active === false || !(u.role === 'manager' || (u.role === 'office' && ['run', 'files', 'billPreview', 'impScan', 'quoteSend', 'mailSearch'].includes(act)))) throw new HttpsError('permission-denied', 'הפעולה פתוחה רק למנהל.');
  const f = { start: mail.start, poll: mail.poll, run: mail.run, disconnect: mail.disconnect, files: mail.files, billPreview: mail.billPreview, billSet: mail.billSet, billTest: mail.billTest, billSend: mail.billSend, impScan: mail.impScan, quoteSend: mail.quoteSend, mailSearch: mail.mailSearch, bakRun: backup.bakRun, bakList: backup.bakList, bakPeek: backup.bakPeek, bakRestore: backup.bakRestore, docGet }[act];
  if (!f) throw new HttpsError('invalid-argument', 'פעולה לא מוכרת.');
  try { return await f({ clientId: String(req.data.clientId || '').trim(), from: String(req.data.from || ''), taskId: String(req.data.taskId || ''), ym: String(req.data.ym || ''), party: String(req.data.party || ''), day: String(req.data.day || ''), no: String(req.data.no || ''), q: String(req.data.q || ''), url: String(req.data.url || ''), bank: typeof req.data.bank === 'string' ? req.data.bank : undefined, on: req.data.on === true, ...(act === 'quoteSend' ? { to: req.data.to, subject: req.data.subject, text: req.data.text, pdf: req.data.pdf, pdfName: req.data.pdfName, detail: req.data.detail } : {}), by: u.name || '' }); }
  catch (e) { if (e instanceof UserError) throw new HttpsError('failed-precondition', e.message); console.error(act, e.message); throw new HttpsError('internal', 'הפעולה נכשלה. נסו שוב.'); }
});
