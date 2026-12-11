// Sign-in page logic (user management, D21). Served from the owner's subdomain, NOT from Apps Script.
// Flow: Google button -> ID token -> fetch POST to /exec (action=signin) -> signed session ->
// kept in localStorage -> form POST of the session to /exec (action=open) in the whole tab.
// Tokens and sessions never go into a URL. Pure functions first (tested by test_signin.js in Node);
// the browser glue at the bottom runs only when there is a window.
// Top-level `var` / function declarations on purpose: the Node test reads them from the vm context.

var STORAGE_KEY = 'ep_session';
var RENEW_MARGIN_SEC = 3600;   // less than an hour left -> let Google sign in again (silently) for a fresh one
var GSI_SRC = 'https://accounts.google.com/gsi/client';
var EXEC_URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;

/* ===================== pure functions ===================== */

function checkConfig(cfg) {
  if (!cfg || !cfg.clientId || typeof cfg.execUrl !== 'string' || !EXEC_URL_RE.test(cfg.execUrl)) {
    throw new Error('הגדרות דף הכניסה חסרות או שגויות (publish_signin.py)');
  }
  return cfg;
}

/** The fetch to /exec: text/plain so the browser sends it without a preflight; the token only in the body */
function signinRequest(cfg, credential) {
  return {
    url: cfg.execUrl,
    options: {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'signin', credential: credential })
    }
  };
}

function parseSigninResponse(text) {
  var invalid = 'תשובה לא תקינה מהשרת';
  var r;
  try { r = JSON.parse(text); } catch (e) { throw new Error(invalid); }
  if (!r || typeof r !== 'object') throw new Error(invalid);
  if (r.ok !== true) throw new Error(r.error || 'הכניסה נכשלה');
  if (!r.email || !r.session || typeof r.exp !== 'number') throw new Error(invalid);
  return { email: r.email, session: r.session, exp: r.exp };
}

function readStored(storage) {
  try {
    var v = JSON.parse(storage.getItem(STORAGE_KEY));
    if (!v || typeof v.session !== 'string' || !v.session || typeof v.exp !== 'number' || typeof v.email !== 'string') {
      return null;
    }
    return { email: v.email, session: v.session, exp: v.exp };
  } catch (e) {
    return null;
  }
}

function saveStored(storage, r) {
  storage.setItem(STORAGE_KEY, JSON.stringify({ email: r.email, session: r.session, exp: r.exp }));
}

function clearStored(storage) {
  try { storage.removeItem(STORAGE_KEY); } catch (e) { /* storage blocked: nothing to clear */ }
}

function sessionUsable(stored, nowSec) {
  return Boolean(stored && typeof stored.session === 'string' && stored.session &&
    Number(stored.exp) - nowSec > RENEW_MARGIN_SEC);
}

/** The form that opens the app: POST to /exec in the whole tab. The caller submits it. */
function openForm(doc, cfg, session) {
  var f = doc.createElement('form');
  f.method = 'POST';
  f.action = cfg.execUrl;
  f.target = '_top';
  [['action', 'open'], ['session', session]].forEach(function (kv) {
    var input = doc.createElement('input');
    input.type = 'hidden';
    input.name = kv[0];
    input.value = kv[1];
    f.appendChild(input);
  });
  doc.body.appendChild(f);
  return f;
}

/* ===================== browser glue ===================== */

function main(win) {
  var doc = win.document;
  var say = function (msg, kind) {
    var s = doc.getElementById('status');
    s.textContent = msg || '';
    s.className = 'status ' + (kind || '');
  };
  var cfg = win.SIGNIN_CONFIG;
  try { checkConfig(cfg); } catch (e) { say(e.message, 'err'); return; }

  var storage;
  try { storage = win.localStorage; } catch (e) { storage = null; }
  var store = storage || { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} };
  var nowSec = function () { return Math.floor(Date.now() / 1000); };
  var signout = /[?&]signout\b/.test(win.location.search);
  var openApp = function (session) {
    say('פותח את האפליקציה…');
    openForm(doc, cfg, session).submit();
  };

  if (signout) {
    clearStored(store);
  } else {
    var stored = readStored(store);
    if (sessionUsable(stored, nowSec())) {
      say('מחובר בתור ' + stored.email, 'ok');
      openApp(stored.session);
      return;
    }
  }

  var onCredential = function (resp) {
    say('מאמת את הכניסה…');
    var req = signinRequest(cfg, resp.credential);
    fetch(req.url, req.options)
      .then(function (r) { return r.text(); })
      .then(function (text) {
        var s = parseSigninResponse(text);
        saveStored(store, s);
        say('מחובר בתור ' + s.email, 'ok');
        openApp(s.session);
      })
      .catch(function (e) { say('הכניסה נכשלה: ' + (e && e.message ? e.message : e), 'err'); });
  };

  var gsi = doc.createElement('script');
  gsi.src = GSI_SRC;
  gsi.async = true;
  gsi.onerror = function () { say('לא הצלחנו לטעון את Google. נסו לרענן.', 'err'); };
  gsi.onload = function () {
    try {
      if (signout) google.accounts.id.disableAutoSelect();
      google.accounts.id.initialize({ client_id: cfg.clientId, callback: onCredential, auto_select: true });
      var slot = doc.getElementById('gsiButton');
      google.accounts.id.renderButton(slot, { locale: 'he', theme: 'filled_blue', size: 'large', text: 'signin_with' });
      if (!signout) google.accounts.id.prompt();
      say(signout ? 'התנתקת. אפשר להתחבר שוב.' : '');
    } catch (e) {
      say('שגיאה בהפעלת Google: ' + (e && e.message ? e.message : e), 'err');
    }
  };
  doc.head.appendChild(gsi);
}

if (typeof window !== 'undefined' && window.document) main(window);
