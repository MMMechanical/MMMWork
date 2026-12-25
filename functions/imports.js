// Follows every open purchase from abroad through the mailbox: courier updates, customs agent, supplier.
// Pure text rules; the mail reading itself is in core.js.
const { strip } = require('./scan');
const COURIER = /(?:^|[@.])(fedex|dhl|ups|tnt|aramex)\.(?:com|co\.il|net)$/i;
const num = s => Number(String(s).replace(/,/g, '')) || 0;
const clean = s => String(s || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
// what the sender wrote, without the quoted mails under it
const top = t => clean(t).split(/_{10,}|\n\s*(?:From|מאת|Sent|נשלח)\s*:|\n\s*On .{5,80} wrote:|-{3,} ?Original Message/)[0].trim();
const iso = (y, m, d) => { const s = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; return +m > 12 || +d > 31 || isNaN(new Date(s)) ? '' : s; };
function eta(t) { const m = t.match(/(?:Estimated|Scheduled) delivery(?: date)?[\s:]+(?:[A-Za-z]{3,9},?\s+)?(\d{1,2})\/(\d{1,2})\/(\d{4})/i); return m ? iso(m[3], m[1], m[2]) : ''; }
// a customs agent's request: total = without VAT + with VAT + the VAT on it
function agentTotal(t) {
  const N = [...new Set((t.match(/\d[\d,]*\.\d{2}(?!\d)/g) || []).map(num))].filter(x => x > 0).slice(0, 80); let best = 0;
  for (const a of N) for (const v of N) { if (Math.abs(a * .18 - v) > .02 && Math.abs(a * .17 - v) > .02) continue; for (const b of N) { const s = Math.round((a + v + b) * 100) / 100; if (b !== v && s > best && N.includes(s)) best = s; } }
  return best;
}
function amount(t) { const m = t.match(/(?:ILS|₪)\s*(\d[\d,]*(?:\.\d+)?)/) || t.match(/(\d[\d,]*\.\d{2})\s*(?:₪|ש["״]ח|ILS)/); return m ? num(m[1]) : 0; }
function classify({ subject, body, addr, out, files = [], pdf = '' }) {
  const s = clean(subject), full = clean(strip(body)), mine = top(full), re = /^\s*(?:re|fw|fwd|השב|הועבר)\s*:/i.test(s), c = COURIER.test(String(addr || '').split('@')[1] || '');
  const r = { kind: 'msg', eta: '', amount: 0, text: mine.replace(/\s+/g, ' ').slice(0, 220), aref: (s.match(/Our ref\s*\/?\s*(\d{5,9})/i) || [])[1] || '' };
  if (out) { if (/תשלום|שולם|שילמנו|העבר(?:ה|נו)|payment|transferred|paid/i.test(mine + ' ' + files.join(' ')) && (files.length || /has been (?:transferred|paid)|was paid|שולם|שילמנו/i.test(mine))) r.kind = 'paid'; else r.kind = 'out'; return r; }
  if (c) {
    r.text = ''; r.eta = eta(full);
    r.kind = /תשלום מי?סים|duties|taxes|import charges|customs charges/i.test(s) ? 'pay' : /released by customs|cleared customs|customs clear(?:ed|ance complete)/i.test(s) ? 'released' : /impacted by customs|customs (?:delay|hold)|held (?:by|in) customs|clearance delay/i.test(s) ? 'customs'
      : /unable to deliver|delivery exception|missed|attempted/i.test(s) ? 'problem' : /(?:has been|was|package) delivered|^delivered|נמסר/i.test(s) ? 'delivered' : /we have your shipment|in transit|on the way|picked up|getting (?:a|part)|בדרך/i.test(s) ? 'shipped' : 'info';
    if (r.kind === 'pay') r.amount = amount(full); return r;
  }
  if (!re && /בקשת תשלום|דרישת תשלום|payment request/i.test(s)) { r.kind = 'pay'; r.amount = agentTotal(full) || agentTotal(clean(pdf)); return r; }
  if (!re && /notice of arrival|הודעת הגעה/i.test(s)) r.kind = 'arrived'; else if (!re && /pre.?alert/i.test(s)) r.kind = 'shipped'; else if (/\?/.test(mine)) r.kind = 'q';
  return r;
}
// what to look for in the mailbox for one purchase
function keys(x, open, sups) {
  const parts = v => String(v || '').split(/[\s,;/]+/).filter(k => /^[A-Za-z0-9-]{6,40}$/.test(k) && /\d/.test(k)), K = new Set([...parts(x.track), ...parts(x.agentRef), ...parts(x.ref)]), Q = [...K].map(k => `"${k}"`);
  const mail = String(x.supEmail || (sups.find(s => s.name === x.supplier) || {}).email || '').split(/[,;\s]+/).find(m => /^[\w.+-]+@[\w.-]+$/.test(m)), one = n => open.filter(o => String(o.supplier || '').trim().toLowerCase() === n).length < 2, name = String(x.supplier || '').trim();
  // supplier name and address say nothing when two shipments of the same supplier are on the way
  if (name && one(name.toLowerCase())) { if (mail) Q.push(`participants:${mail}`); const w = (name.match(/[A-Za-z]{5,}/) || [])[0]; if (w && !/^(?:china|group|pumps?|industr|company|trading|machinery)/i.test(w)) Q.push(`subject:${w}`); }
  return Q.slice(0, 8);
}
module.exports = { classify, keys, agentTotal, eta };
