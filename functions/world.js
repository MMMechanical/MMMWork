// a small stand-in for Firestore and Microsoft Graph, used only by the tests
const assert = require('node:assert');
const { make } = require('./core');
function fakeDb() {
  const D = new Map(), c = x => JSON.parse(JSON.stringify(x));
  const ref = p => ({ path: p, get: async () => snap(p), set: async d => { D.set(p, c(d)); }, update: async d => { if (!D.has(p)) throw new Error('missing'); D.set(p, { ...D.get(p), ...c(d) }); }, delete: async () => { D.delete(p); } });
  const snap = p => ({ exists: D.has(p), data: () => D.has(p) ? c(D.get(p)) : undefined, ref: ref(p), id: p.split('/').pop() });
  const q = (n, f = () => true) => ({ get: async () => ({ docs: [...D.keys()].filter(k => k.startsWith(n + '/') && k.split('/').length === 2 && f(D.get(k))).map(snap) }), where: (a, o, v) => q(n, x => o === '<' ? x[a] < v : x[a] === v) });
  return { D, doc: ref, collection: n => q(n), runTransaction: async f => { const w = []; const r = await f({ get: r => r.get(), set: (r, d) => w.push(() => r.set(d)), update: (r, d) => w.push(() => r.update(d)) }); for (const x of w) await x(); return r; } };
}
function world() {
  const w = { ai: [], aiAns: () => ({ category: 'cust', summary: 'x', due: '', orders: [] }), saved: [], inbox: [], sent: [], t: new Date('2026-12-25T08:00:00Z'), pend: 1, mail: [], queries: [], scopes: [], sendStatus: [], canSend: false, grant: true, down: false, calls: [], rt: 0 };
  const J = (d, s = 200) => ({ ok: s < 400, status: s, headers: new Map(), json: async () => d });
  w.fetch = async (u, o = {}) => {
    w.calls.push([o.method || 'GET', u]);
    if (u.startsWith('https://api.anthropic.com/')) { const b = JSON.parse(o.body); w.ai.push({ key: o.headers['x-api-key'], ...b }); const a = w.aiAns(b); return a.status ? { ok: a.status < 400, status: a.status, text: async () => a.text || '', json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ content: [{ type: 'thinking', thinking: '{' }, { type: 'text', text: typeof a === 'string' ? a : JSON.stringify(a) }], usage: { input_tokens: 1000, output_tokens: 100 } }) }; }
    if (u.endsWith('/devicecode')) return J({ user_code: 'ABCD', device_code: 'dc', verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 5 });
    if (u.endsWith('/sendMail')) { const s = w.sendStatus.shift(); if (s === 'drop') throw new Error('timeout'); if (s) return J({}, s); const m = JSON.parse(o.body).message; w.mail.push({ to: m.toRecipients.map(x => x.emailAddress.address), subject: m.subject, html: m.body.content, files: m.attachments || [], rcpt: !!(m.isDeliveryReceiptRequested && m.isReadReceiptRequested) }); return J({}, 202); }
    if (u.endsWith('/token')) { w.scopes.push(new URLSearchParams(o.body).get('scope') || ''); if (o.body.includes('device_code')) return w.pend-- > 0 ? J({ error: 'authorization_pending' }, 400) : J({ access_token: 'a', refresh_token: 'r0', scope: w.canSend ? 'Mail.Read Mail.Send' : 'Mail.Read' }); return w.grant ? J({ access_token: 'a', refresh_token: 'r' + ++w.rt }) : J({ error: 'invalid_grant' }, 400); }
    if (w.down) return J({}, 403);
    if (u.includes('/me?')) return J({ mail: 'x@live.com' });
    if (u.includes('$search=')) { const q = decodeURIComponent(u).match(/\$search="(.*?)"&/)[1]; w.queries.push(q); const has = m => { const all = JSON.stringify([m.subject, m.body, m.from, m.toRecipients]); return q.startsWith('subject:') ? m.subject.toLowerCase().includes(q.slice(8).toLowerCase()) : q.startsWith('participants:') ? all.includes(q.slice(13)) : all.includes(q.replace(/\\"/g, '')); }; return J({ value: w.inbox.concat(w.sent).filter(has) }); }
    const wk = u.match(/mailFolders\/(sentitems|drafts|junkemail|deleteditems)\?/); if (wk) return J({ id: wk[1] });
    if (u.includes('/me/mailFolders?')) return J({ value: [{ id: 'in', displayName: 'Inbox', childFolderCount: 2 }] });
    if (u.includes('/in/childFolders')) return J({ value: [{ id: 'P', displayName: 'פרטי', childFolderCount: 0 }, { id: 'O', displayName: 'משרד', childFolderCount: 1 }] });
    if (u.includes('/O/childFolders')) return J({ value: [{ id: 'X', displayName: 'לא רלוונטי', childFolderCount: 0 }] });
    if (u.includes('/junkemail/messages')) return J({ value: w.inbox.filter(m => m.parentFolderId === 'junkemail') });
    const att = u.match(/\/me\/messages\/([^/?]+)\/attachments(\/[^?]+)?/); if (att) { const m = w.inbox.concat(w.sent).find(x => x.id === decodeURIComponent(att[1])), A = m.files || []; return att[2] ? J({ contentBytes: Buffer.from(A[+att[2].slice(1)].text).toString('base64') }) : J({ value: A.map((a, i) => ({ '@odata.type': '#microsoft.graph.fileAttachment', id: String(i), name: a.name, contentType: 'application/pdf', size: 9, isInline: !!a.inline })) }); }
    const one = u.match(/\/me\/messages\/([^?]+)\?/); if (one) { const m = w.inbox.find(x => x.id === one[1]); return m ? J(m) : J({}, 404); }
    if (u.includes('page=2')) return J({ value: w.page2 });
    const since = decodeURIComponent(u).match(/ge (\S+?)&/)[1], S = u.includes('/sentitems/messages');
    const v = (S ? w.sent : w.inbox).filter(m => (S ? m.sentDateTime : m.receivedDateTime) >= since);
    if (!S && v.length > 3) { w.page2 = v.slice(3); return J({ value: v.slice(0, 3), '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/messages?page=2' }); }
    return J({ value: v });
  };
  w.db = fakeDb(); w.m = make({ db: w.db, fetch: w.fetch, now: () => w.t, readPdf: async b => b.toString(), save: async f => { w.saved.push(f.name); return { id: 'f' + w.saved.length }; } });
  w.tasks = () => [...w.db.D].filter(([k]) => k.startsWith('officeTasks/')).map(x => x[1]); w.get = p => w.db.D.get(p);
  w.connect = async send => { w.canSend = !!send; w.pend = 1; await w.m.start({ clientId: '11111111-2222-3333-4444-555555555555', from: '2026-12-25' }); assert.deepEqual(await w.m.poll(), { pending: true }); assert.equal((await w.m.poll()).account, 'x@live.com'); };
  return w;
}
module.exports = { world };
