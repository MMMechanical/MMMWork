// Finds our own document numbers (quote / invoice from Misradit) and the customer's order number in a mail.
const PO = /\bPO[- ]?\d{2}[A-Z]{0,3}\d{5,}\b/i;
const near = (t, words, out) => { // numbers of 4 or 5 digits that start with 1 (a job number or a Misradit number), close to one of the words
  for (const m of t.matchAll(new RegExp(words, 'g'))) {
    const part = t.slice(Math.max(0, m.index - 14), m.index + m[0].length + 60).split(/\n\s*\n/)[0];
    for (const n of part.matchAll(/(?<![\d.,/])1\d{3,4}(?![\d/]|[.,]\d)/g)) out.add(n[0]);
  }
};
const strip = h => String(h || '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<(br|\/p|\/div|\/tr)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[ \t]+/g, ' ');
function find({ subject, body, files = [] }) {
  const q = new Set(), inv = new Set(), all = [subject, strip(body), ...files.map(f => f.text)].map(x => String(x || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ''));
  for (const t of all) { near(t, 'הצע(?:ת|ות|ה|תכם|תך|תנו)|[Qq]uot(?:e|ation)', q); near(t, 'חשבונ(?:ית|יות)|[Ii]nvoice', inv); }
  for (const f of files) { const m = String(f.name).match(/^\d{14}_\d+_(1\d{4})\.pdf$/i); if (m) q.add(m[1]); } // a quote file made by Misradit, sent back to us
  let po = ''; for (const t of [subject, ...files.map(f => f.name), ...all]) { const m = String(t || '').match(PO); if (m) { po = m[0].replace(/[- ]/g, '').toUpperCase(); break; } }
  if (!po) for (const t of all) { const m = t.match(/הזמנ(?:ת רכש|ת עבודה|ה)(?:\s*(?:מספר|מס'?|מס\.|:|-))*\s*(\d{6,12})(?!\d)/); if (m) { po = m[1]; break; } }
  if (!po) { const m = String(all[0]).match(/הזמנ(?:ת רכש|ת עבודה|ה)(?:\s*(?:מספר|מס'?|מס\.|:|-|#))*\s*(\d{4,12})(?!\d)/); if (m) po = m[1]; } // short order numbers only in the subject
  for (const n of inv) q.delete(n);
  return { quotes: [...q].slice(0, 12), invoices: [...inv].slice(0, 12), po };
}
async function pdfText(buf) {
  try { const { extractText } = await import('unpdf'); return String((await extractText(new Uint8Array(buf), { mergePages: true })).text || '').slice(0, 60000); }
  catch (e) { console.error('pdf not readable', e.message); return ''; }
}
module.exports = { find, pdfText, strip };
