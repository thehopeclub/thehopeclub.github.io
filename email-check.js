// "Is this right?" step between a sign-up form and checkout (preorder.html and the case pop-up on index.html).
// Shows the typed email back in large type and catches common domain slips (gmial.com, yahoo.con).
// It helps people see a typo. It cannot prove the mailbox exists: only a delivered email does that.
//
//   emailCheck(form, input, go)   go(email) runs once, only after the person says yes. It saves and redirects.
(function () {
  var COMMON = ['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com', 'comcast.net'];
  // real mail services that look like a slip of a common one
  var REAL = ['mail.com', 'ymail.com', 'email.com', 'aol.com'];

  // how many slips apart two words are (a swap of two neighbors counts as one)
  function slips(a, b) {
    var d = [], i, j;
    for (i = 0; i <= a.length; i++) { d[i] = [i]; }
    for (j = 0; j <= b.length; j++) { d[0][j] = j; }
    for (i = 1; i <= a.length; i++) {
      for (j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
    return d[a.length][b.length];
  }

  // the corrected email, or '' when the domain looks fine
  function suggest(email) {
    var at = email.lastIndexOf('@'), typed = email.slice(at + 1).toLowerCase();
    if (COMMON.indexOf(typed) > -1 || REAL.indexOf(typed) > -1) return '';
    var domain = typed.replace(/\.+/g, '.').replace(/\.$/, '').replace(/\.(con|cmo|ocm|comm|vom|xom|cim|cpm)$/, '.com');
    for (var i = 0; i < COMMON.length; i++) {
      if (slips(domain, COMMON[i]) <= 1) { domain = COMMON[i]; break; }
    }
    return domain === typed ? '' : email.slice(0, at + 1) + domain;
  }

  var css = document.createElement('style');
  css.textContent =
    '.echeck{border:1px solid var(--ink);background:#fff;padding:1.3rem 1.1rem;text-align:center;font-family:var(--font-type);color:var(--ink);outline:0}' +
    '.echeck p{margin:0;font-size:1rem;line-height:1.5;color:var(--ink-soft)}' +
    '.echeck .echeck-h{font-size:1.25rem;line-height:1.2;text-transform:uppercase;letter-spacing:.02em;color:var(--ink)}' +
    '.echeck .echeck-mail{margin:.9rem 0;font-size:1.55rem;line-height:1.3;color:var(--ink);overflow-wrap:anywhere}' +
    '.echeck .echeck-typed{margin-bottom:.9rem;overflow-wrap:anywhere}' +
    '.echeck-btns{display:grid;gap:.6rem;margin-top:1.1rem}' +
    '.echeck-btns button{width:100%;min-height:3.25rem;padding:.7em 1em;font-family:inherit;font-size:1rem;letter-spacing:.06em;text-transform:uppercase;cursor:pointer;border:1px solid var(--ink);border-radius:0;background:#fff;color:var(--ink)}' +
    '.echeck-btns button:first-child{background:var(--ink);color:#fff}' +
    '.echeck-btns button:focus-visible{outline:2px solid var(--ink);outline-offset:3px}' +
    '.echeck-btns button:disabled{opacity:.55;cursor:default}';
  document.head.appendChild(css);

  function el(tag, cls, text) { var n = document.createElement(tag); n.className = cls; n.textContent = text || ''; return n; }

  window.emailCheck = function (form, input, go) {
    if (form.style.display === 'none') return; // already asking
    var email = input.value.trim(), better = suggest(email), shownAt = Date.now(), done = false;
    var box = el('div', 'echeck'), btns = el('div', 'echeck-btns'), big = el('p', 'echeck-mail');
    box.tabIndex = -1;
    box.setAttribute('role', 'group');
    box.setAttribute('aria-labelledby', 'echeckH');
    box.setAttribute('aria-describedby', 'echeckD');
    var head = el('p', 'echeck-h', better ? 'Did you mean this?' : 'Is this right?'), about = el('div', '');
    head.id = 'echeckH'; about.id = 'echeckD';
    // let a long address break at the @ first
    var show = better || email, at = show.lastIndexOf('@');
    big.append(show.slice(0, at), document.createElement('wbr'), show.slice(at));
    about.append(big);
    if (better) about.append(el('p', 'echeck-typed', 'You typed ' + email));
    about.append(el('p', '', 'Your welcome email goes here. Check every letter and number.'));

    function close() { box.remove(); form.style.display = ''; }
    function yes(value, btn) {
      // the second tap of a double tap lands where Yes just appeared, so the first moment does not count
      if (done || Date.now() - shownAt < 600) return;
      done = true;
      input.value = value;
      btns.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
      btn.textContent = 'One moment\u2026';
      // the form comes back after a few seconds, for anyone who returns from checkout
      Promise.resolve(go(value)).finally(function () { setTimeout(close, 4000); });
    }
    function add(label, act) {
      var b = el('button', '', label); b.type = 'button';
      b.addEventListener('click', function () { act(b); });
      btns.append(b);
    }
    add(better ? 'Yes, use this' : 'Yes', function (b) { yes(show, b); });
    add('Fix it', function () {
      if (done) return;
      close(); input.focus();
      try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {} // email fields refuse this in some browsers
    });
    if (better) add('No, keep what I typed', function (b) { yes(email, b); });

    box.append(head, about, btns);
    form.style.display = 'none';
    form.after(box);
    box.focus({ preventScroll: true });
    box.scrollIntoView({ block: 'center' });
  };
  window.emailCheck.suggest = suggest;
})();
