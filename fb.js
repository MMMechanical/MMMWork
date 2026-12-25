// Firebase layer for MMMWork.
// Exposes the same small API the app was written against (window.claude.use('db' | 'assets')),
// plus login, roles and user management.
import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signOut, updatePassword, EmailAuthProvider, reauthenticateWithCredential, setPersistence, browserLocalPersistence
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, setDoc, deleteDoc, getDoc, getDocFromServer, getDocs, writeBatch
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { getStorage, ref as sref, uploadBytes, deleteObject, getMetadata } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js';
import { firebaseConfig } from './firebase-config.js';

const EMAIL_DOMAIN = 'users.mmmwork.app';
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
setPersistence(auth, browserLocalPersistence).catch(() => {});
let fs;
try {
  fs = initializeFirestore(app, { ignoreUndefinedProperties: true,
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch (e) {
  fs = initializeFirestore(app, { ignoreUndefinedProperties: true });
}
const storage = getStorage(app);

export const FILE_BASE = `https://firebasestorage.googleapis.com/v0/b/${firebaseConfig.storageBucket}/o/files%2F`;
window.FILE_BASE = FILE_BASE;

const userEmail = u => String(u || '').trim().toLowerCase().replace(/\s+/g, '') + '@' + EMAIL_DOMAIN;
const mapErr = e => {
  const c = (e && e.code) || '';
  const m = { 'permission-denied': 'invalid_argument', 'unavailable': 'unavailable', 'resource-exhausted': 'quota_exceeded' };
  const o = new Error(e && e.message); o.code = m[c] || c; return o;
};
const wrapP = p => p.catch(e => { throw mapErr(e); });

// Firestore can't store arrays directly inside arrays; wrap them on write, unwrap on read.
function enc(v, inArr) {
  if (Array.isArray(v)) { const m = v.map(x => enc(x, true)); return inArr ? { __a: m } : m; }
  if (v && typeof v === 'object' && !(v instanceof Date)) { const o = {}; for (const k in v) o[k] = enc(v[k], false); return o; }
  return v;
}
function dec(v) {
  if (Array.isArray(v)) return v.map(dec);
  if (v && typeof v === 'object') {
    const ks = Object.keys(v);
    if (ks.length === 1 && ks[0] === '__a' && Array.isArray(v.__a)) return v.__a.map(dec);
    const o = {}; for (const k of ks) o[k] = dec(v[k]); return o;
  }
  return v;
}
// Firestore-like adapter matching the artifact runtime API
function docRef(path) {
  const r = doc(fs, path);
  return {
    _r: r, id: r.id,
    set: d => wrapP(setDoc(r, enc(d))),
    delete: () => wrapP(deleteDoc(r)),
    get: async () => { const s = await getDoc(r); return { exists: s.exists(), id: s.id, data: () => dec(s.data()) }; },
    onSnapshot: (cb, err) => onSnapshot(r, s => cb({ exists: s.exists(), id: s.id, data: () => dec(s.data()) }), e => err && err(mapErr(e)))
  };
}
const dbApi = {
  collection: name => ({
    doc: id => docRef(name + '/' + id),
    onSnapshot: (cb, err) => onSnapshot(collection(fs, name),
      s => cb({ docs: s.docs.map(d => ({ id: d.id, data: () => dec(d.data()) })) }),
      e => err && err(mapErr(e))),
    get: async () => { const s = await getDocs(collection(fs, name)); return { docs: s.docs.map(d => ({ id: d.id, data: () => dec(d.data()) })) }; }
  }),
  doc: path => docRef(path),
  batch: () => { const b = writeBatch(fs); return { set: (r, d) => b.set(r._r, enc(d)), delete: r => b.delete(r._r), commit: () => wrapP(b.commit()) }; }
};

const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(16))).map(x => x.toString(16).padStart(2, '0')).join('');
const assetsApi = {
  upload: async (blob, opt) => {
    if (blob.size > 20 * 1024 * 1024) { const e = new Error('big'); e.code = 'too_large'; throw e; }
    const id = rid(); const type = (opt && opt.type) || blob.type || 'application/octet-stream';
    await uploadBytes(sref(storage, 'files/' + id), blob, { contentType: type, customMetadata: { by: (window.__ME && window.__ME.name) || '' } });
    return { id, contentType: type, sizeBytes: blob.size };
  },
  delete: id => deleteObject(sref(storage, 'files/' + id)).catch(() => {})
};

window.claude = {
  use: async kind => {
    if (kind === 'db') return dbApi;
    if (kind === 'assets') return assetsApi;
    throw Object.assign(new Error('na'), { code: 'not_available' });
  }
};

// ---------- user management (manager) ----------
async function createUser({ username, password, name, role }) {
  // A secondary app instance so the manager stays signed in.
  const sec = initializeApp(firebaseConfig, 'sec-' + Date.now());
  try {
    const cred = await createUserWithEmailAndPassword(getAuth(sec), userEmail(username), password);
    await setDoc(doc(fs, 'users/' + cred.user.uid), { username: String(username).trim().toLowerCase(), name, role, active: true, createdAt: new Date().toISOString() });
    await signOut(getAuth(sec));
    return cred.user.uid;
  } finally { deleteApp(sec).catch(() => {}); }
}
async function listUsers() {
  const s = await getDocs(collection(fs, 'users'));
  return s.docs.map(d => Object.assign({ uid: d.id }, d.data()));
}
async function saveUser(uid, data) { await setDoc(doc(fs, 'users/' + uid), data, { merge: true }); }
async function changeMyPassword(oldPw, newPw) {
  const u = auth.currentUser;
  await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, oldPw));
  await updatePassword(u, newPw);
}
// ---------- import from the old app (zip made by its export button) ----------
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('script')); document.head.appendChild(s); }); }
async function importZip(file, log) {
  if (!window.JSZip) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js');
  const zip = await JSZip.loadAsync(file);
  const dj = zip.file('data.json'); if (!dj) throw new Error('בקובץ אין data.json');
  const data = JSON.parse(await dj.async('string'));
  const errs = []; let added = 0, updated = 0, kept = 0;
  const newer = (x, y) => String(x || '') > String(y || '');
  for (const [col, docs] of Object.entries(data.collections || {})) {
    log(`בודק מה כבר קיים: ${col}…`);
    const have = {};
    (await getDocs(collection(fs, col))).docs.forEach(d => { have[d.id] = dec(d.data()); });
    const todo = docs.filter(d => {
      const h = have[d.id];
      if (!h) { added++; return true; }
      if (newer(d.updatedAt, h.updatedAt)) { updated++; return true; }
      kept++; return false;
    });
    for (let i = 0; i < todo.length; i += 100) {
      const part = todo.slice(i, i + 100);
      try { const b = writeBatch(fs); part.forEach(d => b.set(doc(fs, col + '/' + d.id), enc(d))); await b.commit(); }
      catch (e) {
        for (const d of part) { try { await setDoc(doc(fs, col + '/' + d.id), enc(d)); } catch (e2) { errs.push(col + '/' + d.id + ': ' + (e2.code || e2.message)); } }
      }
      log(`נתונים: ${col} ${Math.min(i + 100, todo.length)}/${todo.length}`);
    }
  }
  if (data.settings) {
    try {
      const cur = await getDoc(doc(fs, 'settings/app'));
      if (!cur.exists()) await setDoc(doc(fs, 'settings/app'), enc(data.settings));
      else {
        // merge: team members and their permissions come from the file (matched by name), suppliers are combined, empty fields are filled
        const c = dec(cur.data()), f = data.settings, m = Object.assign({}, c);
        for (const k in f) if (m[k] == null || m[k] === '' ) m[k] = f[k];
        const byName = (arr) => Object.fromEntries((arr || []).filter(x => x && x.name).map(x => [x.name, x]));
        const tc = byName(c.team), tf = byName(f.team);
        m.team = [...(f.team || []).map(x => Object.assign({}, tc[x.name] || {}, x)), ...(c.team || []).filter(x => x && x.name && !tf[x.name])];
        const sf = byName(f.suppliers);
        m.suppliers = [...(f.suppliers || []), ...(c.suppliers || []).filter(x => x && x.name && !sf[x.name])];
        await setDoc(doc(fs, 'settings/app'), enc(m));
      }
    }
    catch (e) { errs.push('settings: ' + (e.code || e.message)); }
  }
  const fj = zip.file('files.json'); const meta = fj ? JSON.parse(await fj.async('string')) : {};
  const ids = Object.keys(meta); let f = 0;
  for (let i = 0; i < ids.length; i++) {
    log(`קבצים: ${i + 1}/${ids.length}`);
    try {
      try { await getMetadata(sref(storage, 'files/' + ids[i])); continue; } catch (e) { /* not there yet */ }
      const b = await zip.file('files/' + ids[i]).async('blob'); await uploadBytes(sref(storage, 'files/' + ids[i]), b, { contentType: meta[ids[i]] || 'application/octet-stream' }); f++; }
    catch (e) { errs.push('file ' + ids[i] + ': ' + (e.code || e.message)); }
  }
  return { added, updated, kept, files: f, errs };
}
// ---------- mail link (Cloud Functions, see functions/) ----------
async function mail(action, data) {
  if (action === 'start') { // the mailbox token is kept under meta/: refuse to connect unless the live rules really close it
    let closed = false;
    try { await getDocFromServer(doc(fs, 'meta/mailAuth')); } catch (e) { closed = e.code === 'permission-denied'; if (!closed) throw new Error('אין חיבור לשרת. נסו שוב.'); }
    if (!closed) throw new Error('כללי האבטחה ב-Firebase לא מעודכנים, ולכן החיבור נעצר. צריך להדביק שם את firestore.rules.');
  }
  const { getFunctions, httpsCallable } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js');
  try { return (await httpsCallable(getFunctions(app, 'europe-west1'), 'mail', { timeout: 300000 })(Object.assign({ action }, data))).data; }
  catch (e) { throw new Error(/[\u0590-\u05ff]/.test(e.message || '') ? e.message : 'השרת של המייל לא עונה. אם עוד לא התקנתם אותו, זה הצעד הבא.'); }
}
window.MMM = { mail, importZip, createUser, listUsers, saveUser, changeMyPassword, logout: () => signOut(auth).then(() => location.reload()), userEmail };

