// Community gate. A member signs in with an emailed link (which proves they own the
// email), then the page calls this. We check that email against Stripe and, if it has
// an active membership, stamp the account with "member" so the database lets them in.
// Moderators come from COMMUNITY_MODS. Nothing here is ever sent to the browser except
// whether they're in, and their title.
//
// Environment variables (set in Vercel, never in git):
//   FIREBASE_SERVICE_ACCOUNT_B64  the Firebase service-account JSON, base64-encoded (one line, safe to paste)
//   FIREBASE_SERVICE_ACCOUNT  or the raw JSON as one string (fallback)
//   STRIPE_READ_KEY           a restricted Stripe key: read on Customers and Subscriptions only
//   COMMUNITY_MODS            "email|Title,email|" moderators; a blank title means no badge, e.g. "a@x.com|,b@y.com|Deputy Investigator"
//   COMMUNITY_MODS_MORE       same format, for adding more moderators later without touching the first list
//   COMMUNITY_EXTRA_MEMBERS   optional, "email,email" for members Stripe can't see (e.g. prepaid)

const admin = require('firebase-admin');

const EMAIL_RE = /^[^@\s'"\\]+@[^@\s'"\\]+\.[^@\s'"\\]+$/;
const ACTIVE = ['active', 'trialing'];

function list(name) {
  return (process.env[name] || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function modsMap() {
  const out = {};
  // COMMUNITY_MODS_MORE lets you add a moderator without retyping the first list
  for (const entry of [...list('COMMUNITY_MODS'), ...list('COMMUNITY_MODS_MORE')]) {
    const [email, title] = entry.split('|');
    // "email|Title" shows that title; "email|" (or just "email") is a moderator with no badge
    if (email) out[email.trim().toLowerCase()] = (title || '').trim();
  }
  return out;
}

async function stripeGet(path) {
  const r = await fetch('https://api.stripe.com' + path, {
    headers: { Authorization: 'Bearer ' + process.env.STRIPE_READ_KEY },
  });
  if (!r.ok) throw new Error('Stripe ' + r.status);
  return r.json();
}

// true when this email belongs to a customer with an active (or trialing) subscription
async function hasActiveMembership(email) {
  const query = encodeURIComponent("email:'" + email + "'");
  const customers = await stripeGet('/v1/customers/search?limit=10&query=' + query);
  for (const c of customers.data || []) {
    const subs = await stripeGet('/v1/subscriptions?status=all&limit=20&customer=' + encodeURIComponent(c.id));
    if ((subs.data || []).some((s) => ACTIVE.includes(s.status))) return true;
  }
  return false;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!(process.env.FIREBASE_SERVICE_ACCOUNT_B64 || process.env.FIREBASE_SERVICE_ACCOUNT) || !process.env.STRIPE_READ_KEY) {
    return res.status(503).json({ error: 'not-configured' });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  try {
    if (!admin.apps.length) {
      // say which part is wrong, never what the value is
      let account;
      try {
        // the one-line base64 form survives copy and paste; the raw JSON form is the fallback
        const raw = process.env.FIREBASE_SERVICE_ACCOUNT_B64
          ? Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_B64.trim(), 'base64').toString('utf8')
          : process.env.FIREBASE_SERVICE_ACCOUNT;
        account = JSON.parse(raw);
      }
      catch (_) { return res.status(500).json({ error: 'service-account-not-json' }); }
      if (!account || !account.project_id || !account.client_email || !account.private_key) {
        return res.status(500).json({ error: 'service-account-missing-fields' });
      }
      // some stores turn the key's line breaks into a backslash and an n; turn them back
      account.private_key = String(account.private_key).replace(/\\n/g, '\n');
      try { admin.initializeApp({ credential: admin.credential.cert(account) }); }
      catch (e) {
        // describe the key's shape and Firebase's complaint; never the key itself
        const k = String(account.private_key);
        return res.status(500).json({ error: 'service-account-rejected',
          why: String(e && e.message).slice(0, 160),
          startsOk: k.startsWith('-----BEGIN PRIVATE KEY-----'), endsOk: k.trim().endsWith('-----END PRIVATE KEY-----'),
          lines: k.split('\n').length, length: k.length });
      }
    }
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'no-token' });

    const decoded = await admin.auth().verifyIdToken(token);
    const email = (decoded.email || '').toLowerCase();
    if (!decoded.email_verified || !EMAIL_RE.test(email)) return res.status(403).json({ error: 'unverified-email' });

    const mods = modsMap();
    const isMod = Object.prototype.hasOwnProperty.call(mods, email);
    const extra = list('COMMUNITY_EXTRA_MEMBERS').map((e) => e.toLowerCase());
    const member = isMod || extra.includes(email) || (await hasActiveMembership(email));

    const claims = member ? { member: true, mod: isMod, title: isMod ? mods[email] : '' } : { member: false, mod: false, title: '' };
    await admin.auth().setCustomUserClaims(decoded.uid, claims);

    if (!member) return res.status(403).json({ error: 'not-a-member' });
    return res.status(200).json({ member: true, mod: isMod, title: claims.title });
  } catch (err) {
    console.error('claim-member', err && err.message);
    return res.status(500).json({ error: 'server-error' });
  }
};
