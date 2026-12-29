// Cycle store: storage adapter, session, shared-row cache, private tier, outbox
// and Supabase sync (plain fetch against PostgREST + GoTrue, no supabase-js).
//
// Two storage backends, chosen ONCE at boot: the native `cycle` bridge when the
// iOS shell injected it (native data survives app updates; file-origin web
// storage does not), otherwise localStorage with no-op notifications (dev + tests).
var CycleStore = (function () {
  'use strict';
  var C = CycleCore;
  var cfg = window.CYCLE_CONFIG;
  if (!cfg || !cfg.supabaseUrl || !cfg.supabaseAnonKey) throw new Error('config.js missing or incomplete: window.CYCLE_CONFIG needs supabaseUrl + supabaseAnonKey');

  // ---- storage adapter --------------------------------------------------
  var hasNative = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.cycle);
  var calls = {}, callSeq = 0;
  var hotBlobs = {};
  // Native replies arrive on this global; ids pair them with their promise.
  // Logged here rather than thrown: a throw from native-evaluated script reaches window 'error' only as "Script error.".
  window.__cycleReply = function (id, result, error) {
    var p = calls[id]; delete calls[id];
    if (!p) { console.error('cycle bridge reply for unknown call ' + id); logErr('bridge', new Error('reply for unknown call ' + id)); return; }
    if (error) p.reject(new Error(error)); else p.resolve(result);
  };
  function bridge(cmd, args) {
    return new Promise(function (resolve, reject) {
      var id = ++callSeq; calls[id] = { resolve: resolve, reject: reject };
      window.webkit.messageHandlers.cycle.postMessage({ id: id, cmd: cmd, args: args || {} });
    });
  }
  var LS = 'cycle:';
  var kv = hasNative ? {
    get: function (k) { return bridge('store.get', { key: k }); },
    set: function (k, v) { return bridge('store.set', { key: k, value: v }); },
    keys: function (p) { return bridge('store.keys', { prefix: p }); }
  } : {
    get: function (k) { return Promise.resolve(localStorage.getItem(LS + k)); },
    set: function (k, v) { if (v === null) localStorage.removeItem(LS + k); else localStorage.setItem(LS + k, v); return Promise.resolve(); },
    keys: function (p) { return Promise.resolve(Object.keys(localStorage).filter(function (k) { return k.indexOf(LS + p) === 0; }).map(function (k) { return k.slice(LS.length); })); }
  };
  var native = {
    // Tells the shell the page can take calls. CycleBridge holds the push token, notification taps, foreground and
    // speech callbacks until this arrives, so without it the box never learns this phone's push token.
    ready: function () { return hasNative ? bridge('ready') : Promise.resolve(); },
    permission: function () { return hasNative ? bridge('notify.permission') : Promise.resolve(false); },
    schedule: function (o) { return hasNative ? bridge('notify.schedule', o) : Promise.resolve(); },
    cancel: function (id) { return hasNative ? bridge('notify.cancel', { id: id }) : Promise.resolve(); },
    // 'granted' | 'denied' | 'notDetermined' without prompting; the browser has no notifications ('unsupported').
    status: function () { return hasNative ? bridge('notify.status') : Promise.resolve('unsupported'); },
    // Opens this app's page in iOS Settings.
    openSettings: function () { return hasNative ? bridge('app.openSettings') : Promise.resolve(); },
    // {shell, native}: this build's CycleShellVersion and CycleNativeVersion (Info.plist). Old apps reject it.
    appInfo: function () { return bridge('app.info'); },
    // Opens an https url in Safari (the install page).
    openURL: function (url) { return bridge('app.openURL', { url: url }); },
    haptic: function (kind) { return hasNative ? bridge('haptic', { kind: kind }) : Promise.resolve(); },
    // Presents the iOS share sheet with `text` as a file; resolves true once presented.
    share: function (o) { return bridge('share', o); },
    // Clipboard / share sheet for plain text (the invite code); the browser falls back to its own APIs.
    copy: function (text) { return hasNative ? bridge('clipboard.set', { text: text }) : navigator.clipboard.writeText(text); },
    shareText: function (text) {
      if (hasNative) return bridge('share.text', { text: text });
      if (!navigator.share) throw new Error('Share unavailable');
      return navigator.share({ text: text });
    },
    // Face ID app lock flag (native only; the browser has no lock).
    // Voice input: start resolves once recording runs (rejects 'Mic off' when denied). stop resolves the clip as {audio: base64, mime}
    // (null when nothing was recorded) for St.transcribe to upload; cancel discards it. cycleNative.speechSilence fires while recording.
    speechStart: function () { recLive = true; return bridge('speech.start').catch(function (e) { recLive = false; throw e; }); },
    speechStop: function () { return bridge('speech.stop'); },
    speechCancel: function () { return bridge('speech.cancel').finally(function () { recLive = false; }); },
    // Shell 4+: speech.stop also returns the clip's id and the shell keeps the file until speechAck(id) deletes it;
    // speechOrphans lists kept clips nobody acked, as [{id, audio, mime}]. Old shells reject both.
    speechAck: function (id) { return bridge('speech.ack', { id: id }); },
    speechOrphans: function () { return bridge('speech.orphans'); },
    // Shell 6+: ack and cancel keep the audio for 30 days. speechKept lists it (newest first, no audio), speechKeptRead returns one.
    speechKept: function () { return bridge('speech.kept'); },
    speechKeptRead: function (id) { return bridge('speech.keptRead', { id: id }); },
    lockGet: function () { return hasNative ? bridge('lock.get') : Promise.resolve(false); },
    lockSet: function (on) { return hasNative ? bridge('lock.set', { on: on }) : Promise.resolve(); }
  };
  // True when the box's install page carries a newer native build than the installed one. Web-only changes never
  // move `native`. Offline, a failed fetch, no bridge or an app too old for app.info all read as "no update".
  async function nativeUpdateAvailable() {
    if (!hasNative || !cfg.boxUrl) return false;
    try {
      var info = await bridge('app.info');
      var r = await fetch(cfg.boxUrl + '/app/manifest.json', { cache: 'no-store' });
      if (!r.ok) return false;
      var m = await r.json();
      return info && +info.native > 0 && m && +m.native > +info.native ? +m.native : false;
    } catch (e) { return false; }
  }
  // True when this install can no longer work: the box's live /app/config.js points at another Supabase project than the one baked
  // into this build, or shell.json's minNative is above the installed native build while the published build already meets it
  // (never lock everyone out). Each fetch is independent and any failure just skips its rule, so offline never blocks.
  async function updateRequired() {
    if (!hasNative || !cfg.boxUrl) return false;
    function get(path, text) { return fetch(cfg.boxUrl + path, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error(path); return text ? r.text() : r.json(); }).catch(function () { return null; }); }
    var res = await Promise.all([get('/app/config.js', true), get('/app/shell.json'), get('/app/manifest.json'), bridge('app.info').catch(function () { return null; })]);
    var box = null;
    if (res[0]) { try { box = JSON.parse(res[0].slice(res[0].indexOf('{'), res[0].lastIndexOf('}') + 1)); } catch (e) { box = null; } }
    if (box && typeof box.supabaseUrl === 'string' && box.supabaseUrl && box.supabaseUrl !== cfg.supabaseUrl) return true;
    var min = res[1] && +res[1].minNative, have = res[3] ? +res[3].native || 0 : 0;
    return !!(min > 0 && res[2] && +res[2].native >= min && have > 0 && have < min);
  }
  // The install url is behind sign-in, so it is fetched while signed in and kept in kv (which survives signOut) for a logged-out phone.
  async function cacheInstallUrl() {
    var go = function () { return fetch(cfg.boxUrl + '/install', { headers: { Authorization: 'Bearer ' + S.session.access_token } }); };
    var used = S.session.access_token, r = await go();
    // Tapped right after opening, the token may be expired and not yet refreshed: refresh once and retry, as apiRaw does.
    if (r.status === 401) { if (S.session.access_token === used) await forceRefresh(); r = await go(); }
    if (!r.ok) throw new Error('Install page unavailable');
    var url = (await r.json()).url;
    await kv.set('installUrl', url);
    return url;
  }
  // Opens the install page from the box when signed in, else from the cached url.
  async function openInstall() {
    var url = S.session ? await cacheInstallUrl() : await kv.get('installUrl');
    if (!url) throw new Error('Install page unavailable');
    return native.openURL(url);
  }
  // Keychain-held credentials for silent re-login when GoTrue rejects the refresh token.
  var creds = {
    set: function (email, password) { return hasNative ? bridge('creds.set', { email: email, password: password }) : Promise.resolve(); },
    get: function () { return hasNative ? bridge('creds.get') : Promise.resolve(null); },
    clear: function () { return hasNative ? bridge('creds.clear') : Promise.resolve(); }
  };

  // ---- state ---------------------------------------------------------------
  var SHARED = ['items', 'todos', 'todo_events', 'fight_markers', 'rewards', 'redemptions', 'nudges', 'nudge_sends', 'nudge_replies', 'nudge_awards', 'fight_notes', 'fight_vents', 'challenges', 'challenge_breaks', 'challenge_days', 'challenge_day_marks', 'todo_comments', 'todo_nudges', 'todo_nudge_opens', 'challenge_nudges', 'fight_ratings', 'talkthrough_events'];
  // Pull strategy per table: cursor column, or null = re-pull everything each sync.
  // fight_vents MUST be re-pulled whole too: RLS hides a vent from the partner until its visible_at, whose updated_at is old by then.
  // nudge_sends MUST be re-pulled whole: the recipient's RLS hides a send until deliver_at, and when it
  // becomes visible its updated_at is old (it was stamped at insert), so an updated_at cursor would skip it forever.
  var CURSOR = { items: 'updated_at', todos: 'updated_at', rewards: 'updated_at', redemptions: 'updated_at', todo_events: 'updated_at', fight_markers: 'updated_at', fight_vents: null, talkthrough_events: null, nudges: 'updated_at', nudge_sends: null, nudge_replies: 'updated_at', nudge_awards: 'updated_at', fight_notes: 'updated_at', challenges: 'updated_at', challenge_breaks: 'updated_at', challenge_days: 'updated_at', challenge_day_marks: 'updated_at', todo_comments: 'updated_at', todo_nudges: 'updated_at', todo_nudge_opens: 'updated_at', challenge_nudges: 'updated_at', fight_ratings: 'updated_at' };
  // fight_markers is cursored (its texts/summaries are ~700 KB, so a whole pull every 5 s burned the egress quota). A hard delete
  // bumps no cursor, so ID_PASS tables also get an id-only pull each sync and local rows missing from it are dropped.
  var ID_PASS = { fight_markers: 1 };
  // talkthrough_events MUST be re-pulled whole as well: RLS hides a partner's side / own-up text until I finish that step myself,
  // so a row turns visible long after it was written and an updated_at cursor would skip it forever (same reason as fight_vents).
  // Append-only table, so it has no updated_at anyway.
  // Sort column for tables with no cursor (the default is `at`).
  var ORDER = { nudge_sends: 'created_at', fight_vents: 'created_at', talkthrough_events: 'created_at' };
  var S = { session: null, couple: null, members: [], rows: {}, cursors: {}, outbox: [], done: [], priv: null, syncError: null, syncing: false,
    // Writes the server permanently refused, kept whole (never deleted automatically) so the person can read and export the text.
    deadLetters: [], errLog: [], persistError: null, loaded: false, pushFails: 0, pushNextAt: 0, pushErr: null };
  SHARED.forEach(function (t) { S.rows[t] = {}; });
  var listeners = [];
  function emit() { listeners.forEach(function (f) { f(); }); }
  function on(f) { listeners.push(f); }
  function nowIso() { return new Date().toISOString(); }
  function uuid() { return crypto.randomUUID(); }

  function me() { return S.session && S.session.user.id; }
  function partner() { return S.members.filter(function (m) { return m.user_id !== me(); })[0] || null; }
  function myMember() { return S.members.filter(function (m) { return m.user_id === me(); })[0] || null; }
  function list(t) { return Object.keys(S.rows[t]).map(function (k) { return S.rows[t][k]; }); }
  function get(t, id) { return S.rows[t][id]; }

  // ---- persistence ---------------------------------------------------------
  var persistTimer = 0;
  function persist() {
    clearTimeout(persistTimer);
    // persistNow already reported its failure (S.persistError + error bar); the catch only stops a second, unhandled rejection.
    persistTimer = setTimeout(function () { persistNow().catch(function () {}); }, 50);
  }
  // Writes everything that must survive a kill. A failed write is never silent: it sets S.persistError (shown in the
  // error bar) and still rejects so an awaiting caller (sign-out, token refresh) stops too.
  // S.loaded guards the shared/priv writes: if loadUserData failed half way, S holds empty rows, and writing them would
  // overwrite the person's real data with nothing.
  // A session another page stored is adopted when it is newer (same user, later expires_at) than the one in memory.
  // Load-bearing in persistNow: without it a stale tab's next persist wrote its spent token back over the other tab's
  // fresh one, and both then hit refresh_token_already_used. Returns true when it swapped the session.
  // `spent` holds the refresh tokens this page already sent to GoTrue. Load-bearing: expires_at alone is not a safe order
  // (a session whose expires_at is far out, then a forced refresh after a 401, made persistNow adopt the spent session
  // straight back over the fresh one; cycle-send-fixes caught it).
  var spent = {};
  async function adoptStoredSession() {
    if (!S.session) return false;
    var stored = JSON.parse((await kv.get('session')) || 'null');
    if (!stored || stored.user.id !== S.session.user.id || spent[stored.refresh_token] || stored.refresh_token === S.session.refresh_token ||
        !(stored.expires_at > S.session.expires_at)) return false;
    S.session = stored;
    return true;
  }
  async function persistNow() {
    clearTimeout(persistTimer);
    try {
      var uid = me();
      // Read side by side: a page being killed gets no extra bridge round trip before its write.
      var stored = (await Promise.all([adoptStoredSession(), uid && S.loaded ? kv.get('shared.' + uid) : null]))[1];
      var jobs = [kv.set('session', JSON.stringify(S.session)), kv.set('lastUid', uid)];
      if (uid && S.loaded) {
        if (stored) mergeStored(JSON.parse(stored));
        jobs.push(kv.set('shared.' + uid, JSON.stringify({ couple: S.couple, members: S.members, rows: S.rows, cursors: S.cursors, outbox: S.outbox, done: S.done, deadLetters: S.deadLetters })));
        if (S.priv) jobs.push(kv.set('priv.' + uid, JSON.stringify(S.priv)));
        jobs.push(kv.set('errlog.' + uid, JSON.stringify(S.errLog)));
      }
      await Promise.all(jobs);
      if (S.persistError) { S.persistError = null; emit(); }
    } catch (e) {
      console.error('cycle persist failed:', e);
      if (!S.persistError) { S.persistError = 'Not saved'; emit(); }
      throw e;
    }
  }

  // Me nudges live here, never in Supabase: `nudges` shaped like the shared table, `nudge_sends` like
  // nudge_sends (recipient = me) so the UI treats both tiers with one code path.
  function emptyPriv() { return { fights: [], nudges: [], nudge_sends: [], prefs: {}, queued: [], paused: [], drafts: {}, vents: [], ventSeen: {}, ventFollow: {}, upsets: [], after: {}, chatUpsets: {}, chatFights: {}, chatFightDone: {}, chatCkOffers: {}, checkins: {}, fightJournal: {}, viewChange: {}, tt: { started: {}, at: {}, applied: {}, reqs: {} } }; }

  // ---- HTTP ------------------------------------------------------------------
  function authHeaders(extra) {
    var h = { apikey: cfg.supabaseAnonKey, 'Content-Type': 'application/json' };
    if (S.session) h.Authorization = 'Bearer ' + S.session.access_token;
    else h.Authorization = 'Bearer ' + cfg.supabaseAnonKey;
    for (var k in extra) h[k] = extra[k];
    return h;
  }
  function setSession(j) {
    S.session = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Math.floor(Date.now() / 1000) + (j.expires_in || 3600), user: { id: j.user.id, email: j.user.email } };
  }
  // fetch that tags a network failure (a TypeError from fetch itself) as err.offline, so sync can tell "no connection" from a
  // TypeError thrown by a bug in our own code, which must stay loud.
  // Every request carries a timeout and is abortable. iOS can suspend the page mid-request and then never settle that
  // fetch; S.syncing then stays true forever and every later sync() returns at its first line, so a partner's new send
  // never arrived until the app was force-quit. abortInflight() (called on foreground) rejects those requests at once;
  // the timeout covers a hang with no foreground event. Sync is idempotent (cursor pulls, 409-safe inserts), so a
  // cut-off request is simply retried by the next sync.
  var inflight = new Set(), FETCH_TIMEOUT_MS = 20000;
  function abortInflight() { inflight.forEach(function (c) { c.abort(); }); }
  async function netFetch(url, opts, keep) {
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, FETCH_TIMEOUT_MS);
    if (!keep) inflight.add(ctl); // keep = never cut by abortInflight: a refresh the server already processed must not be re-sent with the old (now reused) token
    try { return await fetch(url, Object.assign({ signal: ctl.signal }, opts)); }
    catch (e) { if (e instanceof TypeError || e.name === 'AbortError') e.offline = true; throw e; }
    finally { clearTimeout(timer); inflight.delete(ctl); }
  }
  async function gotrue(path, body) {
    var r = await netFetch(cfg.supabaseUrl + '/auth/v1' + path, { method: 'POST', headers: { apikey: cfg.supabaseAnonKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, true);
    var j = await r.json();
    if (!r.ok) {
      var err = new Error(j.msg || j.error_description || j.message || 'auth failed ' + r.status);
      err.status = r.status;
      err.code = j.error_code || j.error || null; // GoTrue's verdict code, reported with a forced sign-out
      // Only GoTrue's 4xx verdict on the credentials themselves (invalid/used refresh token, wrong password) means the
      // session is dead. A 429 rate limit or a 5xx (GoTrue restarting, gateway hiccup) with a JSON body
      // is transient: flagging it authRejected signed people out over a blip. Those now throw like any failed request and
      // the next sync retries with the same, still valid, refresh token.
      // GoTrue's own verdicts carry error_code (refresh_token_already_used, refresh_token_not_found, invalid_credentials) or
      // the older OAuth `error` field; a gateway 401/404 during a deploy ({"message": ...}) has neither and is not a verdict.
      err.authRejected = r.status >= 400 && r.status < 500 && r.status !== 429 && !!(j.error_code || j.error);
      throw err;
    }
    return j;
  }
  // Refresh shortly before expiry. Single-flight: concurrent callers share one refresh, because a
  // second refresh with the same token trips GoTrue's reuse detection and revokes the session.
  // The new tokens are persisted before anyone proceeds, so an app kill cannot leave a stale refresh token.
  // A refresh GoTrue rejects (a 4xx verdict, see gotrue(); offline, 429 and 5xx propagate untouched) falls back to the
  // Keychain password; with none, or if that is rejected too, the person is signed out.
  var refreshing = null;
  function ensureFresh() {
    if (!S.session || S.session.expires_at - Date.now() / 1000 > 60) return Promise.resolve();
    if (!refreshing) refreshing = doRefresh().finally(function () { refreshing = null; });
    return refreshing;
  }
  function forceRefresh() {
    if (!refreshing) refreshing = doRefresh().finally(function () { refreshing = null; });
    return refreshing;
  }
  // Two web tabs share one stored session. Refreshing it from both at once got one of them a 400 refresh_token_already_used
  // (Mac Chrome, 2026-11-25 21:26), and a tab later sending the spent token signed the web app out (2026-11-26 06:22; the
  // web has no Keychain fallback). So refreshes are serialised across tabs with the Web Locks API, and each one first
  // adopts whatever newer session the previous holder stored. The wait is capped: a tab the browser froze while holding
  // the lock must not stall every other tab's sync, so after LOCK_WAIT_MS the refresh runs unlocked.
  // `started` is load-bearing: a fetch abort inside refreshLocked also surfaces as AbortError and must not re-run it.
  var LOCK_WAIT_MS = 25000;
  function doRefresh() {
    if (typeof navigator === 'undefined' || !navigator.locks || !AbortSignal.timeout) return refreshLocked();
    var started = false;
    return navigator.locks.request('cycle-refresh', { signal: AbortSignal.timeout(LOCK_WAIT_MS) }, function () { started = true; return refreshLocked(); })
      .catch(function (e) { if (!started) return refreshLocked(); throw e; });
  }
  async function refreshLocked() {
    if (!S.session) return; // signed out while this page waited for the lock
    if (await adoptStoredSession() && S.session.expires_at - Date.now() / 1000 > 60) return;
    var j;
    try {
      spent[S.session.refresh_token] = true;
      j = await gotrue('/token?grant_type=refresh_token', { refresh_token: S.session.refresh_token });
    } catch (e) {
      if (!e.authRejected) throw e;
      // Without the lock (old browser, capped wait) another tab may have stored the winner of the same race meanwhile.
      if (await adoptStoredSession()) return;
      var c = await creds.get();
      // No stored password (always the case on web, which has no Keychain): the session is dead for good. Sign out so the
      // sign-in screen shows; staying signed in left the page on stale cached rows with "Couldn't sync" retrying every 5 s
      // (2026-11-07). Cached rows and priv stay under their per-user keys, so signing back in restores them.
      if (!c) { await signOut('refresh rejected: ' + (e.code || e.status)); throw e; }
      // A stored password GoTrue rejects (changed elsewhere, e.g. from another device) is just as dead: sign out so the
      // sign-in screen shows. Throwing without it left the phone "signed in", flashing "Wrong email or password" on every
      // sync with no way to type the new one (Esme's phone, 2026-11-08). An offline error still propagates untouched.
      try { j = await gotrue('/token?grant_type=password', { email: c.email, password: c.password }); }
      catch (e2) { if (e2.authRejected) await signOut('stored password rejected: ' + (e2.code || e2.status)); throw e2; }
    }
    setSession(j); await persistNow();
  }
  // One PostgREST call. Returns {status, data}. Only a real PostgREST answer counts: a 2xx with a body must be JSON,
  // because a captive portal or proxy answers 200 text/html and the caller would otherwise treat the write as delivered.
  async function apiRaw(method, path, body, extra) {
    await ensureFresh();
    var go = function () { return netFetch(cfg.supabaseUrl + '/rest/v1/' + path, { method: method, headers: authHeaders(extra), body: body === undefined ? undefined : JSON.stringify(body) }); };
    var used = S.session && S.session.access_token, r = await go();
    // A 401 means the server no longer accepts this token although our own expiry clock says it is fine (clock skew, a token
    // revoked elsewhere). ensureFresh only looks at that clock, so without this the phone retried the dead token forever.
    // Refresh once (unless another caller already swapped the token) and retry once; a second 401 surfaces as usual.
    if (r.status === 401 && S.session) { if (S.session.access_token === used) await forceRefresh(); r = await go(); }
    var text = await r.text();
    if (!r.ok) {
      var err = new Error(method + ' ' + path.split('?')[0] + ' ' + r.status + ' ' + text);
      err.status = r.status; err.body = text; err.where = method + ' ' + path.split('?')[0]; throw err;
    }
    if (!text) return { status: r.status, data: null };
    if (!/json/i.test(r.headers.get('content-type') || '')) {
      var bad = new Error('Unexpected reply (' + r.status + ') from ' + path.split('?')[0]);
      bad.status = r.status; bad.badReply = true; bad.where = method + ' ' + path.split('?')[0]; throw bad;
    }
    return { status: r.status, data: JSON.parse(text) };
  }
  async function api(method, path, body, extra) { return (await apiRaw(method, path, body, extra)).data; }

  // ---- auth --------------------------------------------------------------------
  async function loadUserData(uid) {
    var sh = JSON.parse((await kv.get('shared.' + uid)) || 'null');
    if (sh) {
      S.couple = sh.couple; S.members = sh.members; S.rows = sh.rows; S.cursors = sh.cursors; S.outbox = sh.outbox; S.deadLetters = sh.deadLetters || [];
      S.done = sh.done || []; // absent in a cache written before two-tab merging
      // inflight only means something within one run; a kill mid-send leaves it stale and edits must fold again.
      S.outbox.forEach(function (o) { delete o.inflight; delete o.adopted; o.waited = true; if (!o.k) o.k = uuid(); });
    }
    else { S.couple = null; S.members = []; SHARED.forEach(function (t) { S.rows[t] = {}; }); S.cursors = {}; S.outbox = []; S.done = []; S.deadLetters = []; }
    // A cache written before a table existed lacks it; the first pull fills it.
    SHARED.forEach(function (t) { if (!S.rows[t]) S.rows[t] = {}; });
    S.priv = JSON.parse((await kv.get('priv.' + uid)) || 'null') || emptyPriv();
    S.errLog = JSON.parse((await kv.get('errlog.' + uid)) || 'null') || [];
    migrateAffirmations();
    S.loaded = true;
  }
  // One-time: the self-set affirmations become Me nudges (oldest first, so they keep their order), then
  // the field is deleted so this never runs twice.
  function migrateAffirmations() {
    var p = S.priv;
    if (!p.nudges) { p.nudges = []; p.nudge_sends = []; }
    if (!p.queued) p.queued = []; // asks for a partner who has not joined yet
    if (!p.paused) p.paused = []; // scheduled to dos the sender paused (cycle-ui.js schedpause)
    if (!p.drafts) p.drafts = {}; // unsent text per compose surface (see Drafts in cycle-ui.js)
    if (!p.vents) p.vents = []; // Just me vents: never uploaded
    // Talk it through, on-device only: started[marker] (tapped Start before any event exists), at[draftKey] (last autosave ms),
    // applied[eventId] (my own side event already copied into fight_notes), reqs[marker] (request lines typed, not yet sent).
    if (!p.tt) p.tt = { started: {}, at: {}, applied: {}, reqs: {} };
    if (!p.ventSeen) p.ventSeen = {}; // partner vent ids whose cover I tapped open
    if (!p.ventFollow) p.ventFollow = {}; // my own vents' follow-ups: ventId -> { at, hours, done }; never leaves this tier
    if (!p.upsets) p.upsets = []; // I'm upset flow: never uploaded, never shown to the partner
    if (!p.chatFights) p.chatFights = {}; // chat fight card start id -> the fight marker he logged from it
    if (!p.chatFightDone) p.chatFightDone = {}; // chat fight card start id -> true once he dismissed Finish fight logging
    if (!p.chatCkOffers) p.chatCkOffers = {}; // chat check-in chip offer id -> the custom check-in he scheduled from it
    if (!p.chatUpsets) p.chatUpsets = {}; // chat-detected upsets already turned into a record (id -> true), so a deleted one never comes back
    // Oliver's private check-in journal around a fight (checkins[fightId] = { at, entries }) and his own view-change text (viewChange[fightId] = { text, at }).
    // Never St.insert/upsert/patch or the outbox: these exist only here, and reach only the box's /backup (owner-only). checkinOk is set by St.checkins on a 200.
    if (!p.checkins) p.checkins = {};
    if (!p.viewChange) p.viewChange = {};
    // Oliver's own journal entries about a fight (fightJournal[fightId] = { at, entries: [{ key, at, text }] }, from the box): a device cache of
    // box data, never St.insert/outbox, and left out of the /backup payload and rawExport (noJournal).
    if (!p.fightJournal) p.fightJournal = {};
    // Oliver's fight follow-ups (followups[fightId] = { at, items }: the box's to-do proposals) and the ids of box-delivered vents already merged into
    // vents (ventImported[id]), so a vent he deletes here is not re-added. Same rules as checkins; followupsOk is set by St.followups on a 200.
    if (!p.followups) p.followups = {};
    if (!p.ventImported) p.ventImported = {};
    if (!p.nudgeImported) p.nudgeImported = {}; // box-delivered Me nudge ids already merged into nudges (St.nudgeInbox), so one he deletes is not re-added
    if (!p.nudgeHist) p.nudgeHist = []; // edits made to Me nudges from the Good things list, newest first; private tier only
    if (!p.fightCtx) p.fightCtx = {}; // Oliver's per-fight Context from the box (fightId -> { at, items }); never St.insert/outbox
    if (!p.after) p.after = {}; // Oliver's after-a-fight answers and negative points, by fight id
    p.upsets.forEach(function (u) { if (!u.log) u.log = [{ at: u.created_at, kind: 'created' }]; });
    if (!p.tt) p.tt = { started: {}, at: {}, applied: {}, reqs: {} }; // a priv saved before Talk it through has no tt, and every ttX helper reads it unconditionally
    if (!p.affirmations) return;
    p.affirmations.forEach(function (a, i) {
      var body = typeof a === 'string' ? a : a.text || a.body;
      p.nudges.push({ id: uuid(), body: body, pinned: false, sort_order: p.nudges.length + i, archived_at: null, created_at: nowIso(), updated_at: nowIso(), deleted_at: null });
    });
    delete p.affirmations;
    persist();
  }
  // Ask iOS for notification permission as soon as a session is first established. Boot does this only when a session already
  // exists, so on a fresh install the prompt otherwise waited for the NEXT cold start and no local notification could fire
  // until then. Called from signIn/signUp, never setSession: refresh also goes through setSession and must not re-ask.
  async function signUp(email, password) {
    var j = await gotrue('/signup', { email: email, password: password });
    if (!j.access_token) throw new Error('Account created but no session: email confirmation is still on');
    setSession(j); await creds.set(email, password); await loadUserData(j.user.id); await persistNow(); native.permission(); emit();
  }
  async function signIn(email, password) {
    var j = await gotrue('/token?grant_type=password', { email: email, password: password });
    setSession(j); await creds.set(email, password); await loadUserData(j.user.id); pullPriv().then(fightPoints); await persistNow(); native.permission(); await sync(); emit();
  }
  // A sign-out the person did not ask for is reported to the box (POST /signout/report, which tells Oliver when it is Esme).
  // The box is a different host from Supabase, so this gets through when Supabase is refusing everyone. Queued in kv first and
  // resent oldest-first on boot, foreground and online; the box is idempotent on opId. A 4xx other than 429 can never succeed and is dropped.
  async function reportSignout(uid, reason) {
    if (!cfg.boxUrl) return;
    var info = hasNative ? await bridge('app.info').catch(function () { return null; }) : null; // a shell too old for app.info has no version
    var q = JSON.parse((await kv.get('signoutReports')) || '[]');
    q.push({ opId: uuid(), uid: uid, reason: reason, platform: hasNative ? 'native' : 'web', appVersion: info && info.native ? String(info.native) : null, at: nowIso() });
    await kv.set('signoutReports', JSON.stringify(q));
    return flushSignoutReports();
  }
  var signoutBusy = false;
  async function flushSignoutReports() {
    if (!cfg.boxUrl || signoutBusy) return;
    signoutBusy = true;
    try {
      var q = JSON.parse((await kv.get('signoutReports')) || '[]');
      while (q.length) {
        var r;
        try { r = await fetch(cfg.boxUrl + '/signout/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(q[0]) }); }
        catch (e) { if (e instanceof TypeError) return; throw e; }
        if (!r.ok && (r.status >= 500 || r.status === 429)) return;
        q.shift();
        await kv.set('signoutReports', JSON.stringify(q));
      }
    } finally { signoutBusy = false; }
  }
  // Started or foregrounded with no session although this install had one: it was lost without a sign-out tap.
  async function checkLostSession() {
    var uid = !S.session && await kv.get('lastUid');
    if (uid) { await kv.set('lastUid', null); await reportSignout(uid, 'session missing on start'); } else await flushSignoutReports();
  }
  // `forcedReason` is set only by the forced paths in refreshLocked; the Sign out button passes nothing.
  async function signOut(forcedReason) {
    var uid = me();
    // Persist first: edits typed in the last 50ms sit in the debounce timer, and clearing state below would lose them.
    await persistNow();
    cancelAllNotifications(); backupAllowed = null; pushRegistered = null;
    S.loaded = false; S.deadLetters = [];
    insC = null; // another account on this device must not see Oliver's cached chats
    S.session = null; S.couple = null; S.members = []; S.outbox = []; S.done = []; S.priv = null;
    SHARED.forEach(function (t) { S.rows[t] = {}; }); S.cursors = {};
    await kv.set('session', null); await kv.set('lastUid', null); await creds.clear(); emit();
    if (forcedReason) reportSignout(uid, forcedReason).catch(function (e) { console.error('cycle sign-out report failed:', e); });
  }

  // ---- couple setup ---------------------------------------------------------------
  // sync() returns immediately when one is already running (e.g. the one sign-in kicked off), which
  // would leave S.couple/S.members stale right after the RPC. Callers that need the result wait their turn.
  async function syncNow() {
    while (S.syncing) await new Promise(function (r) { setTimeout(r, 50); });
    await sync();
  }
  async function createCouple(name, tz) {
    var code = await api('POST', 'rpc/create_couple', { p_name: name, p_tz: tz });
    await syncNow(); return code;
  }
  async function joinCouple(code, name) {
    await api('POST', 'rpc/join_couple', { p_code: code, p_name: name });
    await syncNow();
  }

  // ---- sync -------------------------------------------------------------------------
  var syncTimer = 0, syncAgain = false;
  function scheduleSync() { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 400); }
  async function pullIds(t) {
    var ids = {}, from = 0;
    for (;;) {
      var page = await api('GET', t + '?select=id&order=id.asc', undefined, { Range: from + '-' + (from + 999), 'Range-Unit': 'items' });
      page.forEach(function (r) { ids[r.id] = true; });
      if (page.length < 1000) return ids;
      from += 1000;
    }
  }
  async function pullTable(t) {
    var cur = CURSOR[t], since = cur && S.cursors[t];
    var q = t + '?select=*' + (since ? '&' + cur + '=gte.' + encodeURIComponent(since) : '') + '&order=' + (cur || ORDER[t] || 'at') + '.asc';
    var max = since || null, from = 0, seen = {};
    for (;;) { // PostgREST caps a response at 1000 rows: page with Range until a short page
      var page = await api('GET', q, undefined, { Range: from + '-' + (from + 999), 'Range-Unit': 'items' });
      page.forEach(function (row) {
        var pend = S.outbox.filter(function (o) { return o.table === t && o.id === row.id; });
        // A local edit not yet pushed wins over the server copy (last write wins).
        pend.forEach(function (o) { if (o.op === 'patch') for (var k in o.patch) row[k] = o.patch[k]; else if (o.op === 'upsert') Object.assign(row, o.row); });
        S.rows[t][row.id] = row; seen[row.id] = true;
        if (cur && (!max || row[cur] > max)) max = row[cur];
      });
      if (page.length < 1000) break;
      from += 1000;
    }
    // A table with no cursor is pulled whole, and an ID_PASS table has its ids listed, so a row the server no longer has was deleted there.
    // Rows still waiting to push stay.
    if (ID_PASS[t]) seen = await pullIds(t);
    if (!cur || ID_PASS[t]) Object.keys(S.rows[t]).forEach(function (id) {
      if (!seen[id] && !S.outbox.some(function (o) { return o.table === t && o.id === id; })) delete S.rows[t][id];
    });
    if (cur) S.cursors[t] = max;
  }
  async function pull() {
    // Parallel, not one by one: 19 tables at ~100-200 ms each made a first load from the Mac take 5-10 s (2026-11-07).
    // Safe because each pullTable writes only its own S.rows[t]/S.cursors[t], and sync() is single-flight, so the outbox
    // they read does not change underneath them.
    var cm = await Promise.all([api('GET', 'couples?select=*'), api('GET', 'members?select=*')]);
    S.couple = cm[0][0] || null;
    S.members = cm[1];
    if (!S.couple) return;
    await Promise.all(SHARED.map(pullTable));
  }
  // A write the server will never accept (bad data, RLS refusal) as opposed to one worth retrying (auth, timeout, throttle, 5xx, offline).
  // Exception: PostgREST answers 404/400 PGRST204/PGRST205 ("column/table not in the schema cache") and Postgres 42703/42P01 (column
  // or relation does not exist) while a migration is not applied yet or the schema cache has not reloaded. The row is fine and
  // the server will accept it later, so dead-lettering it would strand a good write; it stays queued and retries with backoff.
  function permanent(e) {
    if (!(e.status >= 400 && e.status < 500) || [401, 408, 429].indexOf(e.status) >= 0) return false;
    return !/PGRST20[45]|42703|42P01|schema cache/.test(e.body || '');
  }
  function deadLetter(o, why, status) {
    var entry = Object.assign({}, o); delete entry.inflight;
    S.deadLetters.push({ id: uuid(), at: nowIso(), error: why, status: status || null, entry: entry });
  }
  // ---- two tabs share one stored outbox -------------------------------------
  // Every op has an id (k) and only the tab that queued it changes it (v counts those changes). A tab that writes the blob, or
  // is about to send, first takes over what the others queued, and drops what they already sent (done: ids sent or refused).
  // `waited`: the write did not leave when it was made (offline, box failing, or a relaunch), so others may have edited since.
  function queueOp(o) { o.k = uuid(); o.v = 0; if (!navigator.onLine || S.pushErr) o.waited = true; S.outbox.push(o); }
  function finished(id) { S.done.push(id); if (S.done.length > 500) S.done.splice(0, S.done.length - 500); }
  function applyOp(o) {
    var rows = S.rows[o.table];
    if (!rows) return; // box ops (insights) have no shared rows
    if (o.op !== 'patch') rows[o.id] = Object.assign({}, rows[o.id], o.row);
    else if (rows[o.id]) Object.assign(rows[o.id], o.patch);
  }
  function mergeStored(sh) {
    (sh.done || []).forEach(function (id) { if (S.done.indexOf(id) < 0) finished(id); });
    S.outbox = S.outbox.filter(function (o) { return o.inflight || S.done.indexOf(o.k) < 0; });
    sh.outbox.forEach(function (o) {
      if (!o.k || S.done.indexOf(o.k) >= 0) return;
      var i = S.outbox.findIndex(function (m) { return m.k === o.k; });
      if (i >= 0 && (S.outbox[i].inflight || S.outbox[i].v >= o.v)) return;
      var copy = Object.assign({}, o, { adopted: true }); delete copy.inflight;
      if (i < 0) S.outbox.push(copy); else S.outbox[i] = copy;
      applyOp(copy);
    });
    S.deadLetters = S.deadLetters.filter(function (d) { return S.done.indexOf(d.id) < 0; });
    (sh.deadLetters || []).forEach(function (d) {
      if (S.done.indexOf(d.id) < 0 && !S.deadLetters.some(function (m) { return m.id === d.id; })) S.deadLetters.push(d);
    });
  }
  // A queued text edit must not overwrite text someone changed after it was typed: the newer value stays, and mine is
  // kept in Not sent.
  var TEXT_COLS = ['title', 'body', 'description', 'note', 'name'];
  async function dropStale(o) {
    var cols = Object.keys(o.base);
    var g = await apiRaw('GET', o.table + '?select=' + cols.join(',') + '&id=eq.' + encodeURIComponent(o.id));
    var cur = g.data[0];
    if (!cur) return; // no such row: the PATCH below reports it
    var same = function (a, b) { return a === b || (a == null && b == null); };
    var stale = cols.filter(function (c) { return !same(cur[c], o.base[c]) && !same(cur[c], o.patch[c]); });
    if (!stale.length) return;
    var mine = {};
    stale.forEach(function (c) { mine[c] = o.patch[c]; delete o.patch[c]; delete o.base[c]; if (S.rows[o.table][o.id]) S.rows[o.table][o.id][c] = cur[c]; });
    o.v++;
    deadLetter({ op: 'patch', table: o.table, id: o.id, patch: mine }, 'Changed since your edit', null);
    persist(); emit();
  }
  // Sends one outbox entry; returns normally only when the server confirmed it. Throws otherwise (see push for the classes).
  async function sendEntry(o) {
    if (o.op === 'insren' || o.op === 'insdel') {
      try { await insBox(o.op === 'insdel' ? 'DELETE' : 'PATCH', '/insights/conversations/' + o.id, o.op === 'insren' ? o.patch : undefined, FETCH_TIMEOUT_MS); }
      catch (e0) { if (e0.status !== 404) throw e0; } // already gone
    } else if (o.op === 'upsert') {
      // fight_ratings: one row per (fight, person), so a re-rating must merge into the existing row rather than 409.
      // Only the writable columns go out: id is generated on the server and updated_at is stamped there (neither is grantable).
      var u = await apiRaw('POST', o.table + '?on_conflict=' + o.conflict, { fight_marker_id: o.row.fight_marker_id, user_id: o.row.user_id, intensity: o.row.intensity }, { Prefer: 'resolution=merge-duplicates,return=minimal' });
      if (u.status !== 201 && u.status !== 200 && u.status !== 204) { var e5 = new Error('Unexpected reply (' + u.status + ') from ' + o.table); e5.status = u.status; e5.badReply = true; throw e5; }
    } else if (o.op === 'insert') {
      try {
        var r = await apiRaw('POST', o.table, o.row, { Prefer: 'return=minimal' });
        if (r.status !== 201) { var e = new Error('Unexpected reply (' + r.status + ') from ' + o.table); e.status = r.status; e.badReply = true; throw e; }
      } catch (e2) {
        // 409 = a row with this id may already be there (response lost, retried). Only a row that really exists counts as applied.
        if (e2.status !== 409) throw e2;
        var g = await apiRaw('GET', o.table + '?select=id&id=eq.' + encodeURIComponent(o.id));
        if (!Array.isArray(g.data) || !g.data.length) { e2.noRow = true; throw e2; }
      }
    } else {
      // return=representation so "matched zero rows" (RLS hides the row: PostgREST answers 204) is distinguishable from applied.
      if (o.base && o.waited) { await dropStale(o); if (!Object.keys(o.patch).length) return; }
      var p = await apiRaw('PATCH', o.table + '?id=eq.' + encodeURIComponent(o.id), o.patch, { Prefer: 'return=representation' });
      if (p.status === 204 || (Array.isArray(p.data) && !p.data.length)) { var e4 = new Error('PATCH ' + o.table + ' matched no row'); e4.status = 404; e4.noRow = true; throw e4; }
      if (p.status !== 200 || !Array.isArray(p.data)) { var e3 = new Error('Unexpected reply (' + p.status + ') from ' + o.table); e3.status = p.status; e3.badReply = true; throw e3; }
    }
  }
  // One tab sends at a time (no locks on a plain-http origin), so two tabs never send the same op side by side.
  function push() { return navigator.locks ? navigator.locks.request('cycle.push', pushQueue) : pushQueue(); }
  async function pushQueue() {
    // Backing off after a retryable failure: skip the network but keep reporting that failure, so sync() does not read
    // "no error" and clear the error bar while the write is still stuck in the outbox.
    if (Date.now() < S.pushNextAt) { if (S.pushErr) throw S.pushErr; return; }
    var stored = await kv.get('shared.' + me());
    if (stored) mergeStored(JSON.parse(stored));
    if (!S.outbox.length) return;
    var n = 0, boxErr = null;
    var backOff = function (e) {
      // Capped at 30 s (was 300 s): after the server recovers a person must not wait minutes for a queued write.
      // A foreground, going online, or any new write also resets the wait (retryPush).
      S.pushFails++; S.pushNextAt = Date.now() + Math.min(2000 * Math.pow(2, S.pushFails - 1), 30000); S.pushErr = e;
    };
    try {
      while (n < S.outbox.length) {
        var o = S.outbox[n];
        o.inflight = true; // patch()/insert() must not fold into an entry whose body is already on the wire
        try {
          await sendEntry(o);
        } catch (e) {
          o.inflight = false;
          if (!(permanent(e) || e.noRow)) {
            // Worth retrying. The box being down must not hold up the rows behind its op; a row failure stops here (order matters).
            if (o.table === 'insights') { boxErr = e; n++; continue; }
            S.outbox.forEach(function (x) { x.waited = true; });
            backOff(e);
            throw e;
          }
          console.error('cycle write refused, kept as not sent:', e);
          deadLetter(o, e.message, e.status);
          finished(o.k);
          var di = S.outbox.indexOf(o); if (di >= 0) S.outbox.splice(di, 1);
          persist(); emit();
          continue;
        }
        S.pushFails = 0; S.pushNextAt = 0; S.pushErr = null;
        finished(o.k);
        var i = S.outbox.indexOf(o); if (i >= 0) S.outbox.splice(i, 1);
      }
      if (boxErr) { backOff(boxErr); throw boxErr; }
    } finally { await persistNow(); } // the other tab must see what is done before it gets the lock
  }
  // Push local writes first so the pull that follows returns their server-stamped rows. A failed push never
  // skips the pull: a head row the server cannot take must not freeze everything the partner sends.
  async function sync() {
    if (!S.session || S.syncing) { syncAgain = !!S.session; return; }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    S.syncing = true;
    try {
      var pushErr = null, pullErr = null;
      try { if (S.couple) await push(); } catch (e) { pushErr = e; }
      try { await pull(); uploadOwnRatings(); } catch (e) { pullErr = e; }
      var err = pushErr || pullErr;
      // Only fetch's own network failure is "offline"; a TypeError from our code is a bug and shows.
      // !S.session: the failure signed the person out (dead refresh token on web); the sign-in screen is the signal, and
      // a "Couldn't sync" bar under it would be stale.
      if (!err || err.offline || !S.session) { S.syncError = null; S.syncErrorStatus = null; }
      else { S.syncError = err.message; S.syncErrorStatus = err.status || null; console.error('cycle sync failed:', err); logErr('sync', err); }
    } finally {
      S.syncing = false; persist(); emit(); reschedule();
      if (S.couple) registerPush();
      if (syncAgain) { syncAgain = false; scheduleSync(); }
    }
  }
  // One-time: the intensities this phone kept in S.priv.fights (before ratings were shared) become fight_ratings rows, so the
  // partner's chart can use them. Runs after a pull so only fights the server knows are sent; `ratingsUploaded` makes it never repeat.
  function uploadOwnRatings() {
    if (!S.couple || !S.priv || S.priv.ratingsUploaded) return;
    var me = S.session.user.id;
    S.priv.fights.forEach(function (f) {
      var mk = S.rows.fight_markers[f.id];
      if (!mk || mk.logged_by !== me || !(f.intensity >= 1 && f.intensity <= 5)) return;
      var id = f.id + ':' + me;
      if (S.rows.fight_ratings[id]) return; // already rated on the server (or on another phone): that value stands
      upsert('fight_ratings', { id: id, fight_marker_id: f.id, user_id: me, intensity: f.intensity, updated_at: nowIso() }, 'fight_marker_id,user_id');
    });
    S.priv.ratingsUploaded = true; persist();
  }
  // Ends any backoff so the next push tries now: called on foreground and on every local write.
  function retryPush() { S.pushNextAt = 0; }
  // True when the server permanently refused this row's insert: it still sits in S.rows with its text, but was never sent.
  function notSent(t, id) { return S.deadLetters.some(function (d) { return d.entry.table === t && d.entry.id === id && d.entry.op === 'insert'; }); }
  // Everything on disk exactly as stored (no JSON.parse), so a blob that will not load can still be taken off the phone.
  async function rawExport() {
    var keys = await kv.keys(''), out = {};
    for (var i = 0; i < keys.length; i++) out[keys[i]] = await kv.get(keys[i]);
    for (var k in out) if (k.indexOf('priv.') === 0 && out[k]) out[k] = exportPriv(out[k]);
    return JSON.stringify(out, null, 1);
  }
  // The private tier without the journal cache: that text belongs to the box and leaves the device by no route.
  function noJournal(p) { return Object.assign({}, p, { fightJournal: undefined }); } // JSON.stringify omits undefined
  // A blob that will not parse is what rawExport exists to rescue, so it goes out exactly as stored.
  function exportPriv(raw) {
    var p;
    try { p = JSON.parse(raw); } catch (e) { return raw; }
    return JSON.stringify(noJournal(p));
  }
  // Last 20 failures kept on the device so the cause survives the 5s error bar. Never the request body or the row: only
  // when (UTC), where (verb + table, never the filter), the HTTP status, and PostgREST's own `message` (its `details`
  // can echo row values, so it is dropped). A non-HTTP error contributes only the first 120 chars of its own message.
  function logErr(kind, e) {
    var msg = String((e && e.message) || e), body = null;
    if (e && e.status && e.body) { try { body = JSON.parse(e.body); } catch (x) { body = null; } }
    msg = body && body.message ? String(body.message) : e && e.status ? 'HTTP ' + e.status : msg;
    S.errLog.push({ t: nowIso(), kind: kind, where: (e && e.where) || null, status: (e && e.status) || null, msg: msg.slice(0, 120) });
    if (S.errLog.length > 20) S.errLog.splice(0, S.errLog.length - 20);
    persist();
  }
  function errLogText() {
    return S.errLog.slice().reverse().map(function (r) { return [r.t, r.kind, r.status || '-', r.where || '-', r.msg].join(' | '); }).join('\n');
  }
  function deadLetterText() { return JSON.stringify(S.deadLetters, null, 2); }
  // Removes one refused write, only ever on the person's own tap (the Not sent screen's Dismiss): the store never drops one by itself,
  // because a refused row may carry text that exists nowhere else. Without this a refused write with nothing worth keeping (a
  // to-do decline the server rejected because the to-do was no longer open, 2026-11-15) kept the "1 change not sent" bar up forever.
  function dismissDeadLetter(id) {
    var i = S.deadLetters.findIndex(function (d) { return d.id === id; });
    if (i < 0) throw new Error('dismissDeadLetter: no not-sent entry ' + id);
    S.deadLetters.splice(i, 1); finished(id); persist(); emit();
  }

  // ---- writes -------------------------------------------------------------------------
  function insert(t, row) {
    S.rows[t][row.id] = row;
    queueOp({ op: 'insert', table: t, id: row.id, row: Object.assign({}, row) });
    retryPush();
    persist(); emit(); scheduleSync(); reschedule();
    return row;
  }
  // Insert-or-replace for a table keyed by more than id (fight_ratings: fight + person). A still-unsent upsert of the same row
  // is replaced, so tapping 3 then 4 sends one write. `row.id` must be the derived text id the server also exposes.
  function upsert(t, row, conflict) {
    S.rows[t][row.id] = row;
    var last = S.outbox.filter(function (o) { return o.table === t && o.id === row.id; }).pop();
    if (last && last.op === 'upsert' && !last.inflight && !last.adopted) { last.row = Object.assign({}, row); last.v++; }
    else queueOp({ op: 'upsert', table: t, id: row.id, conflict: conflict, row: Object.assign({}, row) });
    retryPush();
    persist(); emit(); scheduleSync(); reschedule();
    return row;
  }
  // Partial update. Folds into a still-unsent insert or patch of the same row so the
  // outbox stays small and a recipient only ever PATCHes the columns it may change.
  function patch(t, id, fields) {
    var row = S.rows[t][id];
    if (!row) throw new Error('patch of unknown ' + t + ' ' + id);
    var cols = Object.assign({}, fields), base = {};
    TEXT_COLS.forEach(function (c) { if (c in cols) base[c] = row[c]; });
    var fresh = function () { var o = { op: 'patch', table: t, id: id, patch: cols }; if (Object.keys(base).length) o.base = base; queueOp(o); };
    Object.assign(row, cols);
    if ('updated_at' in row) row.updated_at = nowIso();
    var last = S.outbox.filter(function (o) { return o.table === t && o.id === id; }).pop();
    // An in-flight entry already left with its old body, and push() will drop it on success: folding into it would lose this edit.
    if (last && (last.inflight || last.adopted)) fresh();
    else if (last && last.op === 'insert') { Object.assign(last.row, cols); last.v++; }
    else if (last && last.op === 'patch' && last === S.outbox[S.outbox.length - 1]) {
      Object.assign(last.patch, cols); last.v++;
      if (Object.keys(base).length) last.base = Object.assign(base, last.base); // the oldest value is the one I edited from
    }
    else fresh();
    retryPush();
    persist(); emit(); scheduleSync(); reschedule();
  }

  // ---- private tier --------------------------------------------------------------------
  var backupTimer = 0;
  function savePriv() {
    S.priv.savedAt = Date.now();
    persist(); emit();
    clearTimeout(backupTimer);
    backupTimer = setTimeout(backup, 3000);
  }
  // Private-tier backup to the box. Only the box owner's account may write it, and the box
  // answers 403 AFTER the bytes arrived, so every other install would upload its private tier
  // for nothing. Hence a cheap GET /backup first: 200 = this user is the owner (PUT allowed for
  // the session), 403 = never PUT again this session. Anything else is loud and retried next save.
  var backupAllowed = null;
  // A priv holding nothing at all: every field null or an empty array/object (emptyPriv() qualifies); scalar bookkeeping
  // (ownupSince, ratingsUploaded, savedAt) is not content, and nor is the fightJournal cache, which never goes to the box.
  function privEmpty(p) {
    return !p || Object.keys(p).every(function (k) { var v = p[k]; if (k === 'ownupSince' || k === 'ratingsUploaded' || k === 'savedAt' || k === 'fightJournal') return true; return v == null || (typeof v === 'object' && !Object.keys(v).length); });
  }
  // Fresh-install guard: a reinstalled or wiped device starts with an empty priv, and without this its first save
  // would PUT that emptiness over the one good backup on the box (which keeps only the latest main file plus daily
  // copies of whatever was last PUT). So while local priv is empty, GET the box copy and refuse to overwrite a
  // non-empty one. Load-bearing: removing it silently destroys the backup the next time the app is reinstalled.
  async function backup() {
    if (!cfg.boxUrl || !S.session || backupAllowed === false || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    try {
      // A first pull still in flight may replace S.priv: PUT only after it, or a fresh install would overwrite the box.
      if (pullPromise) await pullPromise;
      if (backupAllowed === false) return;
      await ensureFresh();
      var auth = { Authorization: 'Bearer ' + S.session.access_token };
      var remote = null;
      if (backupAllowed === null || privEmpty(S.priv)) {
        var g = await fetch(cfg.boxUrl + '/backup', { method: 'GET', headers: auth });
        if (g.status === 403) { backupAllowed = false; return; }
        // 404 = the owner has no backup yet, so the first PUT is safe.
        if (!g.ok && g.status !== 404) { console.error('cycle backup probe failed: HTTP ' + g.status); return; }
        backupAllowed = true;
        if (g.ok && privEmpty(S.priv)) remote = JSON.parse(await g.text());
      }
      if (privEmpty(S.priv) && remote && !privEmpty(remote)) { console.error('cycle backup skipped: this device is empty but the box backup is not'); return; }
      var r = await fetch(cfg.boxUrl + '/backup', { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, auth), body: JSON.stringify(noJournal(S.priv)) });
      if (!r.ok) console.error('cycle backup failed: HTTP ' + r.status);
    } catch (e) { if (!(e instanceof TypeError)) console.error('cycle backup failed:', e); }
  }
  // Pull the box copy of the private tier so every device shares it. Whole-doc last-writer-wins on savedAt.
  var pullPromise = null;
  function pullPriv() {
    if (!cfg.boxUrl || !S.session || backupAllowed === false || (typeof navigator !== 'undefined' && navigator.onLine === false)) return Promise.resolve();
    var p = pullPromise = (async function () {
      try {
        await ensureFresh();
        var g = await fetch(cfg.boxUrl + '/backup', { method: 'GET', headers: { Authorization: 'Bearer ' + S.session.access_token } });
        if (g.status === 403) { backupAllowed = false; return; }
        if (g.status === 404) return;
        if (!g.ok) { console.error('cycle pull failed: HTTP ' + g.status); return; }
        var remote = JSON.parse(await g.text());
        // A local copy never stamped (saved before sync existed, e.g. a browser holding only a draft) yields to the box.
        if (S.priv.savedAt && !((remote.savedAt || 0) > S.priv.savedAt) && !privEmpty(S.priv)) return;
        // Drafts are saved without a savedAt stamp, so a newer box copy can lack words waiting here (a recovered voice clip whose
        // audio is already gone). They are carried over; a draft the box also has is the box's.
        remote.drafts = Object.assign({}, S.priv.drafts, remote.drafts);
        remote.fightJournal = S.priv.fightJournal; // this device's cache: the box copy never carries it
        S.priv = remote; migrateAffirmations();
        persist(); emit(); reschedule();
      } catch (e) { if (!(e instanceof TypeError)) console.error('cycle pull failed:', e); }
    })();
    p.then(function () { if (pullPromise === p) pullPromise = null; });
    return p;
  }
  // ---- remote push ---------------------------------------------------------------------------
  // Native hands over the APNs token (cycleNative.pushToken); the box stores it for this account so the
  // partner's new to dos reach this phone while the app is closed. Registered once per
  // token + account per launch, only after sync shows a couple (the box rejects non-members).
  var pushRegistered = null, pushRetryAt = 0, PUSH_RETRY_MS = 60000, pushInflight = false;
  function setPushToken(t) { S.pushToken = t; if (S.couple) registerPush(); }
  async function registerPush() {
    if (!cfg.boxUrl || !S.session || !S.pushToken || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    var key = S.session.user.id + ':' + S.pushToken;
    // pushInflight is load-bearing: setPushToken and a sync tick can both call this while the first is still awaiting
    // ensureFresh, and both pass the back-off check before pushRetryAt is set, doubling the POSTs (sentinel red 3724801e).
    if (pushRegistered === key || Date.now() < pushRetryAt || pushInflight) return;
    pushInflight = true;
    try {
      await ensureFresh();
      var post = function () { return fetch(cfg.boxUrl + '/push/register', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.session.access_token }, body: JSON.stringify({ token: S.pushToken }) }); };
      var used = S.session.access_token, r = await post();
      if (r.status === 401) { if (S.session.access_token === used) await forceRefresh(); r = await post(); }
      if (!r.ok) {
        // Called after every sync (5 s): without a back-off a rejected register hit the box 12 times a minute (2026-11-06, 401s).
        pushRetryAt = Date.now() + PUSH_RETRY_MS;
        console.error('cycle push register failed: HTTP ' + r.status); return;
      }
      pushRegistered = key;
    } catch (e) { if (!(e instanceof TypeError)) console.error('cycle push register failed:', e); }
    finally { pushInflight = false; }
  }
  // ---- private check-in journal --------------------------------------------------------------
  // GET /checkins on the box answers 200 only for Oliver's own account on his tailnet; every other caller (Esme, Funnel) gets a plain
  // 404 and this does nothing, so checkinOk stays unset and the fight page renders no trace of the section. No error is logged or shown:
  // the response body is journal text and must not reach logs, the error bar or the outbox.
  var checkinBusy = {};
  async function checkins(fightId, at) {
    if (!cfg.boxUrl || !S.session || checkinBusy[fightId] || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    checkinBusy[fightId] = true;
    try {
      await ensureFresh();
      var r = await fetch(cfg.boxUrl + '/checkins?at=' + encodeURIComponent(at), { headers: { Authorization: 'Bearer ' + S.session.access_token } });
      if (r.status !== 200) return;
      var body; try { body = await r.json(); } catch (e) { throw new Error('checkins: unreadable body'); } // never the parser's message: it can quote the text
      var old = S.priv.checkins[fightId];
      if (S.priv.checkinOk && old && JSON.stringify(old.entries) === JSON.stringify(body.entries)) return;
      S.priv.checkins[fightId] = { at: Date.now(), entries: body.entries };
      S.priv.checkinOk = true;
      savePriv();
    } catch (e) { if (!(e instanceof TypeError)) throw e; }
    finally { delete checkinBusy[fightId]; }
  }
  // ---- journal entries about a fight --------------------------------------------------------
  // GET /fight-journal, gated like /checkins (404 to anyone but Oliver on his tailnet). The body is journal text: it lives only in
  // S.priv and is never logged, shown in an error or queued. A 404 leaves the cache alone, so the entries still read away from the tailnet.
  var journalBusy = {};
  async function fightJournal(fightId) {
    if (!cfg.boxUrl || !S.session || journalBusy[fightId] || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    journalBusy[fightId] = true;
    try {
      await ensureFresh();
      var r = await fetch(cfg.boxUrl + '/fight-journal?fight=' + encodeURIComponent(fightId), { headers: { Authorization: 'Bearer ' + S.session.access_token } });
      if (r.status !== 200) return;
      var body; try { body = await r.json(); } catch (e) { throw new Error('fight-journal: unreadable body'); } // never the parser's message: it can quote the text
      if (!body || !Array.isArray(body.entries)) throw new Error('fight-journal: bad body'); // stored, it would break every later render
      var old = S.priv.fightJournal[fightId];
      if (JSON.stringify(old ? old.entries : []) === JSON.stringify(body.entries)) return;
      S.priv.fightJournal[fightId] = { at: Date.now(), entries: body.entries };
      persist(); emit(); // not savePriv: nothing here is backed up, so it must not restamp savedAt or PUT
    } catch (e) { if (!(e instanceof TypeError)) throw e; }
    finally { delete journalBusy[fightId]; }
  }
  // ---- after a fight (Oliver only, private tier) -----------------------------------------------------------------
  // S.priv.after[fightId] = { next, log: [{ at, ans: 'fighting'|'notwarm' }], points, doneAt, sent, opId, opPoints }.
  function afterRec(id) { return S.priv.after[id] || (S.priv.after[id] = { next: null, log: [] }); }
  function afterSaved() { savePriv(); reschedule(); }
  function dueAfter() {
    if (!C.isInsightsUser(me())) return [];
    var now = Date.now();
    return list('fight_markers').filter(function (mk) {
      if (mk.deleted_at) return false;
      var at = C.afterNext(C.ms(mk.at), S.priv.after[mk.id], now);
      return at != null && at <= now;
    }).sort(function (a, b) { return C.ms(a.at) - C.ms(b.at); });
  }
  function answerAfter(id, ans) {
    var a = afterRec(id), now = Date.now();
    a.log.push({ at: now, ans: ans });
    a.next = now + 86400000;
    afterSaved();
  }
  function saveAfter(id, points) {
    var a = afterRec(id);
    a.points = points; a.next = null; a.doneAt = a.doneAt || Date.now();
    afterSaved();
    fightPoints();
  }
  // What the box should hold for this fight: a deleted fight counts for nothing.
  function afterDesired(id) { return S.rows.fight_markers[id].deleted_at ? 0 : S.priv.after[id].points; }
  function afterUnsent(id) { var a = S.priv.after[id]; return !!(a && a.doneAt && S.rows.fight_markers[id] && afterDesired(id) !== a.sent); }
  // Level-based sync with the box's /fight-points: first take what the server already has (so the web copy and the phone agree),
  // then send every done record whose value differs from what was last accepted. One run at a time, so a stale GET can never
  // overwrite a value this page sent after it; a change made while a request is out is picked up by the same run.
  var fpBusy = false;
  async function syncFightPoints() {
    if (!cfg.boxUrl || !S.session || !C.isInsightsUser(me()) || fpBusy || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    fpBusy = true;
    try {
      await ensureFresh();
      var auth = { Authorization: 'Bearer ' + S.session.access_token };
      var g = await netFetch(cfg.boxUrl + '/fight-points', { headers: auth });
      if (g.status === 200) {
        var body; try { body = await g.json(); } catch (e) { throw new Error('fight-points: unreadable body'); }
        var changed = false;
        body.points.forEach(function (p) {
          var mk = S.rows.fight_markers[p.fightId], a = S.priv.after[p.fightId];
          if ((mk && mk.deleted_at) || afterUnsent(p.fightId) || (a && a.doneAt && a.points === p.points && a.sent === p.points)) return;
          a = afterRec(p.fightId);
          a.points = a.sent = p.points; a.next = null; a.doneAt = a.doneAt || Date.now();
          changed = true;
        });
        if (changed) afterSaved();
      }
      var refused = {};
      for (;;) {
        var id = Object.keys(S.priv.after).filter(function (k) { return afterUnsent(k) && refused[k] !== afterDesired(k); })[0];
        var m = myMember();
        if (!id || !m) return;
        var a = S.priv.after[id], value = afterDesired(id), mk = S.rows.fight_markers[id];
        if (a.opPoints !== value) { a.opPoints = value; a.opId = uuid(); savePriv(); }
        var opId = a.opId;
        await persistNow(); // the value and its opId are on disk before the request can be seen by the box
        var r = await netFetch(cfg.boxUrl + '/fight-points', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, auth),
          body: JSON.stringify({ fightId: id, date: C.localDay(C.ms(mk.at), m.tz || S.couple.tz), points: value, opId: opId }) });
        if (!r.ok) { refused[id] = value; continue; }
        S.priv.after[id].sent = value;
        savePriv();
      }
    } catch (e) { if (!e.offline) throw e; }
    finally { fpBusy = false; }
  }
  // A failure never blocks or reverts the UI: the record stays unsent and the next boot / foreground / online / save retries.
  function fightPoints() { return syncFightPoints().catch(function (e) { console.error('cycle fight points failed:', e); }); }

  // GET /followups: same gates and same silence as /checkins (404 for anyone but Oliver on his tailnet: nothing is set, nothing shown). A 502 (box's to-do
  // service down) leaves the cache as is. Items are cached under S.priv.followups[fightId]; box vents merge once into S.priv.vents. Never St.insert / outbox.
  var followupBusy = {};
  async function followups(fightId) {
    if (!cfg.boxUrl || !S.session || followupBusy[fightId] || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    followupBusy[fightId] = true;
    try {
      await ensureFresh();
      var r = await fetch(cfg.boxUrl + '/followups?fight=' + encodeURIComponent(fightId), { headers: { Authorization: 'Bearer ' + S.session.access_token } });
      if (r.status !== 200) return;
      var body; try { body = await r.json(); } catch (e) { throw new Error('followups: unreadable body'); } // never the parser's message: it can quote the text
      var changed = !S.priv.followupsOk || JSON.stringify((S.priv.followups[fightId] || {}).items) !== JSON.stringify(body.items);
      S.priv.followups[fightId] = { at: Date.now(), items: body.items };
      S.priv.followupsOk = true;
      body.vents.forEach(function (v) {
        if (S.priv.ventImported[v.id]) return;
        S.priv.ventImported[v.id] = true; changed = true;
        S.priv.vents.push({ id: v.id, fight_marker_id: fightId, body: v.body, created_at: v.created_at });
      });
      if (changed) savePriv();
    } catch (e) { if (!(e instanceof TypeError)) throw e; }
    finally { delete followupBusy[fightId]; }
  }
  // GET /nudges/inbox: Oliver's box-delivered Me nudges, same gates and silence as /followups (404 for anyone else, nothing set or shown). Each item merges
  // once into S.priv.nudges (nudgeImported[id] keeps a deleted one gone). Private tier: never St.insert / outbox; the body is never logged.
  var nudgeInboxBusy = false;
  async function nudgeInbox() {
    if (!cfg.boxUrl || !S.session || nudgeInboxBusy || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    nudgeInboxBusy = true;
    try {
      await ensureFresh();
      var r = await fetch(cfg.boxUrl + '/nudges/inbox', { headers: { Authorization: 'Bearer ' + S.session.access_token } });
      if (r.status !== 200) return;
      var body; try { body = await r.json(); } catch (e) { throw new Error('nudgeInbox: unreadable body'); } // never the parser's message: it can quote the text
      var changed = false;
      body.nudges.forEach(function (n) {
        if (S.priv.nudgeImported[n.id]) return;
        S.priv.nudgeImported[n.id] = true; changed = true;
        S.priv.nudges.push({ id: n.id, body: n.body, pinned: false, sort_order: S.priv.nudges.reduce(function (m, x) { return Math.max(m, x.sort_order); }, -1) + 1,
          archived_at: null, created_at: n.created_at, updated_at: n.created_at, deleted_at: null });
      });
      // Check-ins scheduled from the box ({id, text, q, short, at, created_at}): each becomes a custom check-in once, asked at `at`.
      var asks = (body.checkins || []).filter(function (c) { return !S.priv.chatUpsets[c.id]; });
      asks.forEach(function (c) {
        S.priv.chatUpsets[c.id] = true; changed = true;
        S.priv.upsets.push({ id: c.id, created_at: c.created_at, updated_at: c.created_at, step: 'dump', dump: c.text, short: c.short, q: c.q, firstAt: c.at, her: '', need: '', done_at: c.created_at, quick: true, checks: [], from: 'home',
          routed: { fightId: null, todoIds: [], issueId: null, talk: false }, follow: { at: null, hours: 0, done: null }, sug: null, log: [{ at: c.created_at, kind: 'created' }, { at: c.created_at, kind: 'done' }] });
      });
      if (changed) savePriv();
      if (asks.length) reschedule();
    } catch (e) { if (!(e instanceof TypeError)) throw e; }
    finally { nudgeInboxBusy = false; }
  }
  // ---- talk -----------------------------------------------------------------------------------
  // One turn of the spoken fight conversation. Throws (with .status for HTTP failures) so the UI can keep the person's
  // words on screen and offer Retry; a fetch TypeError means offline.
  // ---- Insights: Oliver's private chat. The conversations live on the box (never Supabase); this device keeps a cache in kv so
  // the list and the open chat paint offline. The box answers 403 to anyone but Oliver, and the tab never renders for others. ----
  var insC = null; // { convs: [{id,title,updated_at}], byId: { id: conversation } }
  async function insLoad() {
    if (insC) return insC;
    insC = JSON.parse((await kv.get('ins.' + me())) || 'null') || { convs: [], byId: {} };
    if (!insC.x) insC.x = {};
    if (!insC.th) insC.th = { convs: [], byId: {} }; // the therapist's chats, read-only, same cache file as his own
    return insC;
  }
  function insSave() { return kv.set('ins.' + me(), JSON.stringify(insC)); }
  // `ms` bounds the wait; a timeout or a dead link then rejects with .offline.
  async function insBox(method, path, body, ms) {
    await ensureFresh();
    var ctl = ms ? new AbortController() : null, timer = ms ? setTimeout(function () { ctl.abort(); }, ms) : 0;
    try {
      var r = await fetch(cfg.boxUrl + path, { method: method, signal: ctl ? ctl.signal : undefined, headers: Object.assign({ Authorization: 'Bearer ' + S.session.access_token }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
      if (!r.ok) { var e = new Error('insights failed: HTTP ' + r.status); e.status = r.status; throw e; }
      return await r.json();
    } catch (err) {
      if (err.name === 'AbortError') { var t = new Error('insights failed: no reply'); t.offline = true; t.timeout = true; throw t; }
      if (err instanceof TypeError) err.offline = true;
      throw err;
    } finally { clearTimeout(timer); }
  }
  // Chat renames and deletes not yet on the box go over whatever the box lists, so they do not come back.
  function insPending(list) {
    var ops = S.outbox.filter(function (o) { return o.table === 'insights'; });
    return list.filter(function (c) { return !ops.some(function (o) { return o.op === 'insdel' && o.id === c.id; }); })
      .map(function (c) { var ren = ops.filter(function (o) { return o.op === 'insren' && o.id === c.id; }).pop(); return ren ? Object.assign({}, c, ren.patch) : c; });
  }
  function insQueue(o) {
    // A newer rename, or the delete, replaces what was still waiting for this chat.
    S.outbox.filter(function (x) { return x.table === 'insights' && x.id === o.id && x.op === 'insren' && !x.inflight; }).forEach(function (x) { finished(x.k); S.outbox.splice(S.outbox.indexOf(x), 1); });
    queueOp(o); retryPush(); emit();
    // Sent at once, as before it was queued: the 400 ms debounce is for typing, a rename or delete is one tap.
    return persistNow().then(function () { sync(); });
  }
  // Pinned chats first, then newest: the same order the box lists them in.
  function insSort() { insC.convs.sort(function (a, b) { return (!!b.pinned - !!a.pinned) || (b.updated_at < a.updated_at ? -1 : b.updated_at > a.updated_at ? 1 : 0); }); }
  var ins = {
    cache: insLoad,
    ready: function () { return !!insC; },
    convs: function () { return insC.convs; },
    // Optimistic local edits: the UI mutates insC through these and they persist at once, before any network round-trip.
    local: function (id) { return insC.byId[id] || null; },
    putLocal: function (conv) {
      insC.byId[conv.id] = conv;
      var row = { id: conv.id, title: conv.title, updated_at: conv.updated_at, pinned: !!conv.pinned, model: conv.model || null, gem: conv.gem || null };
      var i = insC.convs.findIndex(function (c) { return c.id === conv.id; });
      if (i < 0) insC.convs.unshift(row); else insC.convs[i] = row;
      insSort();
      return insSave();
    },
    // Pin / model are per-chat settings: the row and the open copy change together, before the box is told.
    setLocal: function (id, key, val) { var c = insC.byId[id], row = insC.convs.find(function (x) { return x.id === id; }); if (c) c[key] = val; if (row) row[key] = val; insSort(); return insSave(); },
    renameLocal: function (id, title) { var c = insC.byId[id], row = insC.convs.find(function (x) { return x.id === id; }); if (c) c.title = title; if (row) row.title = title; return insSave(); },
    dropLocal: function (id) { delete insC.byId[id]; insC.convs = insC.convs.filter(function (c) { return c.id !== id; }); return insSave(); },
    // Server list replaces the cache list, except conversations that only exist here (a first question still being answered).
    refreshList: async function () {
      var r = await insBox('GET', '/insights/conversations'), mine = insC.convs.filter(function (c) { return insC.byId[c.id] && insC.byId[c.id].local && !r.conversations.some(function (x) { return x.id === c.id; }); });
      insC.convs = mine.concat(insPending(r.conversations));
      insSort();
      await insSave();
    },
    // Esme's therapist's chats (read-only for Oliver, the box serves them under /insights/therapist/*). Cached like his own so the list and an opened thread paint at once.
    therConvs: function () { return insC.th.convs; },
    therLocal: function (id) { return insC.th.byId[id] || null; },
    therRefreshList: async function () { var r = await insBox('GET', '/insights/therapist/conversations'); insC.th.convs = r.conversations; await insSave(); },
    therRefreshOne: async function (id) { insC.th.byId[id] = await insBox('GET', '/insights/therapist/conversations/' + id); await insSave(); },
    // The box's copy of a chat without touching the local one ({busy} says an answer is still being made); null when the box has no such chat.
    peek: async function (id) { try { return await insBox('GET', '/insights/conversations/' + id, null, cfg.insPeekMs || 20000); } catch (e) { if (e.status === 404) return null; throw e; } },
    refreshOne: async function (id) {
      var c = await insBox('GET', '/insights/conversations/' + id), old = insC.byId[id];
      // The box does not keep an answer's thinking log; this device's copy is carried over to the same message.
      if (old) c.messages.forEach(function (m, i) { var o = old.messages[i]; if (o && o.thought && o.role === m.role && o.text === m.text) m.thought = o.thought; });
      var row = insPending([c])[0]; if (!row) return; insC.byId[id] = row; return insSave();
    },
    // Streams the answer. `on` gets each SSE event ({t: start|d|reset|done|title|error}); resolves with the done event. A 4xx/5xx before any
    // output rejects with .status like every other box call; a stream that ends without done (connection dropped, box error) rejects too:
    // the box keeps going and saves the answer, so the next open of the chat picks it up.
    send: async function (p, on) {
      await ensureFresh();
      // Nothing heard for a while: ask the box. Still working = keep waiting; otherwise (or no reply) give the request up.
      var ctl = new AbortController(), timer = 0, done = null, idle = cfg.insIdleMs || 45000;
      var arm = function (ms) { clearTimeout(timer); timer = setTimeout(check, ms); };
      var check = function () { ins.peek(p.conversation_id).then(function (c) { if (c && c.busy) arm(idle); else ctl.abort(); }, function () { ctl.abort(); }); };
      arm(p.images ? idle * 3 : idle); // photos take a while to go up
      try {
      var r = await fetch(cfg.boxUrl + '/insights', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.session.access_token }, body: JSON.stringify(p) });
      if (!r.ok) { var e = new Error('insights failed: HTTP ' + r.status); e.status = r.status; e.busy = r.status === 429 && (await r.json()).error === 'busy'; throw e; }
      var reader = r.body.getReader(), dec = new TextDecoder(), buf = '', err = null;
      for (;;) {
        var x = await reader.read();
        if (x.done) break;
        arm(idle);
        buf += dec.decode(x.value, { stream: true });
        var parts = buf.split('\n\n'); buf = parts.pop();
        parts.forEach(function (l) { var ev = JSON.parse(l.replace(/^data: /, '')); if (ev.t === 'done') done = ev; if (ev.t === 'error') err = ev.error; on(ev); });
      }
      if (err) throw new Error('insights failed: ' + err);
      if (!done) { var se = new Error('insights failed: stream ended'); se.offline = true; throw se; } // the connection dropped; the box may still be answering
      return done;
      } catch (e2) {
        if (e2.name !== 'AbortError') throw e2;
        if (done) return done; // only the title was still to come
        var te = new Error('insights failed: no reply'); te.offline = true; te.timeout = true; throw te;
      } finally { clearTimeout(timer); }
    },
    // A sent photo in full: fetched with the login, shown from a blob url (an <img src> cannot send the Authorization header).
    image: async function (convId, imgId) {
      await ensureFresh();
      var r = await fetch(cfg.boxUrl + '/insights/images/' + convId + '/' + imgId, { headers: { Authorization: 'Bearer ' + S.session.access_token } });
      if (!r.ok) { var e = new Error('insights failed: HTTP ' + r.status); e.status = r.status; throw e; }
      return URL.createObjectURL(await r.blob());
    },
    // Private gallery (Oliver only): the list of photo names, and each photo as a blob url, kept in memory so re-opening the screen is instant.
    hot: async function () {
      await ensureFresh();
      var r = await fetch(cfg.boxUrl + '/insights/hot', { headers: { Authorization: 'Bearer ' + S.session.access_token } });
      if (!r.ok) { var e = new Error('insights failed: HTTP ' + r.status); e.status = r.status; throw e; }
      return (await r.json()).photos;
    },
    hotImage: function (name) {
      if (!hotBlobs[name]) hotBlobs[name] = (async function () {
        await ensureFresh();
        var r = await fetch(cfg.boxUrl + '/insights/hot/' + name, { headers: { Authorization: 'Bearer ' + S.session.access_token } });
        if (!r.ok) { var e = new Error('insights failed: HTTP ' + r.status); e.status = r.status; throw e; }
        return URL.createObjectURL(await r.blob());
      })().catch(function (e) { delete hotBlobs[name]; throw e; });
      return hotBlobs[name];
    },
    stop: function (id) { return insBox('POST', '/insights/stop', { conversation_id: id }); },
    texts: function (id) { return insBox('POST', '/insights/texts', { conversation_id: id }); },
    // Delivers a message sent mid-answer into the running answer; addId makes a retried POST a no-op on the box. 404/409 = not delivered (the UI queues it).
    interject: function (id, addId, text) { return insBox('POST', '/insights/interject', { conversation_id: id, id: addId, message: text }); },
    pin: function (id, pinned) { return insBox('PATCH', '/insights/conversations/' + id, { pinned: pinned }); },
    setModel: function (id, model) { return insBox('PATCH', '/insights/conversations/' + id, { model: model }); },
    select: function (id, index, ver) { return insBox('PATCH', '/insights/conversations/' + id, { select: { index: index, ver: ver } }); },
    search: function (q) { return insBox('GET', '/insights/conversations?q=' + encodeURIComponent(q)).then(function (r) { return Object.assign({}, r, { conversations: insPending(r.conversations) }); }); },
    // Generative-UI blocks. datasets(): the box's precomputed numbers for charts/tables (cached in kv so an offline chat still draws).
    // bstate(): one tick / technique status on a message, persisted on the box. trial(): a technique card's Try / Worked / Didn't.
    dsCached: function () { return insC && insC.ds || null; },
    datasets: async function () { var r = await insBox('GET', '/insights/datasets'); insC.ds = r; await insSave(); return r; },
    bstate: function (id, b) { return insBox('PATCH', '/insights/conversations/' + id, { bstate: b }); },
    trial: function (techId, verdict) { return insBox('POST', '/insights/techniques/' + encodeURIComponent(techId) + '/trial', { verdict: verdict }); },
    // Deep research jobs (box: research.mjs). goDeeper starts one for answer `index`; jobs(convId) lists a chat's jobs with their status.
    goDeeper: function (id, index) { return insBox('POST', '/insights/research', { conversation_id: id, index: index }); },
    jobs: function (convId) { return insBox('GET', '/insights/research?conversation_id=' + encodeURIComponent(convId)); },
    jobCancel: function (jobId) { return insBox('POST', '/insights/research/' + jobId + '/cancel', {}); },
    jobRetry: function (jobId) { return insBox('POST', '/insights/research/' + jobId + '/retry', {}); },
    // Voice mode: one sentence of an answer -> mp3 blob (null when there was nothing to say).
    tts: async function (text) {
      await ensureFresh();
      var r = await fetch(cfg.boxUrl + '/insights/tts', { method: 'POST', headers: { Authorization: 'Bearer ' + S.session.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: text }) });
      if (r.status === 204) return null;
      if (!r.ok) throw new Error('speech failed: HTTP ' + r.status);
      return r.blob();
    },
    // Through the durable outbox: they survive offline and a reload.
    rename: function (id, title) { return insQueue({ op: 'insren', table: 'insights', id: id, patch: { title: title } }); },
    remove: function (id) { return insQueue({ op: 'insdel', table: 'insights', id: id, patch: { id: id } }); },
    // Batch A lists (gems, techniques, rules, lessons, changelog, Rita text, follow-up) cache in insC.x so every page paints offline.
    x: function (k) { return insC.x[k]; },
    setX: function (k, v) { insC.x[k] = v; return insSave(); },
    loadX: async function (k, path) { var r = await insBox('GET', path); insC.x[k] = r[k]; await insSave(); return r[k]; },
    call: insBox,
    newId: function () { return uuid(); }
  };
  async function talk(payload) {
    await ensureFresh();
    var r = await fetch(cfg.boxUrl + '/talk', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.session.access_token }, body: JSON.stringify(payload) });
    if (!r.ok) { var e = new Error('talk failed: HTTP ' + r.status); e.status = r.status; throw e; }
    return r.json();
  }
  // I'm upset: suggested to-do titles for the partner from the her/need answers only (never the dump). Same error contract as talk.
  async function upsetSuggest(payload) {
    await ensureFresh();
    var r = await fetch(cfg.boxUrl + '/upset/suggest', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.session.access_token }, body: JSON.stringify(payload) });
    if (!r.ok) { var e = new Error('suggest failed: HTTP ' + r.status); e.status = r.status; throw e; }
    return r.json();
  }
  // ---- complaints (shake to complain) ---------------------------------------------------------
  // Queued in kv before any network call so a complaint survives offline and app kills; flushComplaints sends the queue
  // oldest-first (on add, boot and foreground). The box is idempotent on opId, so a resend after a lost reply is harmless.
  // A 4xx other than 401/429 will never succeed, so it is dropped and logged; anything else stays queued.
  var complaintsKey = function () { return 'complaints.' + S.session.user.id; };
  var complainBusy = false;
  async function complain(entry) {
    var q = JSON.parse((await kv.get(complaintsKey())) || '[]');
    q.push(Object.assign({ opId: uuid(), at: new Date().toISOString() }, entry));
    await kv.set(complaintsKey(), JSON.stringify(q));
    return flushComplaints();
  }
  async function flushComplaints() {
    if (!cfg.boxUrl || !S.session || complainBusy) return;
    complainBusy = true;
    try {
      var q = JSON.parse((await kv.get(complaintsKey())) || '[]');
      while (q.length) {
        await ensureFresh();
        var r;
        try {
          r = await fetch(cfg.boxUrl + '/complain', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.session.access_token }, body: JSON.stringify(q[0]) });
        } catch (e) { if (e instanceof TypeError) return; throw e; }
        if (!r.ok && (r.status >= 500 || r.status === 401 || r.status === 429)) return;
        if (!r.ok) logErr('complain', new Error('complaint dropped: HTTP ' + r.status));
        q.shift();
        await kv.set(complaintsKey(), JSON.stringify(q));
      }
    } finally { complainBusy = false; }
  }
  // Stops the recording and returns its transcript ('' when nothing was said). The box forwards the clip to Deepgram and keeps
  // nothing; a fetch TypeError means offline (same convention as talk).
  // With `meta` ({field, key}) the clip is first saved in kv (meta.id names it), because the page may die before the upload
  // ends; the shell then deletes its own file (speechAck) only after that write. The caller calls clipDone(meta.id) once the
  // words sit in a field or draft; a failed upload leaves it there for recoverClips(). Without `meta` (Talk) the shell's file
  // is acked once the upload answered, and a failed upload leaves it for importOrphans().
  // recLive: a recording is running or being stopped. speech.orphans can list its half-written file, and importing + acking that
  // deletes the recording under the speaker (2026-12-27: a retry timer fired mid-message), so importOrphans() stays away meanwhile.
  var clipsKey = 'voiceclips', clipsInflight = {}, nativeHeld = {}, recLive = false;
  async function clipsGet() { return JSON.parse((await kv.get(clipsKey)) || '[]'); }
  // Every change to the clip list goes through here, one at a time: two overlapping read-then-write calls would drop a clip.
  var clipsTail = Promise.resolve();
  function clipsChange(fn) {
    var run = clipsTail.then(async function () { await kv.set(clipsKey, JSON.stringify(fn(await clipsGet()))); });
    clipsTail = run.catch(function () {}); // the caller gets the error; the next change still runs
    return run;
  }
  async function transcribe(meta) {
    var rec;
    try { rec = await native.speechStop(); } finally { recLive = false; }
    if (!rec) throw new Error('Recording lost'); // never silent: the person just spoke
    if (rec.id) nativeHeld[rec.id] = true; // before any await: the orphan sweep must not take this file as its own
    try {
      if (meta) {
        meta.id = Date.now() + '-' + Math.random().toString(36).slice(2);
        await clipsChange(function (q) { return q.concat({ id: meta.id, nid: rec.id, audio: rec.audio, mime: rec.mime, field: meta.field, key: meta.key, dur: meta.dur, go: meta.go }); });
        clipsInflight[meta.id] = true;
        if (rec.id) await ackNative(rec.id);
      }
      var text;
      try { text = await uploadClip(rec); } catch (e) { if (meta) clipRelease(meta.id); throw e; }
      // An empty transcript is a failure, never a reason to drop the clip: it stays kept with Retry / Discard (2026-12-17 a
      // 422 'no speech' auto-deleted a whole voice message).
      if (meta && !text) { clipRelease(meta.id); throw new Error('No words heard'); }
      // Talk with nothing heard: shell 6 keeps the acked file 30 days; an older one would delete it, so there it stays un-acked.
      if (!meta && rec.id && (text || await shellVersion() >= 6)) await ackNative(rec.id);
      return text;
    } finally { if (rec.id) delete nativeHeld[rec.id]; }
  }
  // A failed ack leaves the file for the next orphan sweep, which acks it again once it sees the kv copy.
  function ackNative(id) { return native.speechAck(id).catch(function (e) { logErr('voice ack', e); }); }
  // Clips the shell kept that this page never saved or acked (the page died between stop and the kv write, or Talk's upload
  // failed): saved in kv like a dictated clip and acked, so recoverClips() transcribes them. They belong to no surface, so
  // their words go to `target` ({field, key}: the caller picks the latest fight's note draft; null leaves them on disk). Only shells that know speech.orphans (4+) are asked.
  // This build's CycleShellVersion, 0 in a browser. Apps too old for app.info reject it and read as 0.
  var shellP = null;
  function shellVersion() {
    if (!hasNative) return Promise.resolve(0);
    return shellP || (shellP = bridge('app.info').then(function (info) { return info ? +info.shell : 0; }, function () { return 0; }));
  }
  // Puts a kept recording back as a saved clip for {field, key}. No nid: the shell's copy stays where it is, so nothing is acked.
  // The id starts with the time it was recorded (for the label); `kept` stops a second Restore from adding it twice.
  async function clipRestore(rec, target) {
    var got = await native.speechKeptRead(rec.id);
    await clipsChange(function (q) {
      if (q.some(function (c) { return c.kept === rec.id; })) return q;
      return q.concat({ id: rec.at + '-' + Math.random().toString(36).slice(2), kept: rec.id, audio: got.audio, mime: got.mime, field: target.field, key: target.key, dur: rec.seconds == null ? null : Math.round(rec.seconds) });
    });
  }
  async function importOrphans(target) {
    if (!hasNative || !target || recLive) return;
    if (await shellVersion() < 4) return;
    var orphans = await native.speechOrphans();
    if (recLive) return; // a recording began while the list was fetched and may be in it
    for (var i = 0; i < orphans.length; i++) {
      var o = orphans[i];
      if (nativeHeld[o.id]) continue;
      await clipsChange(function (q) {
        if (q.some(function (c) { return c.nid === o.id; })) return q;
        return q.concat({ id: Date.now() + '-' + Math.random().toString(36).slice(2), nid: o.id, audio: o.audio, mime: o.mime, field: target.field, key: target.key });
      });
      await native.speechAck(o.id);
    }
  }
  async function uploadClip(rec) {
    await ensureFresh();
    var bin = atob(rec.audio), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var r, ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, cfg.transcribeTimeoutMs || 90000);
    // A box that is down behind the Funnel can hang the request forever (2026-12-06): the clip then stays in clipsInflight, so
    // it is never stranded and shows no Retry. The timeout turns the hang into the Offline error, which keeps the clip with Retry.
    try {
      r = await fetch(cfg.boxUrl + '/transcribe', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': rec.mime, Authorization: 'Bearer ' + S.session.access_token }, body: new Blob([bytes], { type: rec.mime }) });
    } catch (e) {
      if (e instanceof TypeError || e.name === 'AbortError') throw new Error('Offline');
      throw e;
    } finally { clearTimeout(timer); }
    if (r.status === 422) return '';
    if (!r.ok) throw new Error('Transcription failed');
    return (await r.json()).text;
  }
  function clipDone(id) { return clipsChange(function (q) { return q.filter(function (c) { return c.id !== id; }); }).finally(function () { clipRelease(id); }); }
  // A transcribed clip stays in clipsInflight until its words are saved (clipDone) or the caller gives up on it: a foreground or
  // `online` in between would otherwise transcribe it again and add the words twice.
  function clipRelease(id) { delete clipsInflight[id]; }
  // Saved clips whose upload is not running in this page: left by a page that died, or by a failed upload.
  async function strandedClips() { return (await clipsGet()).filter(function (c) { return !clipsInflight[c.id]; }); }
  // ---- local notifications -----------------------------------------------------------------
  // Everything the shell must have scheduled is derived from state on every change; ids that
  // were scheduled before but are no longer wanted are cancelled. Native replaces a re-used id.
  // 'checkin' is the id an older build scheduled; it is not wanted, so the first reschedule cancels it.
  var scheduledIds = ['checkin'], reschedTimer = 0, scheduleFailed = {}, legacySwept = {};
  // A fight logged with no note gets one reminder, fnote-<fight>-0, 6 hours after logging (see wanted()). Earlier builds
  // scheduled more: fnote-<fight>-0..2 (30 min after logging, then daily), and before 2026-11-04 one every 2 hours with k
  // counting every slot since logging, so ids ran well past 2. scheduledIds lives in memory only, so those ids are unknown
  // after an update and would still fire (Oliver got one at 14:36 for a fight logged at 00:06). Once per fight per launch,
  // every id an earlier build could have used is marked as scheduled, so rescheduleNow cancels all that are not wanted.
  // k starts at 0 on purpose: -0 is kept when wanted() still asks for it (and re-scheduling it replaces the old 30-min time),
  // and cancelled when it is not. Cancelling an id iOS never had is a no-op.
  function sweepLegacyFightNotes(now) {
    (S.priv ? S.priv.fights : []).forEach(function (f) {
      if (!f.logged_at || legacySwept[f.id]) return;
      legacySwept[f.id] = true;
      // The 2-hourly build topped up 6 asks ahead of now, so k reached (elapsed slots) + 6 plus the skipped night slots; +12 covers that.
      var maxK = Math.ceil((now - f.logged_at) / (2 * 3600000)) + 12;
      for (var k = 0; k <= maxK; k++) scheduledIds.push('fnote-' + f.id + '-' + k);
    });
  }
  function reschedule() { clearTimeout(reschedTimer); reschedTimer = setTimeout(rescheduleNow, 200); }
  function wanted() {
    var out = [], m = myMember(), now = Date.now();
    if (!m || !S.couple) return out;
    // At held_until exactly, never clamped to now: a hold that has ended is refused by native as "not in the future" and stays in
    // scheduledIds, so its delivered alert is kept and not re-sent. Clamping to now+1s re-fired "Still send?" on every 5s sync.
    list('items').forEach(function (i) {
      if (i.sender_id === me() && i.status === 'held' && !i.deleted_at)
        out.push({ id: 'held-' + i.id, at: C.ms(i.held_until), title: i.origin === 'issue' ? 'Do you still want to send this?' : 'Still send?', body: i.origin === 'issue' ? i.body : i.kind.charAt(0).toUpperCase() + i.kind.slice(1), route: 'held/' + i.id });
    });
    // A to do I scheduled for myself appears for me at T. One my partner scheduled reaches
    // me as a remote push from the box at T, so a local notification here would be a duplicate.
    list('todos').forEach(function (t) {
      if (t.owner_id === me() && t.created_by === me() && !t.deleted_at && !t.done_at && !t.declined_at && C.isScheduled(t, now))
        out.push({ id: 'sched-' + t.id, at: C.ms(t.created_at), title: 'To do', body: t.title, route: 'todo' });
    });
    // An agreed to-do time rings on EVERY phone that has the row (both partners sync it, so no server push is needed). A proposal,
    // a cleared / changed / finished to-do or a past time is not wanted, so the next reschedule cancels it (wanted() is re-derived on every write).
    list('todos').forEach(function (t) {
      if (C.timeNotify(t, now)) out.push({ id: 'time-' + t.id, at: C.ms(t.time_at), title: 'To do', body: t.title, route: 'todo/' + t.id });
    });
    // Nudges: a synced send to me that is unopened with a future deliver_at, and my own Me nudges at theirs.
    // (The server hides a partner's send until deliver_at, so the first kind only appears under clock skew;
    // the real 8 am alert for a partner nudge is remote push, phase 2.)
    list('nudge_sends').forEach(function (n) {
      if (n.recipient_id === me() && !n.opened_at && !n.deleted_at && C.ms(n.deliver_at) > now)
        out.push({ id: 'nudge-' + n.id, at: C.ms(n.deliver_at), title: 'Reminder', body: n.body, route: 'nudge/' + n.id });
    });
    (S.priv ? S.priv.nudge_sends : []).forEach(function (n) {
      if (!n.opened_at && !n.deleted_at && C.ms(n.deliver_at) > now)
        out.push({ id: 'nudge-' + n.id, at: C.ms(n.deliver_at), title: 'Reminder', body: n.body, route: 'nudge/' + n.id });
    });
    // After a fight: Oliver is asked about every fight, whoever logged it, until he has given its points; everyone else keeps the
    // one follow-up on their own.
    if (C.isInsightsUser(me())) {
      if (S.priv) list('fight_markers').forEach(function (mk) {
        if (mk.deleted_at) return;
        var at = C.afterNext(C.ms(mk.at), S.priv.after[mk.id], now);
        if (at > now) out.push({ id: 'fu-' + mk.id, at: at, title: 'After the fight', body: 'Still fighting?', route: 'after/' + mk.id });
      });
    } else (S.priv ? S.priv.fights : []).forEach(function (f) {
      var at = f.at + 24 * 3600000;
      var mk = S.rows.fight_markers[f.id];
      if (mk && !mk.deleted_at && at > now && !f.followed && !mk.repaired_at) out.push({ id: 'fu-' + f.id, at: at, title: 'Follow up', body: 'How is it now?', route: 'log-followup' });
    });
    // A fight I logged with no note from me yet: one reminder 6 hours after logging (Oliver, 2026-11-10: nothing at logging
    // time, ask 6 hours later). It was 30 min then daily for two more days, and before that every 2 hours, both too much.
    // An ask that falls in 22:00-08:00 moves to the next 08:00 rather than being dropped. The id is fixed, so once the time
    // has passed it is gone for good. Fights logged before logged_at existed never ask.
    var tzF = m.tz || S.couple.tz;
    var hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: tzF, hourCycle: 'h23', hour: '2-digit' });
    function quietShift(at) {
      var h = +hourFmt.format(at);
      if (h >= 22) return C.zonedMs(C.addDays(C.localDay(at, tzF), 1), 8, 0, tzF);
      return h < 8 ? C.zonedMs(C.localDay(at, tzF), 8, 0, tzF) : at;
    }
    (S.priv ? S.priv.fights : []).forEach(function (f) {
      var mk2 = S.rows.fight_markers[f.id];
      if (!f.logged_at || !mk2 || mk2.deleted_at || list('fight_notes').some(function (n) { return n.fight_marker_id === f.id && n.author_id === me(); })) return;
      var at = quietShift(f.logged_at + 6 * 3600000);
      if (at > now) out.push({ id: 'fnote-' + f.id + '-0', at: at, title: 'Log fight', body: 'What happened?', route: 'fight/' + f.id });
    });
    // A follow-up on one of my own vents, still unanswered: the same words as fu-, never the vent's text. The vent being gone
    // (deleted or never mine) drops it. Same 22:00-08:00 shift as fnote-.
    var ventMine = {};
    (S.priv ? S.priv.vents : []).forEach(function (v) { ventMine[v.id] = true; });
    list('fight_vents').forEach(function (v) { if (v.author_id === me() && !v.deleted_at) ventMine[v.id] = true; });
    Object.keys(S.priv ? S.priv.ventFollow : {}).forEach(function (id) {
      var vf = S.priv.ventFollow[id], at = quietShift(C.ms(vf.at));
      if (!vf.done && ventMine[id] && at > now) out.push({ id: 'ventfu-' + id, at: at, title: 'Follow up', body: 'How is it now?', route: 'ventfu/' + id });
    });
    // An unfinished-follow-up upset: same words as ventfu-, never the written text.
    (S.priv ? S.priv.upsets : []).forEach(function (u) {
      if (!u.follow || !u.follow.at || u.follow.done || !u.done_at) return;
      var at = quietShift(C.ms(u.follow.at));
      if (at > now) out.push({ id: 'upsetfu-' + u.id, at: at, title: 'Follow up', body: 'How is it now?', route: 'upset/' + u.id });
    });
    // A quick-finished upset still on: "Still feeling this?" at the time C.upsetNextCheck gives. Not quiet-hours shifted (the first
    // ask is anchored to the logged time on purpose). Body is the logged clock time, never the dump. `category` gives the
    // notification its two buttons and `next` is what the shell schedules by itself when "Still feeling it" is tapped there.
    (S.priv ? S.priv.upsets : []).forEach(function (u) {
      var at = C.upsetNextCheck(u, tzF);
      if (at == null) return;
      // A custom check-in is a plain notification (its question as the title, no buttons), then C.upsetNags repeats it every 15 min
      // until answered or snoozed. The nags are wanted even once the first ask is past, which is why this branch sits above the
      // `at <= now` return.
      if (u.q) {
        var qn = { title: u.q, body: C.upsetCheckBody(u, tzF, 0), route: 'upset/' + u.id };
        if (at > now) out.push(Object.assign({ id: 'upsetchk-' + u.id, at: at }, qn));
        C.upsetNags(u, tzF, now).forEach(function (n) { out.push(Object.assign({ id: 'upsetchk-' + u.id + '-n' + n.k, at: n.at }, qn)); });
        return;
      }
      if (at <= now) return;
      out.push({ id: 'upsetchk-' + u.id, at: at, title: 'Still feeling this?', body: C.upsetCheckBody(u, tzF, C.upsetStills(u).length), route: 'upset/' + u.id,
        category: 'upsetcheck', upsetId: u.id, next: C.upsetNextPayload(u, tzF) });
    });
    // An unaccepted challenge for me: a 09:00 reminder (my timezone) on each of the next 7 days until I accept.
    var tz = m.tz || S.couple.tz;
    list('challenges').forEach(function (c) {
      if (c.for_user !== me() || c.accepted_at) return;
      for (var day = C.localDay(now, tz), n = 0; n < 7; day = C.addDays(day, 1)) {
        var at = C.zonedMs(day, 9, 0, tz);
        if (at <= now) continue;
        out.push({ id: 'chal-' + c.id + '-' + day, at: at, title: 'Challenge', body: c.name, route: 'challenge/' + c.id });
        n++;
      }
    });
    return out;
  }
  // ---- I'm upset check-in answers ---------------------------------------------------------------------------------
  // One answer ('still' | 'passed') onto a quick upset. Idempotent: the same {ans, at} twice is applied once, and a second 'passed' is
  // ignored, because the shell's notification buttons and the page can both deliver the same tap. Returns true when it changed anything.
  function upsetAnswer(id, ans, at) {
    var u = S.priv.upsets.filter(function (x) { return x.id === id; })[0];
    if (!u || !u.quick) return false;
    u.checks = u.checks || [];
    if (u.checks.some(function (c) { return c.ans === ans && c.at === at; })) return false;
    if (ans === 'passed' && C.upsetPassedAns(u)) return false;
    u.checks.push({ at: at, ans: ans });
    u.checks.sort(function (a, b) { return C.ms(a.at) - C.ms(b.at); });
    u.log.push({ at: at, kind: ans });
    u.log.sort(function (a, b) { return C.ms(a.at) - C.ms(b.at); });
    u.updated_at = at;
    return true;
  }
  // The shell stores each notification-button answer under its own key `upsetAnswers:<id>:<at>` (value {id, ans, at}); one key per
  // answer, not one shared list, so the shell's append and this drain never read-modify-write the same value. Applied answers are
  // removed key by key. A key for an upset that no longer exists is just removed.
  var drainingUpsets = false;
  async function drainUpsetAnswers() {
    if (drainingUpsets || !S.priv) return;
    drainingUpsets = true;
    try {
      var keys = await kv.keys('upsetAnswers:'), changed = false;
      for (var i = 0; i < keys.length; i++) {
        var a = JSON.parse(await kv.get(keys[i]));
        if (a && upsetAnswer(a.id, a.ans, a.at)) changed = true;
        await kv.set(keys[i], null);
      }
      if (changed) { persist(); emit(); reschedule(); }
    } finally { drainingUpsets = false; }
  }
  async function rescheduleNow() {
    if (!hasNative || !S.session) return;
    var w = wanted(), ids = w.map(function (x) { return x.id; }), fresh = false;
    sweepLegacyFightNotes(Date.now());
    for (var i = 0; i < scheduledIds.length; i++) if (ids.indexOf(scheduledIds[i]) < 0) await native.cancel(scheduledIds[i]);
    for (var j = 0; j < w.length; j++) {
      // A time that slipped into the past between wanted() and the bridge call is simply not scheduled; any other rejection is real.
      // One refused reminder must not cost the others after it, so the loop carries on. This runs after every sync (each 5s):
      // the empty follow-up body once rejected here on every pass, keeping a generic "Couldn't save" up for 24h with an empty
      // error log. So each distinct failure is logged and raised once, with a bar that names what failed.
      try { await native.schedule(w[j]); } catch (e) {
        var why = String(e && e.message || e);
        if (/not in the future/.test(why)) continue;
        var seen = w[j].id + ':' + why;
        if (scheduleFailed[seen]) continue;
        scheduleFailed[seen] = true;
        logErr('notify', e);
        fresh = true;
      }
    }
    scheduledIds = ids;
    if (fresh) throw new Error('Reminder not set');
  }
  function cancelAllNotifications() { scheduledIds.forEach(native.cancel); scheduledIds = []; }

  // ---- boot ------------------------------------------------------------------------------------
  async function boot() {
    var s = JSON.parse((await kv.get('session')) || 'null');
    // The chat cache is read before the first paint: a reload on a chat's address draws that chat at once, and a paint
    // without the cache threw, which also skipped the recovery of kept voice notes.
    if (s) { S.session = s; await loadUserData(s.user.id); await insLoad(); pullPriv().then(fightPoints); }
    window.addEventListener('online', function () { retryPush(); sync(); fightPoints(); flushSignoutReports().catch(function (e) { console.error('cycle sign-out report failed:', e); }); });
    // iOS can kill a backgrounded page without any later event: flush the 50ms debounce the moment the page leaves the screen.
    function flush() { if (S.session) persistNow().catch(function () {}); }
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flush();
      else checkLostSession().catch(function (e) { console.error('cycle sign-out report failed:', e); });
    });
    checkLostSession().catch(function (e) { console.error('cycle sign-out report failed:', e); });
    if (S.session) { native.permission(); sync(); }
  }

  return {
    S: S, boot: boot, on: on, emit: emit, uuid: uuid, me: me, partner: partner, myMember: myMember, list: list, get: get,
    signUp: signUp, signIn: signIn, signOut: signOut, createCouple: createCouple, joinCouple: joinCouple,
    kv: kv, sync: sync, syncNow: syncNow, insert: insert, patch: patch, upsert: upsert, savePriv: savePriv, native: native, creds: creds, reschedule: reschedule,
    nativeUpdateAvailable: nativeUpdateAvailable, updateRequired: updateRequired, cacheInstallUrl: cacheInstallUrl, openInstall: openInstall, talk: talk, ins: ins, checkins: checkins, fightJournal: fightJournal, fightPoints: fightPoints, dueAfter: dueAfter, answerAfter: answerAfter, saveAfter: saveAfter, followups: followups, nudgeInbox: nudgeInbox, upsetSuggest: upsetSuggest, upsetAnswer: upsetAnswer, drainUpsetAnswers: drainUpsetAnswers, transcribe: transcribe, uploadClip: uploadClip, clipDone: clipDone, importOrphans: importOrphans, strandedClips: strandedClips, complain: complain, flushComplaints: flushComplaints, flushSignoutReports: flushSignoutReports, canTalk: !!cfg.boxUrl, api: api, logErr: logErr, errLogText: errLogText, deadLetterText: deadLetterText, dismissDeadLetter: dismissDeadLetter, retryPush: retryPush, abortInflight: abortInflight, notSent: notSent, rawExport: rawExport, persistNow: persistNow, persist: persist, hasNative: hasNative, backup: backup, pullPriv: pullPriv, setPushToken: setPushToken, clipRelease: clipRelease, clipRestore: clipRestore, shellVersion: shellVersion
  };
})();
