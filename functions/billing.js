// What each customer has to pay, computed from the same data and by the same rules as the finance screen in index.html (lgCustDocs).
// If a rule changes there, change it here too: billing.test.js checks the numbers.
const num = v => Number(v) || 0;
const r2 = v => Math.round(num(v) * 100) / 100;
const key = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MON = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const ymName = ym => MON[+ym.slice(5) - 1] + ' ' + ym.slice(0, 4);
const money = n => '₪' + r2(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const dmy = d => d ? d.split('-').reverse().map(Number).join('.') : '';

function due(date, n) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || n === '' || n == null || isNaN(n)) return '';
  n = Number(n); if (n < 0) return date; const [y, m] = date.split('-').map(Number);
  const d = new Date(Date.UTC(y, m + Math.floor(n / 30), 0)); d.setUTCDate(d.getUTCDate() + n % 30); return d.toISOString().slice(0, 10);
}
function terms(t) {
  t = String(t || '').trim(); if (!t) return ''; if (/מזומן|מי+די/.test(t)) return -1;
  const m = t.match(/(?:שוטף|ש)\s*\+?\s*(\d{1,3})/) || t.match(/^\+?\s*(\d{1,3})$/); return m ? Number(m[1]) : /שוטף/.test(t) ? 0 : '';
}
function openDocs({ jobs, customers, bcalls, custDocs, payments, settings }) {
  const vat = settings.vat != null && settings.vat !== '' ? num(settings.vat) : 18, R = 1 + vat / 100, from = settings.ledgerFrom || '2027-01-01', M = new Map();
  const byName = n => customers.find(x => key(x.name) === key(n)), byId = id => id && customers.find(x => x.id === id);
  const add = (party, no, date, tm, total) => {
    party = String(party || '').trim() || 'ללא לקוח'; no = String(no).trim(); const k = 'c:' + key(party) + '|' + no; let d = M.get(k);
    if (!d) { d = { id: k, party, no, date, terms: '', total: 0 }; M.set(k, d); }
    d.total = r2(d.total + total); d.terms = d.terms || tm; if (date && (!d.date || date < d.date)) d.date = date;
  };
  const eilatJob = j => {
    if (j.eilat != null) return !!j.eilat; const c = byId(j.customerId) || byName(j.customer), st = c && ((c.sites || []).find(x => j.siteId && x.id === j.siteId) || (c.sites || []).find(x => j.site && key(x.name) === key(j.site)));
    if (/אילת/.test([st && st.name, st && st.address, j.site, j.siteAddress].filter(Boolean).join(' '))) return true; if (c && c.eilat != null) return !!c.eilat; return /אילת/.test([c && c.address, j.customer].filter(Boolean).join(' '));
  };
  for (const j of jobs) {
    const no = String(j.invoiceNo || '').trim(); if (!no || j.stage === 'rejected') continue;
    const dt = String(j.invoiceDate || ((j.stageLog || []).find(l => ['closed', 'invoice'].includes(l.stage)) || {}).t || '').slice(0, 10); if (!dt || dt < from) continue;
    const c = byId(j.customerId) || byName(j.customer), q = j.quote || {}, sum = num(j.invoiceAmount) || (q.items || []).reduce((s, i) => s + num(i.qty) * num(i.price), 0);
    add(c ? c.name : j.customer, no, dt, q.pay || (c || {}).terms || '', sum * (j.kind === 'supply' && eilatJob(j) ? 1 : R));
  }
  for (const b of bcalls) {
    const no = String(b.invoiceNo || '').trim(), dt = String(b.invoiceDate || '').slice(0, 10); if (!no || !dt || dt < from) continue;
    const ei = b.eilat != null ? !!b.eilat : /אילת/.test([b.building, b.address, b.customer].join(' '));
    const inc = r2((b.items || []).filter(x => String(x.desc || '').trim() && x.appr !== false).reduce((a, x) => a + r2(num(x.qty || 1) * num(x.price) * (ei && /חדש/.test(String(x.desc)) ? 1 : R)), 0)), dv = num(b.disc);
    add(b.customer || b.building, no, dt, '', !(dv > 0) ? inc : r2(b.discType === '₪' ? Math.max(0, inc - dv) : inc * (1 - Math.min(dv, 100) / 100)));
  }
  const A = [...M.values()].map(d => ({ ...d, due: due(d.date, terms(d.terms || (byName(d.party) || {}).terms)) }));
  for (const d of custDocs) A.push({ id: d.id, party: String(d.customer || '').trim(), no: d.docNo || '', open: d.kind === 'open', date: d.date, due: d.due || '', total: d.kind === 'credit' ? -Math.abs(num(d.total)) : num(d.total) });
  const paid = {}; for (const p of payments) for (const x of p.alloc || []) paid[x.id] = r2((paid[x.id] || 0) + num(x.amt));
  return A.map(d => ({ ...d, left: r2(d.total - (paid[d.id] || 0)) })).filter(d => Math.abs(d.left) > .5);
}
const mails = s => String(s || '').split(/[,;\s]+/).filter(x => /^[^\s@<>"]+@[^\s@<>"]+\.[A-Za-z]{2,}$/.test(x)).slice(0, 5);
// One entry per customer with something due in the month. "why" = the reason that nothing will be sent.
function plan(data, ym) {
  const G = new Map(); for (const d of openDocs(data)) { if (!d.due || d.due.slice(0, 7) !== ym) continue; const k = key(d.party); if (!G.has(k)) G.set(k, { party: d.party, docs: [], sum: 0 }); const g = G.get(k); g.docs.push(d); g.sum = r2(g.sum + d.left); }
  return [...G.values()].map(g => {
    const c = data.customers.find(x => key(x.name) === key(g.party)) || {}, to = mails(c.email);
    const why = g.sum <= 0 ? 'אין יתרה לתשלום' : c.noBill ? 'הלקוח מסומן "לא לשלוח"' : c.billHold === ym ? 'נעצר לחודש הזה' : !to.length ? 'אין כתובת מייל' : '';
    g.docs.sort((a, b) => String(a.due).localeCompare(b.due) || String(a.no).localeCompare(b.no)); return { ...g, to, why };
  }).sort((a, b) => b.sum - a.sum);
}
// our signature: logo (attached inside the mail, so it shows without loading pictures), and the company details
function signature(s) {
  const co = s.company || 'מ.מ.מ הנדסה מכנית בע״מ', mail = mails(s.email)[0] || 'moment-m.e@windowslive.com', ltr = x => `<span dir="ltr">${esc(x)}</span>`;
  return `<table dir="rtl" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:18px;font-family:Arial,sans-serif;color:#111"><tr><td style="text-align:right;padding-bottom:10px"><img src="cid:mmmlogo" width="230" height="84" alt="${esc(co)}" style="display:block;border:0"></td></tr>
<tr><td style="text-align:right;border-top:2px solid #7a1315;padding-top:6px;font-size:13px;line-height:1.6">${esc(s.address || 'ת.ד 3102 באר שבע, מיקוד 8413002')}<br>טלפקס: ${ltr(s.phone || '08-8651384')} | ח.פ: ${ltr(s.taxId || '514341445')}<br>אימייל: <a href="mailto:${esc(mail)}" style="color:#7a1315">${ltr(mail)}</a></td></tr></table>`;
}
function letter(g, ym, settings, bank) {
  const td = 'style="border:1px solid #ccc;padding:6px 10px;text-align:right"', co = settings.company || 'מ.מ.מ הנדסה מכנית בע״מ';
  return { subject: `לתשלום ב${ymName(ym)} – ${co}`, html: `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;color:#111;text-align:right"><p>שלום רב,</p><p>להלן החשבוניות לתשלום בחודש ${ymName(ym)} עבור <b>${esc(g.party)}</b>:</p>
<table dir="rtl" style="border-collapse:collapse"><tr style="background:#eee"><th ${td}>חשבונית</th><th ${td}>תאריך</th><th ${td}>לתשלום עד</th><th ${td}>סכום כולל מע״מ</th></tr>${g.docs.map(d => `<tr><td ${td}>${esc(d.no || 'יתרה קודמת')}</td><td ${td}>${d.open && !d.no ? '' : dmy(d.date)}</td><td ${td}>${dmy(d.due)}</td><td ${td}>${money(d.left)}</td></tr>`).join('')}<tr><td ${td} colspan="3"><b>סה״כ לתשלום</b></td><td ${td}><b>${money(g.sum)}</b></td></tr></table>
${bank ? `<p><b>פרטים להעברה:</b><br>${esc(bank).replace(/\n/g, '<br>')}</p>` : ''}<p>אם כבר שילמתם, נשמח לקבל אישור העברה בתשובה למייל הזה.</p><p>תודה,</p>${signature(settings)}</div>` };
}
module.exports = { signature, esc, openDocs, plan, letter, due, terms, key, ymName, mails };
