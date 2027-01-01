// Sends the welcome email by itself when someone joins The Mystery of Jesus Mail Club.
// Stripe calls this when a checkout for a membership finishes (paid, or free with a 100% code).
//
// Environment variables (set in Vercel, never in git):
//   STRIPE_WEBHOOK_SECRET   the signing secret Stripe shows for this webhook (starts with whsec_)
//   ZOHO_SMTP_USER          hello@mysteryofjesusmailclub.com
//   ZOHO_SMTP_PASS          a Zoho "app password" for that address (not the normal password)
//   STRIPE_READ_KEY         already set for the community (read-only; used to check which price they joined)
//   FIREBASE_SERVICE_ACCOUNT_B64   already set (used to remember who has been emailed, so nobody gets it twice)
//   WELCOME_COPY_TO         optional: where a copy of each welcome email goes (default: the sender address)
//   WELCOME_PRICE_IDS       optional, comma list of Stripe price ids that get the email (default: the $10 membership)
//   WELCOME_TEST_TO         optional, for testing: every email goes to this address instead, marked [TEST], and nothing is remembered

const crypto = require('crypto');
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');

// The one case that takes new members past the 21st, until Fiona says the envelopes are sent.
// hope-club-os tools/stripe/mailer_sent.py fills in "sent" when she does. Don't edit it by hand.
const OPEN_CASE = require('./_open-case.json');

