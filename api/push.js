// Notifications for the community app. Members choose to turn them on (and can turn them off).
//   POST {action:'subscribe',   token}   save this phone for notifications
//   POST {action:'unsubscribe', token}   forget this phone
//   POST {action:'send', title, body, url?}   moderators only: tell every subscribed member
// Uses the same Vercel settings as claim-member (the Firebase service account). Nothing new to add there.

const admin = require('firebase-admin');

function init() {
  if (admin.apps.length) return true;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_B64
    ? Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_B64.trim(), 'base64').toString('utf8')
    : process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) return false;
  const account = JSON.parse(raw);
  account.private_key = String(account.private_key).replace(/\\n/g, '\n');
  admin.initializeApp({ credential: admin.credential.cert(account) });
  return true;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    if (!init()) return res.status(503).json({ error: 'not-configured' });
    const header = req.headers.authorization || '';
    const idToken = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!idToken) return res.status(401).json({ error: 'no-token' });
    const who = await admin.auth().verifyIdToken(idToken);
    if (!who.member) return res.status(403).json({ error: 'not-a-member' });

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const db = admin.firestore();
    const ref = db.collection('push_tokens').doc(who.uid);

    if (body.action === 'subscribe' || body.action === 'unsubscribe') {
      const token = String(body.token || '');
      if (token.length < 20 || token.length > 4096) return res.status(400).json({ error: 'bad-token' });
      if (body.action === 'subscribe') await ref.set({ tokens: admin.firestore.FieldValue.arrayUnion(token) }, { merge: true });
      else await ref.set({ tokens: admin.firestore.FieldValue.arrayRemove(token) }, { merge: true });
      return res.status(200).json({ ok: true });
    }

    if (body.action === 'send') {
      if (!who.mod) return res.status(403).json({ error: 'moderators-only' });
      const title = String(body.title || 'The Mystery of Jesus').slice(0, 80);
      const text = String(body.body || '').slice(0, 240);
      if (!text) return res.status(400).json({ error: 'empty' });
      const url = String(body.url || '/community.html');
      const snap = await db.collection('push_tokens').get();
      const owners = [];
      snap.forEach((d) => (d.data().tokens || []).forEach((t) => owners.push({ uid: d.id, t })));
      let sent = 0;
      for (let i = 0; i < owners.length; i += 500) {
        const chunk = owners.slice(i, i + 500);
        const r = await admin.messaging().sendEachForMulticast({
          tokens: chunk.map((o) => o.t),
          data: { title, body: text, url },
          webpush: { headers: { Urgency: 'high', TTL: '86400' } },
        });
        sent += r.successCount;
        // drop phones that have gone away so the list stays clean
        await Promise.all(r.responses.map((x, j) => {
          const code = x.error && x.error.code;
          if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
            return db.collection('push_tokens').doc(chunk[j].uid).set({ tokens: admin.firestore.FieldValue.arrayRemove(chunk[j].t) }, { merge: true });
          }
          return null;
        }));
      }
      return res.status(200).json({ ok: true, sent });
    }
    return res.status(400).json({ error: 'unknown-action' });
  } catch (err) {
    console.error('push', err && err.message);
    return res.status(500).json({ error: 'server-error' });
  }
};
