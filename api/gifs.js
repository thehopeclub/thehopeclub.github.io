// GIF search for the community. Members only. The GIPHY key stays here on the server and is never sent to the browser.
//   POST {q}   returns {gifs:[{id, title}]}, GIPHY's cleanest rating ("g") only
// Vercel setting: GIPHY_API_KEY. Without it the GIF window says it is not turned on yet.

const admin = require('firebase-admin');

const GIFS_FOR_ALL = false;           // testing: moderators only. Change here AND in community.html to open it to every member
const RATING = 'g';
const START = 'amen';                 // what shows before anyone types
const KEEP_MS = 6 * 60 * 60 * 1000;   // remember a search for a while: the free key allows 100 an hour
const cache = new Map();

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
    const key = (process.env.GIPHY_API_KEY || '').trim();
    if (!key || !init()) return res.status(503).json({ error: 'not-configured' });
    const header = req.headers.authorization || '';
    const idToken = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!idToken) return res.status(401).json({ error: 'no-token' });
    let who;
    try { who = await admin.auth().verifyIdToken(idToken); } catch (_) { return res.status(401).json({ error: 'bad-token' }); }
    if (!who.member || !(who.mod || GIFS_FOR_ALL)) return res.status(403).json({ error: 'not-allowed' });

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const q = String(body.q || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 50) || START;
    const had = cache.get(q);
    if (had && Date.now() - had.at < KEEP_MS) return res.status(200).json({ gifs: had.gifs });

    const r = await fetch('https://api.giphy.com/v1/gifs/search?' + new URLSearchParams({ api_key: key, q, limit: '24', rating: RATING, lang: 'en' }));
    if (r.status === 429) return res.status(429).json({ error: 'busy' });
    if (!r.ok) { console.error('giphy', r.status); return res.status(502).json({ error: 'giphy' }); }
    const gifs = ((await r.json()).data || [])
      .filter((g) => /^[A-Za-z0-9]{5,40}$/.test(g.id || '') && (!g.rating || g.rating === RATING))
      .map((g) => ({ id: g.id, title: String(g.title || 'GIF').slice(0, 100) }));
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    cache.set(q, { at: Date.now(), gifs });
    return res.status(200).json({ gifs });
  } catch (e) {
    console.error('gifs', e && e.message);
    return res.status(500).json({ error: 'server' });
  }
};