const DEFAULT_PRICE = 'price_1UjM4fQHf0sIlNuJ6IQLxz9u'; // $10 a month
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function readRaw(req) {
  return new Promise((resolve, reject) => {
    if (Buffer.isBuffer(req.body)) return resolve(req.body);
    if (typeof req.body === 'string') return resolve(Buffer.from(req.body));
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Stripe signs each call; check the signature so only Stripe can trigger an email
function validSignature(raw, header, secret) {
  if (!header || !secret) return false;
  const parts = {};
  header.split(',').forEach((p) => { const i = p.indexOf('='); if (i > 0) (parts[p.slice(0, i)] = parts[p.slice(0, i)] || []).push(p.slice(i + 1)); });
  const t = (parts.t || [])[0];
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 600) return false;
  const expected = crypto.createHmac('sha256', secret).update(t + '.' + raw.toString('utf8')).digest('hex');
  return (parts.v1 || []).some((v) => v.length === expected.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(expected)));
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

// joined by the 21st (11:59 PM Eastern) = next month's case file; after the 21st = the month after next.
// A case held open takes them instead, if they joined before it was sent (and before the next case's own cutoff).
function firstCaseMonth(createdSec, open = OPEN_CASE) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(new Date(createdSec * 1000));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const regular = get('year') * 12 + get('month') - 1 + (get('day') <= 21 ? 1 : 2); // months since year 0
  if (open && open.case) {
    const [y, m] = open.case.split('-').map(Number);
    const held = y * 12 + m - 1;
    if (regular === held + 1 && (!open.sent || createdSec * 1000 <= Date.parse(open.sent))) return MONTHS[held % 12];
  }
  return MONTHS[regular % 12];
}

function firstName(full) {
  let f = String(full || '').trim().split(/\s+/)[0] || '';
  if (f && (f === f.toLowerCase() || f === f.toUpperCase())) f = f.charAt(0).toUpperCase() + f.slice(1).toLowerCase();
  return f.slice(0, 40);
}

function welcomeText(name, month) {
  return `Hi ${name || 'there'},

Welcome to The Mystery of Jesus Mail Club! I'm squealing with excitement to have you here!

Your first case file will arrive in the mail during the first week of ${month}, with your welcome letter tucked inside. A new case file will come each month after that.

Your private investigator community is open now:
1. Go to mysteryofjesusmailclub.com/community.html
2. Type the email you joined with.
3. Tap "Forgot your password?" and choose a password from the email we send.

Take some time to look around and get familiar with the different rooms. Start in the Roll Call room and say hello. Tell us your first name and what brought you here. There are other members in there already, and there are three moderators. If you have any questions, we'll be happy to answer them.

A quick heads up: I'll be updating the community as we go, so things will change from time to time.

Questions? Just reply to this email.

Xo,
Fiona
Founder | The Mystery of Jesus Mail Club
`;
}

async function stripeGet(path) {
  const r = await fetch('https://api.stripe.com' + path, { headers: { Authorization: 'Bearer ' + process.env.STRIPE_READ_KEY } });
  if (!r.ok) throw new Error('Stripe ' + r.status);
  return r.json();
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !process.env.ZOHO_SMTP_USER || !process.env.ZOHO_SMTP_PASS || !process.env.STRIPE_READ_KEY) return res.status(503).json({ error: 'not-configured' });

  let raw;
  try { raw = await readRaw(req); } catch (_) { return res.status(400).json({ error: 'unreadable' }); }
  if (!validSignature(raw, req.headers['stripe-signature'], secret)) return res.status(400).json({ error: 'bad-signature' });

  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch (_) { return res.status(400).json({ error: 'bad-json' }); }
  if (event.type !== 'checkout.session.completed') return res.status(200).json({ ok: true, skipped: 'other-event' });

  const s = (event.data && event.data.object) || {};
  if (s.mode !== 'subscription' || !['paid', 'no_payment_required'].includes(s.payment_status)) return res.status(200).json({ ok: true, skipped: 'not-a-paid-membership' });
  const details = s.customer_details || {};
  const email = String(details.email || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !s.subscription) return res.status(200).json({ ok: true, skipped: 'no-email' });

  const testTo = (process.env.WELCOME_TEST_TO || '').trim();
  try {
    // only members of this club (the $10 price), never the other club's prices
    const sub = await stripeGet('/v1/subscriptions/' + encodeURIComponent(s.subscription));
    const wanted = (process.env.WELCOME_PRICE_IDS || DEFAULT_PRICE).split(',').map((x) => x.trim()).filter(Boolean);
    const ids = (sub.items && sub.items.data || []).map((i) => i.price && i.price.id);
    if (!ids.some((id) => wanted.includes(id))) return res.status(200).json({ ok: true, skipped: 'other-club' });

    // never email the same person twice for the same membership
    let ref = null;
    if (!testTo) {
      initFirebase();
      ref = admin.firestore().collection('welcome_sent').doc(String(s.subscription));
      const prior = await ref.get();
      if (prior.exists && prior.data().status === 'sent') return res.status(200).json({ ok: true, skipped: 'already-sent' });
      await ref.set({ status: 'sending', at: admin.firestore.FieldValue.serverTimestamp() });
    }

    const name = firstName(details.name);
    const month = firstCaseMonth(sub.created || s.created || Math.floor(Date.now() / 1000));
    const from = String(process.env.ZOHO_SMTP_USER).trim();
    const transport = nodemailer.createTransport({ host: 'smtp.zoho.com', port: 465, secure: true, auth: { user: from, pass: String(process.env.ZOHO_SMTP_PASS).replace(/\s+/g, '') } });
    try {
      await transport.sendMail({
        from: '"Fiona" <' + from + '>',
        to: testTo || email,
        bcc: testTo ? undefined : (process.env.WELCOME_COPY_TO || from),
        replyTo: from,
        subject: (testTo ? '[TEST] ' : '') + 'Welcome to The Mystery of Jesus Mail Club' + (name ? ', ' + name : ''),
        text: welcomeText(name, month),
      });
    } catch (err) {
      if (ref) await ref.delete().catch(() => {});
      throw err;
    }
    if (ref) await ref.set({ status: 'sent', at: admin.firestore.FieldValue.serverTimestamp() });
    return res.status(200).json({ ok: true, sent: true });
  } catch (err) {
    console.error('stripe-welcome', event.id, err && err.message);
    return res.status(500).json({ error: 'server-error' }); // Stripe will try again later
  }
};

// Stripe's signature is checked against the exact bytes it sent, so don't let Vercel re-parse the body
module.exports.config = { api: { bodyParser: false } };
module.exports.firstCaseMonth = firstCaseMonth; // for checks
