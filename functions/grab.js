// Saves a PDF from a public web address into the app's files, for the equipment models. Only a manager can call it, and only after choosing the link.
const dns = require('node:dns').promises, net = require('node:net');
const { UserError } = require('./core');
const MAX = 20 * 1024 * 1024;
const bad4 = a => { const [x, y] = a.split('.').map(Number); return x === 0 || x === 10 || x === 127 || x >= 224 || (x === 100 && y >= 64 && y < 128) || (x === 169 && y === 254) || (x === 172 && y >= 16 && y < 32) || (x === 192 && (y === 168 || y === 0)) || (x === 198 && (y === 18 || y === 19)); };
// an inside address must never be reached through this function
function inside(a) { if (net.isIPv4(a)) return bad4(a); const b = a.toLowerCase(), m = b.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); return m ? bad4(m[1]) : !/^[23]/.test(b); }
async function check(u, lookup) {
  let x; try { x = new URL(u); } catch { throw new UserError('הקישור לא תקין.'); }
  const h = x.hostname.replace(/^\[|\]$/g, '');
  if (x.protocol !== 'https:' || x.username || x.password || (x.port && x.port !== '443')) throw new UserError('אפשר לשמור רק מקישור https רגיל.');
  let A; try { A = net.isIP(h) ? [{ address: h }] : await lookup(h, { all: true }); } catch { throw new UserError('האתר לא נמצא.'); }
  if (!A.length || A.some(a => inside(a.address))) throw new UserError('הקישור לא תקין.');
  return x;
}
function nameOf(res, x) {
  const d = res.headers.get('content-disposition') || '', m = d.match(/filename\*=(?:UTF-8'')?([^;]+)/i) || d.match(/filename="?([^";]+)"?/i);
  let n = m ? m[1] : x.pathname.split('/').pop() || ''; try { n = decodeURIComponent(n); } catch { /* keep as it is */ }
  return n.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\.pdf$/i, '').slice(0, 90).trim() || 'מסמך';
}
function makeGrab({ save, fetch, lookup = dns.lookup }) {
  return async function docGet({ url }) {
    const NO = 'האתר לא נותן להוריד את הקובץ מכאן. פתח את הקישור, הורד את ה-PDF וצרף אותו.';
    let u = String(url || '').slice(0, 2000), res, x; const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 60000);
    try {
      for (let i = 0; ; i++) {
        x = await check(u, lookup);
        try { res = await fetch(x, { redirect: 'manual', signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MMMWork)', Accept: 'application/pdf,*/*;q=0.5' } }); } catch { throw new UserError(NO); }
        if (![301, 302, 303, 307, 308].includes(res.status)) break;
        if (i >= 4 || !res.headers.get('location')) throw new UserError(NO);
        try { u = new URL(res.headers.get('location'), x).href; } catch { throw new UserError(NO); }
      }
      if (!res.ok || !res.body) throw new UserError(NO);
      if (Number(res.headers.get('content-length')) > MAX) throw new UserError('הקובץ גדול מדי (עד 20MB).');
      const P = []; let n = 0;
      try { for await (const c of res.body) { n += c.length; if (n > MAX) break; P.push(Buffer.from(c)); } } catch { throw new UserError(NO); }
      if (n > MAX) throw new UserError('הקובץ גדול מדי (עד 20MB).');
      const buf = Buffer.concat(P);
      if (!buf.subarray(0, 1024).includes('%PDF-')) throw new UserError('בקישור הזה אין קובץ PDF. פתח אותו וחפש שם את ההורדה.');
      const f = await save({ buf, type: 'application/pdf' });
      return { id: f.id, name: nameOf(res, x) + '.pdf', type: 'application/pdf', size: buf.length };
    } finally { clearTimeout(t); ctl.abort(); }
  };
}
module.exports = { makeGrab, inside };
