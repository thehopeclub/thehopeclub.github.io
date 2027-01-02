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

    // how many members the community has (everyone who has signed in and is a member or moderator)
    if (body.action === 'count') {
      let n = 0, next;
      do {
        const page = await admin.auth().listUsers(1000, next);
        page.users.forEach((u) => { if (u.customClaims && u.customClaims.member === true) n++; });
        next = page.pageToken;
      } while (next);
      return res.status(200).json({ count: n });
    }

    // who they are: moderators only. Names and dates, never an email address.
    if (body.action === 'members') {
      if (!who.mod) return res.status(403).json({ error: 'moderators-only' });
      const members = [];
      let next;
      do {
        const page = await admin.auth().listUsers(1000, next);
        page.users.forEach((u) => {
          const c = u.customClaims || {};
          if (c.member !== true) return;
          const day = (t) => { const ms = Date.parse(t || ''); return Number.isFinite(ms) ? ms : 0; };
          const m = u.metadata || {};
          members.push({ uid: u.uid, name: String(u.displayName || '').slice(0, 60), mod: c.mod === true, title: String(c.title || ''),
            joined: day(m.creationTime), seen: Math.max(day(m.lastRefreshTime), day(m.lastSignInTime)) });
        });
        next = page.pageToken;
      } while (next);
      return res.status(200).json({ members });
    }

    // someone replied to a message or @-tagged a name: tell just those people
    if (body.action === 'notify') {
      const room = String(body.room || ''), id = String(body.id || '');
      if (!/^[A-Za-z0-9_-]{1,60}$/.test(room) || !/^[A-Za-z0-9_-]{1,60}$/.test(id)) return res.status(400).json({ error: 'bad-message' });
      const msgs = db.collection('community_rooms').doc(room).collection('messages');
      const mine = await msgs.doc(id).get();
      if (!mine.exists) return res.status(404).json({ error: 'no-message' });
      const m = mine.data();
      const made = m.createdAt && m.createdAt.toMillis ? m.createdAt.toMillis() : 0;
      if (m.authorUid !== who.uid || Date.now() - made > 3 * 60 * 1000) return res.status(403).json({ error: 'not-yours' });

      const targets = new Set();
      let replyingTo = '';
      if (m.replyTo && m.replyTo.id) {
        const orig = await msgs.doc(String(m.replyTo.id)).get();
        if (orig.exists && orig.data().authorUid) { targets.add(orig.data().authorUid); replyingTo = orig.data().authorUid; }
      }
      const text = String(m.body || '');
      if (text.indexOf('@') >= 0) {
        const recent = await msgs.orderBy('createdAt', 'desc').limit(200).get();
        const names = new Map();
        recent.forEach((d) => { const x = d.data(); if (x.authorUid && x.authorName) names.set(x.authorUid, String(x.authorName).toLowerCase()); });
        const low = text.toLowerCase();
        // a full name ("@Kaitlyn Mitchell") or just the first name ("@Kaitlyn") both count
        const firstNames = new Map();
        names.forEach((name, uid) => { const f = name.split(/\s+/)[0]; if (f) { if (!firstNames.has(f)) firstNames.set(f, []); firstNames.get(f).push(uid); } });
        names.forEach((name, uid) => { if (name && low.indexOf('@' + name) >= 0) targets.add(uid); });
        firstNames.forEach((uids, f) => {
          if (uids.length === 1 && new RegExp('@' + f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}])', 'u').test(low)) targets.add(uids[0]);
        });
      }
      targets.delete(who.uid);
      if (!targets.size) return res.status(200).json({ ok: true, sent: 0 });

      const from = String(m.authorName || 'Someone').slice(0, 40);
      const snippet = /^\[gif:[A-Za-z0-9]{5,40}\]$/.test(text) ? 'Sent a GIF' : text.length > 110 ? text.slice(0, 107) + '...' : text;
      let sent = 0;
      for (const uid of targets) {
        const doc = await db.collection('push_tokens').doc(uid).get();
        const tokens = doc.exists ? (doc.data().tokens || []) : [];
        if (!tokens.length) continue;
        const title = uid === replyingTo ? from + ' replied to you' : from + ' mentioned you';
        const r = await admin.messaging().sendEachForMulticast({
          tokens, data: { title, body: snippet, url: '/community.html' }, webpush: { headers: { Urgency: 'high', TTL: '86400' } },
        });
        sent += r.successCount;
        await Promise.all(r.responses.map((x, j) => {
          const code = x.error && x.error.code;
          return (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token')
            ? db.collection('push_tokens').doc(uid).set({ tokens: admin.firestore.FieldValue.arrayRemove(tokens[j]) }, { merge: true }) : null;
        }));
      }
      return res.status(200).json({ ok: true, sent });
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
