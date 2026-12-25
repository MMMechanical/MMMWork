const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { randomBytes } = require('node:crypto');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { make, UserError } = require('./core');
initializeApp();
const db = getFirestore();
// same place and id style as files that are uploaded from the app
const save = async f => { const id = randomBytes(16).toString('hex'); await getStorage().bucket(process.env.FILES_BUCKET || 'mmmechanical-722f8.firebasestorage.app').file('files/' + id).save(f.buf, { resumable: false, contentType: f.type, metadata: { metadata: { by: 'mail' } } }); return { id }; };
const mail = make({ db, save, fetch: globalThis.fetch });
const OPT = { region: 'europe-west1', timeoutSeconds: 300, memory: '512MiB', maxInstances: 1 };

exports.mailSync = onSchedule({ ...OPT, schedule: 'every 15 minutes', timeZone: 'Asia/Jerusalem', retryCount: 0 }, async () => { await mail.run(); });

exports.mail = onCall({ ...OPT, maxInstances: 2 }, async req => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'צריך להתחבר לאפליקציה.');
  const u = (await db.doc('users/' + req.auth.uid).get()).data() || {}, act = String(req.data?.action || '');
  if (u.active === false || !(u.role === 'manager' || (u.role === 'office' && ['run', 'files'].includes(act)))) throw new HttpsError('permission-denied', 'רק מנהל יכול לחבר את המייל.');
  const f = { start: mail.start, poll: mail.poll, run: mail.run, disconnect: mail.disconnect, files: mail.files }[act];
  if (!f) throw new HttpsError('invalid-argument', 'פעולה לא מוכרת.');
  try { return await f({ clientId: String(req.data.clientId || '').trim(), from: String(req.data.from || ''), taskId: String(req.data.taskId || '') }); }
  catch (e) { if (e instanceof UserError) throw new HttpsError('failed-precondition', e.message); console.error(act, e.message); throw new HttpsError('internal', 'הפעולה נכשלה. נסו שוב.'); }
});
