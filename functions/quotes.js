// Text side of quotes that are sent by mail: the letter, the confirmation page, and what a returning mail means.
const { esc } = require('./billing');
const MAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[A-Za-z]{2,}$/;
const URL0 = process.env.ACK_URL || 'https://europe-west1-mmmechanical-722f8.cloudfunctions.net/quoteAck';
function kind(subject, from) {
  const s = String(subject || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  if (/^(not read|לא נקרא[הו]?)\s*:/i.test(s)) return 'other';
  if (/^(undeliver|delivery status notification|mail delivery failed|returned mail|failure notice|לא ניתן למסירה|delivery (has )?failed|message undeliverable)/i.test(s) && !/\(delay\)/i.test(s)) return 'bounce';
  if (/^(delivered|relayed|נמסר[הו]?|הועבר[הו]? בהצלחה)\s*:/i.test(s)) return 'delivered';
  if (/^(read|נקרא[הו]?)\s*:/i.test(s)) return 'read';
  if (/^(postmaster|mailer-daemon|microsoftexchange)/i.test(from || '')) return /delay/i.test(s) ? 'other' : 'bounce';
  if (/^(automatic reply|auto(matic)?[ -]?reply|out of office|מענה אוטומטי|תשובה אוטומטית|תגובה אוטומטית|מחוץ למשרד)/i.test(s)) return 'other';
  return 'reply';
}
function letter(text, id, sign) {
  const url = `${URL0}?t=${id}`;
  return `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;color:#111;text-align:right"><p>${esc(text).replace(/\r?\n/g, '<br>')}</p>
<table dir="rtl" cellpadding="0" cellspacing="0" style="margin:18px 0"><tr><td style="background:#771514;border-radius:6px"><a href="${url}" style="display:inline-block;padding:11px 22px;color:#ffffff;text-decoration:none;font-weight:bold">לאישור שההצעה התקבלה, לחצו כאן</a></td></tr></table>
<p style="font-size:12px;color:#666">האישור הוא רק על קבלת המסמך, ולא הזמנה.</p>${sign}</div>`;
}
function page(set, st, q) {
  const co = esc(set.company || 'מ.מ.מ הנדסה מכנית בע״מ'), ph = esc(set.phone || '08-8651384');
  const b = st === 'none' ? '<h1>הקישור לא נמצא</h1><p>אפשר לענות למייל שקיבלתם, ונטפל בזה.</p>' : st === 'done' ? `<h1>תודה, רשמנו שהצעת מחיר ${esc(q.no)} התקבלה</h1><p>להזמנה אפשר להשיב למייל שקיבלתם.</p>` : `<h1>הצעת מחיר ${esc(q.no)}</h1><p>לחצו כדי לאשר שההצעה התקבלה אצלכם.</p><form method="post"><button>ההצעה התקבלה</button></form><p class="n">האישור הוא רק על קבלת המסמך, ולא הזמנה.</p>`;
  return `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${co}</title><style>body{font-family:Arial,sans-serif;background:#f4f2f1;color:#111;margin:0;padding:24px}main{max-width:440px;margin:8vh auto;background:#fff;border-top:4px solid #771514;border-radius:10px;padding:26px;text-align:center}h1{font-size:22px}button{background:#771514;color:#fff;border:0;border-radius:8px;padding:14px 30px;font-size:18px;font-weight:bold;cursor:pointer}.n{color:#666;font-size:13px}</style></head><body><main><b>${co}</b>${b}<p class="n">טלפון: <span dir="ltr">${ph}</span></p></main></body></html>`;
}
module.exports = { MAIL, kind, letter, page };