// ---------- login screen ----------
const gate = document.getElementById('gate');
const $g = s => gate.querySelector(s);
function showGate(mode, msg) {
  gate.classList.remove('hidden');
  $g('#gBoot').classList.toggle('hidden', mode !== 'boot');
  $g('#gLogin').classList.toggle('hidden', mode !== 'login');
  $g('#gWait').classList.toggle('hidden', mode !== 'wait');
  $g('#gMsg').textContent = msg || '';
}
function authMsg(e) {
  const c = (e && e.code) || '';
  if (/invalid-credential|wrong-password|user-not-found|invalid-email/.test(c)) return 'שם משתמש או סיסמה שגויים.';
  if (/too-many-requests/.test(c)) return 'יותר מדי ניסיונות. נסה שוב בעוד כמה דקות.';
  if (/weak-password/.test(c)) return 'הסיסמה חלשה מדי (לפחות 6 תווים).';
  if (/email-already-in-use/.test(c)) return 'שם המשתמש כבר קיים.';
  if (/network/.test(c)) return 'אין חיבור לאינטרנט.';
  return 'שגיאה: ' + (c || (e && e.message) || '');
}

let bootOpen = false;
async function checkBoot() {
  try { const s = await getDoc(doc(fs, 'meta/bootstrap')); bootOpen = !s.exists(); } catch (e) { bootOpen = false; }
  $g('#gBootLink').classList.toggle('hidden', !bootOpen);
}

