// Personal links: mysteryofjesusmailclub.com/?i=CODE. Each code belongs to one person we messaged.
// Who a code belongs to is never on this site: that list lives on Fiona's laptop.
//   invite.code            the code this visitor came in with (kept for 90 days on their device), or ''
//   invite.tag(attribution) adds it to a sign-up
//   invite.checkout(url)    adds it to the Stripe link, so the payment carries it too
// Everything fails quietly: a broken or missing code never gets in the way of joining.
(function () {
  var KEY = 'mojInvite', DAYS = 90, A = '23456789bcdfghjkmnpqrstvwxyz';
  function ok(c) {
    if (!/^[2-9bcdfghjkmnpqrstvwxyz]{6}$/.test(c)) return false;
    for (var s = 0, i = 0; i < 5; i++) s += (i + 1) * A.indexOf(c[i]);
    return A[s % A.length] === c[5];
  }
  var code = '', fresh = (new URLSearchParams(location.search).get('i') || '').toLowerCase();
  if (ok(fresh)) {
    code = fresh;
    try { localStorage.setItem(KEY, JSON.stringify({ c: code, t: Date.now() })); } catch (_) {}
    // one open per visit, not one per refresh
    var seen = false;
    try { seen = sessionStorage.getItem(KEY) === code; sessionStorage.setItem(KEY, code); } catch (_) {}
    if (!seen) {
      try { fetch('/api/visit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true, body: JSON.stringify({ code: code }) }).catch(function () {}); } catch (_) {}
    }
  } else {
    try {
      var kept = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (kept && ok(kept.c) && Date.now() - kept.t < DAYS * 864e5) code = kept.c;
    } catch (_) {}
  }
  window.invite = {
    code: code,
    tag: function (a) {
      if (code) { a.utmSource = 'tiktok'; a.utmMedium = 'dm'; a.utmCampaign = code; }
      return a;
    },
    checkout: function (url) { return code ? url + (url.indexOf('?') > -1 ? '&' : '?') + 'client_reference_id=tt-' + code : url; }
  };
})();
