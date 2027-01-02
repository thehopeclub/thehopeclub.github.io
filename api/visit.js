// Counts an open of a personal link (see invite.js). Stores the code, how many opens, and the first and last time.
// No names, no emails, no IP addresses, nothing about the device.
const admin = require('firebase-admin');

const A = '23456789bcdfghjkmnpqrstvwxyz';
function validCode(c) {
  if (typeof c !== 'string' || !/^[2-9bcdfghjkmnpqrstvwxyz]{6}$/.test(c)) return false;
  let s = 0;
  for (let i = 0; i < 5; i++) s += (i + 1) * A.indexOf(c[i]);
  return A[s % A.length] === c[5];
}

function initFirebase() {
  if (admin.apps.length) return;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_B64
    ? Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_B64.trim(), 'base64').toString('utf8')
    : process.env.FIREBASE_SERVICE_ACCOUNT;
  const account = JSON.parse(raw);
  account.private_key = String(account.private_key).replace(/\\n/g, '\n');
  admin.initializeApp({ credential: admin.credential.cert(account) });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const code = req.body && req.body.code;
  if (!validCode(code)) return res.status(400).json({ error: 'bad-code' });
  try {
    initFirebase();
    const db = admin.firestore(), ref = db.collection('invite_opens').doc(code), now = admin.firestore.FieldValue.serverTimestamp();
    await db.runTransaction(async (t) => {
      const cur = await t.get(ref);
      if (cur.exists) t.update(ref, { opens: admin.firestore.FieldValue.increment(1), last: now });
      else t.set(ref, { opens: 1, first: now, last: now });
    });
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('visit', err && err.message);
    return res.status(500).json({ error: 'server-error' });
  }
};
module.exports.validCode = validCode; // for checks