$g('#gLoginForm').addEventListener('submit', async e => {
  e.preventDefault(); $g('#gMsg').textContent = 'מתחבר…';
  try { await signInWithEmailAndPassword(auth, userEmail($g('#gUser').value), $g('#gPass').value); }
  catch (err) { $g('#gMsg').textContent = authMsg(err); }
});
$g('#gBootLink').addEventListener('click', e => { e.preventDefault(); showGate('boot'); });
$g('#gBackLogin').addEventListener('click', e => { e.preventDefault(); showGate('login'); });
$g('#gBootForm').addEventListener('submit', async e => {
  e.preventDefault(); $g('#gMsg').textContent = 'יוצר משתמש מנהל…';
  const username = $g('#bUser').value, name = $g('#bName').value.trim(), pw = $g('#bPass').value;
  try {
    const cred = await createUserWithEmailAndPassword(auth, userEmail(username), pw);
    await setDoc(doc(fs, 'users/' + cred.user.uid), { username: username.trim().toLowerCase(), name, role: 'manager', active: true, createdAt: new Date().toISOString() });
    await setDoc(doc(fs, 'meta/bootstrap'), { by: cred.user.uid, at: new Date().toISOString() });
    location.reload();
  } catch (err) { $g('#gMsg').textContent = authMsg(err); }
});
$g('#gLogout').addEventListener('click', () => signOut(auth).then(() => location.reload()));

let started = false;
const PKEY = 'mmm_prof_';
function startWith(user, prof) {
  window.__ME = { uid: user.uid, username: prof.username, name: prof.name || '', role: prof.role || 'worker' };
  gate.classList.add('hidden');
  if (!started && typeof window.__startApp === 'function') { started = true; window.__startApp(); }
}
onAuthStateChanged(auth, async user => {
  if (!user) { await checkBoot(); showGate('login'); return; }
  // Fast start: use the profile saved on this device, then check it in the background.
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(PKEY + user.uid) || 'null'); } catch (e) {}
  if (cached && cached.active !== false) startWith(user, cached);
  else showGate('wait', 'טוען פרטי משתמש…');
  let prof = null;
  try { const s = await getDoc(doc(fs, 'users/' + user.uid)); prof = s.exists() ? s.data() : null; } catch (e) { prof = cached; }
  if (!prof || prof.active === false) {
    try { localStorage.removeItem(PKEY + user.uid); } catch (e) {}
    if (started) { location.reload(); return; }
    showGate('wait', 'המשתמש הזה עדיין לא הוגדר במערכת או שהושבת. פנה למנהל.'); return;
  }
  try { localStorage.setItem(PKEY + user.uid, JSON.stringify(prof)); } catch (e) {}
  if (started && cached && (cached.role !== prof.role || cached.name !== prof.name)) { location.reload(); return; }
  if (!started) startWith(user, prof);
});

