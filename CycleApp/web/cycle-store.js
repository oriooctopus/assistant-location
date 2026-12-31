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
    // `origin` ({field, key}) is written down with the take's number BEFORE the recorder starts, so a page that dies mid-sentence
    // still knows which draft the orphaned file belongs to.
    speechStart: function (origin) {
      recLive = true;
      return startTake(origin || {}).catch(function (e) { recLive = false; throw e; });
    },
    speechStop: function () { return bridge('speech.stop'); },
    // ONLY a person's Cancel / Discard may call this: it is the one thing that throws a recording away.
    speechCancel: function () { var t = take; take = null; return bridge('speech.cancel').then(function () { return t && cancelSeq(t.install, t.seq); }).finally(function () { recLive = false; }); },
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
    deadLetters: [], errLog: [], sent: [], privDel: {}, notBacked: 0, missing: 0, items: [], persistError: null, journalError: null, clipsError: null, loaded: false, pushFails: 0, pushNextAt: 0, pushErr: null };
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
  // A queued write is on disk before anything else happens: the 50ms debounce is long enough for iOS to kill the page.
  // persistNow has already shown "Not saved" when it rejects.
  function flushNow() { persistNow().catch(function () {}); }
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
  var countSig = '';
  async function persistNow() {
    clearTimeout(persistTimer);
    try {
      var uid = me();
      // Read side by side: a page being killed gets no extra bridge round trip before its write.
      // The journal is read for a second desktop tab only (takeTheirs); the shell has one web view.
      var stored = (await Promise.all([adoptStoredSession(), uid && S.loaded ? kv.get('shared.' + uid) : null]))[1];
      // Read after the other awaits: a copy older than this tab's own last pass would be taken for the other tab's change.
      var pj = !hasNative && uid && S.loaded && S.priv ? await kv.get(privjKey()) : null;
      if (pj) takeTheirs(JSON.parse(pj));
      if (took) { took = false; emit(); }
      var jobs = [kv.set('session', JSON.stringify(S.session)), kv.set('lastUid', uid)];
      if (uid && S.loaded) {
        if (stored) mergeStored(JSON.parse(stored));
        jobs.push(kv.set('shared.' + uid, JSON.stringify({ couple: S.couple, members: S.members, rows: S.rows, cursors: S.cursors, outbox: S.outbox, done: S.done, deadLetters: S.deadLetters })));
        if (S.priv) jobs.push(kv.set('priv.' + uid, JSON.stringify(S.priv)));
        jobs.push(kv.set('errlog.' + uid, JSON.stringify(S.errLog)));
        jobs.push(kv.set('sent.' + uid, JSON.stringify(S.sent)));
      }
      await Promise.all(jobs);
      if (S.persistError) { S.persistError = null; emit(); }
      if (uid && S.loaded && S.priv) journalSoon();
      // A queued or refused entry came or went: the count and its rows follow.
      var sig = S.outbox.length + ':' + S.deadLetters.length;
      if (uid && S.loaded && sig !== countSig) { countSig = sig; countBacked().catch(function (e) { console.error('cycle count failed:', e); }); }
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
  // A link that drops while the reply is still arriving fails the body read, after netFetch has returned: that is offline too.
  function cutOff(e) { if (netDown(e)) e.offline = true; throw e; }
  async function gotrue(path, body) {
    var r = await netFetch(cfg.supabaseUrl + '/auth/v1' + path, { method: 'POST', headers: { apikey: cfg.supabaseAnonKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, true);
    var j = await r.json().catch(cutOff);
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
    var text = await r.text().catch(cutOff);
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
    seen = null;
    var doc = await kv.get('priv.' + uid);
    S.priv = JSON.parse(doc || 'null') || emptyPriv();
    // The document is gone but its journal is not: rebuild it, or this blank one would be journaled as the newer version.
    if (!doc) await restorePriv();
    S.errLog = JSON.parse((await kv.get('errlog.' + uid)) || 'null') || [];
    S.sent = JSON.parse((await kv.get('sent.' + uid)) || 'null') || [];
    migrateAffirmations();
    S.loaded = true;
    // Recordings an older page left carry no owner: they are this account's, and stay so after a switch.
    // Neither write may stop the app opening: the data is already loaded, so a full disk or a damaged ledger is shown and
    // nothing is overwritten.
    // Each has its own flag: a journal write that then works must not hide that the recordings could not be written.
    try {
      if ((await clipsGet()).some(function (c) { return !c.uid; })) await clipsChange(function (q) { return q.map(function (c) { return c.uid ? c : Object.assign(c, { uid: uid }); }); });
    } catch (e) { S.clipsError = 'Not saved'; logErr('load', e); emit(); }
    try {
      await journal(); // first run seeds the private records from the document as it stands
    } catch (e) { S.journalError = 'Not saved'; logErr('load', e); emit(); }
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
    S.loaded = false; S.deadLetters = []; S.sent = []; S.privDel = {}; seen = null; S.notBacked = 0; S.missing = 0; S.items = []; S.journalError = null; S.clipsError = null;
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
  function queueOp(o) { o.k = uuid(); o.v = 0; o.q = Date.now(); if (!navigator.onLine || S.pushErr) o.waited = true; S.outbox.push(o); }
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
        var kept = Object.assign({ sentAt: Date.now() }, o); delete kept.inflight;
        S.sent = S.sent.filter(function (x) { return x.sentAt > Date.now() - KEEP_MS; }).concat(kept);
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
      if (!err || err.offline || !S.session) { S.syncError = null; S.syncErrorStatus = null; S.syncErrorAt = null; }
      else { S.syncError = err.message; S.syncErrorStatus = err.status || null; S.syncErrorAt = S.syncErrorAt || Date.now(); S.syncWillPass = !!err.badReply || err.status >= 500 || err.status === 429 || err.status === 408; console.error('cycle sync failed:', err); logErr('sync', err); }
    } finally {
      S.syncing = false; persist(); emit(); reschedule();
      if (S.couple) registerPush();
      if (syncAgain) { syncAgain = false; scheduleSync(); }
    }
  }
  // Sync runs every 5 s, so a busy server or a captive portal usually clears by itself: it is only worth a bar after SYNC_BLIP_MS of
  // nothing but failures. A refusal (4xx) or a bug of ours will not pass and shows at once.
  var SYNC_BLIP_MS = 30000;
  function syncBlip() { return !!S.syncErrorAt && S.syncWillPass && Date.now() - S.syncErrorAt < SYNC_BLIP_MS; }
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
    S.deadLetters.splice(i, 1); S.items = S.items.filter(function (x) { return x.id !== id; }); S.notBacked = S.items.length; finished(id); persist(); emit();
  }

  // ---- writes -------------------------------------------------------------------------
  function insert(t, row) {
    S.rows[t][row.id] = row;
    queueOp({ op: 'insert', table: t, id: row.id, row: Object.assign({}, row) });
    retryPush();
    flushNow(); emit(); scheduleSync(); reschedule();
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
    flushNow(); emit(); scheduleSync(); reschedule();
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
    flushNow(); emit(); scheduleSync(); reschedule();
  }

  // ---- private tier --------------------------------------------------------------------
  var backupTimer = 0;
  function savePriv() {
    S.priv.savedAt = Date.now();
    flushNow(); emit();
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
      // PUT /backup only on a 404 from the records route, the one proof this is a server from before it. A server that has
      // the route counts any PUT as an old page still installed, so a timeout or a 500 there must not fall through to one.
      if (await sendPriv() !== 'old' || backupAllowed === false) return;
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
  // ---- private records --------------------------------------------------------------------------
  // The private document is backed up as add-only records, one per changed path, so no device can wipe another's entries
  // (a whole-document replace lost ten of them on 2026-12-19). 'privj.<uid>' holds: copy = the last journaled value of every
  // path with the (at, seq) that wrote it; rec = records not yet named by the server, plus named ones for 30 days.
  var KEEP_MS = 30 * 86400000;
  function privjKey() { return 'privj.' + me(); }
  async function ownerGet() { return kv.get('privOwner.' + me()); }
  function ownerSet(yes) { return kv.set('privOwner.' + me(), yes ? '1' : '0'); }
  function isIdList(v) { return Array.isArray(v) && v.every(function (x) { return x && typeof x === 'object' && typeof x.id === 'string'; }); }
  // Empty, or a container of only empties: what a blank or half-loaded document is made of.
  function hollow(v) { return v === '' || v === null || v === false || v === 0 || (typeof v === 'object' && Object.keys(v).every(function (k) { return hollow(v[k]); })); }
  // {path: json} using the contract's paths. fightJournal never leaves the device; savedAt is bookkeeping that changes every
  // save. An empty list or object is a path only when that path already held a plain value (queued = [] is a real edit);
  // otherwise a fresh phone would "clear" everyone else's entries by seeding its own emptiness.
  function flatten(doc, copy) {
    var out = {};
    function put(path, v) { if (v !== undefined && (v === false || v === 0 || !hollow(v) || (copy[path] && copy[path].j !== null))) out[path] = JSON.stringify(v); }
    Object.keys(doc).forEach(function (k) {
      var v = doc[k];
      if (k === 'fightJournal' || k === 'savedAt' || v === undefined) return;
      if (isIdList(v) && (v.length || copy[k + '#order'])) {
        if (!v.length) return; // entries leave only through privDelete
        v.forEach(function (x) { out[k + '/' + x.id] = JSON.stringify(x); });
        out[k + '#order'] = JSON.stringify(v.map(function (x) { return x.id; }));
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        Object.keys(v).forEach(function (e) { put(k + '/' + e, v[e]); });
      } else put(k, v);
    });
    return out;
  }
  // Appends a record for every path that differs from the journaled copy. A path that is merely ABSENT is never a deletion:
  // a blank or half-loaded document looks exactly like that. Only privDelete (a person removing something) makes one.
  // Drafts change on every keystroke and each record carries the whole text, so a draft gets a new record at most every
  // DRAFT_MS (20 minutes of typing was 1.3 MB of history, rewritten on every pass). The text itself is already on disk in
  // the document; only its copy to the server waits. `all` skips the wait: the page is closing, or a pull is about to merge.
  var DRAFT_MS = 10000, draftTimer = 0;
  function diffInto(j, doc, seeding, all) {
    takeTheirs(j);
    var now = Date.now(), at = seeding ? doc.savedAt || 0 : now, cur = flatten(doc, j.copy);
    // A document with nothing in it, where the journal holds entries, is a failed load and not a person's edit: record nothing.
    if (!Object.keys(S.privDel).length && Object.keys(cur).every(function (p) { return /#order$/.test(p) || hollow(JSON.parse(cur[p])); }) &&
      Object.keys(j.copy).some(function (p) { return j.copy[p].j !== null && !hollow(JSON.parse(j.copy[p].j)); })) return;
    function add(path, json, deleted) {
      j.seq++;
      // Never earlier than the value it replaces: a phone whose clock is behind would otherwise lose its own later edit.
      var when = !seeding && j.copy[path] ? Math.max(at, j.copy[path].at + 1) : at;
      var rec = { id: uuid(), seq: j.seq, path: path, value: deleted ? null : JSON.parse(json), at: when, q: now };
      if (deleted) rec.deleted = true;
      if (seeding) rec.seed = true;
      j.rec.push(rec);
      j.copy[path] = { j: deleted ? null : json, at: when, seq: j.seq, q: now };
    }
    var due = Infinity, wait = cfg.draftMs === undefined ? DRAFT_MS : cfg.draftMs;
    Object.keys(cur).forEach(function (path) {
      var had = j.copy[path];
      if (had && had.j === cur[path]) return;
      if (!all && !seeding && had && had.j !== null && /^drafts\//.test(path) && now - had.q < wait) due = Math.min(due, had.q + wait);
      else add(path, cur[path]);
    });
    clearTimeout(draftTimer);
    if (due !== Infinity) draftTimer = setTimeout(journalSoon, due - now);
    Object.keys(S.privDel).forEach(function (path) {
      Object.keys(j.copy).forEach(function (p) { if ((p === path || p.indexOf(path + '/') === 0) && !(p in cur) && j.copy[p].j !== null) add(p, null, true); });
    });
    S.privDel = {};
  }
  // Two tabs share the document and the journal but each holds its own S.priv. `seen` is what this tab and the journal held at its
  // last pass: a path the journal has moved since, which this tab has not touched, is the other tab's change and is taken in.
  // Anything this tab did change stays and is recorded as its edit. With one web view the journal never moves on its own.
  var seen = null, took = false;
  function takeTheirs(j) {
    if (!seen) return;
    var cur = flatten(S.priv, j.copy);
    var paths = Object.keys(j.copy).filter(function (p) {
      var t = j.copy[p].j;
      return t !== seen.copy[p] && cur[p] === seen.mine[p] && (t === null ? cur[p] !== undefined : t !== cur[p]);
    });
    var order = function (p) { return /#order$/.test(p); };
    paths.forEach(function (p) { seen.copy[p] = j.copy[p].j; seen.mine[p] = j.copy[p].j === null ? undefined : j.copy[p].j; });
    paths.filter(function (p) { return !order(p); }).forEach(function (p) { applyPath(S.priv, p, j.copy[p].j === null, JSON.parse(j.copy[p].j)); });
    paths.filter(order).forEach(function (p) { sortByIds(S.priv[p.slice(0, -6)], JSON.parse(j.copy[p].j)); });
    if (paths.length) took = true;
  }
  function remember(j) {
    var cur = flatten(S.priv, j.copy), mine = {}, copy = {};
    Object.keys(j.copy).forEach(function (p) { copy[p] = j.copy[p].j; });
    Object.keys(Object.assign({}, cur, copy)).forEach(function (p) {
      var shared = copy[p] === null ? undefined : copy[p];
      // Not journaled yet (a draft waiting its turn): still this tab's edit, so the older value stays the baseline.
      mine[p] = cur[p] === shared ? cur[p] : seen ? seen.mine[p] : shared;
    });
    seen = { mine: mine, copy: copy };
  }
  // One change to the journal at a time, across tabs too: two read-then-write passes would hand out the same seq twice.
  var privTail = Promise.resolve();
  function journalChange(fn) {
    var run = privTail.then(function () {
      var work = async function () {
        if (!me() || !S.loaded || !S.priv) return null;
        if (await ownerGet() === '0') return null; // not the backup account: nothing private is queued or sent
        var diffed = false, key = privjKey(), raw = await kv.get(key), j = raw ? JSON.parse(raw) : { seq: 0, copy: {}, rec: [], cursor: null };
        var res = await fn(j, !raw, function () { diffed = true; });
        var next = JSON.stringify(j);
        if (next !== raw) {
          try { await kv.set(key, next); }
          catch (e) { S.journalError = 'Not saved'; emit(); throw e; }
          if (S.journalError) { S.journalError = null; emit(); }
        }
        // Only once written: a baseline ahead of the journal would read a failed write as the other tab's change.
        if (diffed) remember(j);
        if (took) { took = false; merged(); }
        return res === undefined ? j : res;
      };
      return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('cycle.privj', work) : work();
    });
    privTail = run.catch(function () {});
    return run;
  }
  function journal(all) {
    return journalChange(function (j, fresh, diffing) {
      diffInto(j, S.priv, fresh, all);
      diffing();
      prune(j);
    }).then(countBacked);
  }
  // Held records go after 30 days. A held draft goes as soon as a newer held one of the same draft exists. A record the
  // server has not named is never dropped.
  function prune(j) {
    var newest = {};
    j.rec.forEach(function (r) { if (r.held) newest[r.path] = Math.max(newest[r.path] || 0, r.seq); });
    j.rec = j.rec.filter(function (r) { return !r.held || (r.held > Date.now() - KEEP_MS && !(/^drafts\//.test(r.path) && r.seq < newest[r.path])); });
  }
  var journalTimer = 0;
  // Debounced: drafts change on every keystroke, and the diff can run late without losing anything (the document is already on disk).
  function journalSoon() {
    clearTimeout(journalTimer);
    // While sends are failing the retry timer paces them (sendWait is set): each keystroke would otherwise send the whole backlog again.
    journalTimer = setTimeout(function () { journal().then(function () { if (!sendWait) return sendPriv(); }).catch(function (e) { logErr('journal', e); }); }, cfg.journalMs === undefined ? 1500 : cfg.journalMs);
  }
  // The person removed something from the private document. `path` is the contract path (or its container).
  function privDelete(path) { S.privDel[path] = true; journal().then(sendPriv).catch(function (e) { logErr('journal', e); }); }
  // A JSON body, or null for anything else (a Wi-Fi login page answering 200 with HTML is not a server reply).
  async function jsonOf(r) { try { return JSON.parse(await r.text()); } catch (e) { if (e instanceof SyntaxError) return null; throw e; } }
  function boxFetch(path, opts) {
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, cfg.transcribeTimeoutMs || 90000);
    opts = Object.assign({ signal: ctl.signal }, opts);
    opts.headers = Object.assign({ Authorization: 'Bearer ' + S.session.access_token }, opts.headers);
    return fetch(cfg.boxUrl + path, opts).finally(function () { clearTimeout(timer); });
  }
  // Offline and timeouts are routine here: the record simply stays queued and is counted.
  function netDown(e) { return e instanceof TypeError || e.name === 'AbortError'; }
  // The same by the browser's own wording, for work that runs our code too: a TypeError from a bug in it must still be logged.
  function lostLink(e) { return !!e && (!!e.offline || e.name === 'AbortError' || (e instanceof TypeError && /^(Load failed|Failed to fetch|network error|cancelled|The network connection was lost|The Internet connection appears|The request timed out)/i.test(e.message))); }
  function canBox() { return !!(cfg.boxUrl && S.session && (typeof navigator === 'undefined' || navigator.onLine !== false)); }
  // The box refuses a body over 5 MB whole, naming nothing, so a batch that large would be retried forever with everything behind it
  // stuck. At most 200 records or about 1 MB, and always at least one.
  function nextBatch(recs) {
    var n = 0, size = 0;
    while (n < recs.length && n < 200) { size += JSON.stringify(recs[n]).length; if (n && size > (cfg.privBatchBytes || 1000000)) break; n++; }
    return recs.slice(0, n);
  }
  // Sends unnamed records; frees only the ids in `held`. Resolves true when the server has the records route.
  // A failed send is tried again on its own timer (doubling up to 5 minutes), as well as on foreground and `online`: nothing
  // else may happen on this phone for days.
  // `answered`: the account whose last pass the box answered in full. sync() saves the document every 5 seconds and each save
  // ends up here: without this every one of them posted, with nothing new to send.
  var sending = null, sendTimer = 0, sendWait = 0, answered = null;
  function sendPriv() {
    if (sending) return sending;
    clearTimeout(sendTimer);
    var failed = false;
    sending = (async function () {
      try {
        var uid = me(), owner = await ownerGet();
        if (owner === '0') return false;
        if (!canBox()) { failed = !!cfg.boxUrl && !!S.session; return false; }
        // null until the person's data has loaded: nothing to send then, but the empty batch below still tells which server this is.
        var j = await journal2();
        await ensureFresh();
        var acct = await myAccount();
        var body, tried = {}, refused = false;
        var unsent = function (x) { return !x.held && !tried[x.id]; };
        // Nothing the box has not already answered for: only records it refused by name are left (they go with the next new one, and once
        // per launch). It looks at everything unsent, not one batch: refused records can fill a batch with a new entry behind them.
        if (answered === uid && owner === '1' && j && j.rec.filter(unsent).every(function (x) { return x.why; })) return true;
        // An account not yet known to be the backup one asks with an empty batch first, so nothing private leaves this phone
        // before the server has said yes. It also finds an old server (404) without a pull having run.
        for (var known = owner === '1' && !!j; ; known = true) {
          var batch = known ? nextBatch(j.rec.filter(unsent)) : [];
          if (me() !== uid) return false; // signed out meanwhile: these are not the new account's to send
          var r = await boxFetch('/priv/records', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ install: acct.install, highestSeq: known ? j.seq : 0,
            records: batch.map(function (x) { return { id: x.id, seq: x.seq, path: x.path, value: x.value, deleted: x.deleted, at: x.at }; }) }) });
          if (r.status === 403) { backupAllowed = false; await ownerSet(false); return false; }
          if (r.status === 404) return 'old';
          body = r.ok ? await jsonOf(r) : null;
          if (!body || !Array.isArray(body.held) || !Array.isArray(body.problems)) { failed = true; return false; }
          if (!known) { await ownerSet(true); if (!j) return false; continue; }
          // A record the server refuses by name keeps its reason and stays unsent: it goes along with later sends, but asks for no
          // retry of its own, since the same bytes get the same answer and everything behind it would wait on the backoff.
          var why = {};
          body.problems.forEach(function (p) { why[p.id] = p.reason; });
          batch.forEach(function (x) { tried[x.id] = true; if (body.held.indexOf(x.id) < 0 && !why[x.id]) refused = true; });
          j = await journalChange(function (now) {
            now.rec.forEach(function (x) {
              if (x.held) return;
              if (body.held.indexOf(x.id) >= 0) { x.held = Date.now(); delete x.why; } else if (why[x.id]) x.why = why[x.id];
            });
          });
          if (!j || !j.rec.some(unsent)) break;
        }
        await countBacked();
        failed = refused;
        answered = refused ? null : uid;
        return !refused;
      } catch (e) { failed = true; if (!netDown(e)) logErr('priv send', e); return false; }
    })().finally(function () {
      sending = null;
      if (!failed) { sendWait = 0; return; }
      sendWait = Math.min(sendWait ? sendWait * 2 : cfg.privRetryMs || 5000, 300000);
      sendTimer = setTimeout(sendPriv, sendWait);
    });
    return sending;
  }
  function journal2() { return journalChange(function (j, fresh, diffing) { diffInto(j, S.priv, fresh); diffing(); }); }
  function newer(a, b) { return a.at > b.at || (a.at === b.at && a.seq > b.seq); }
  // Writes one record into the document.
  function applyPath(doc, path, deleted, value) {
    var i = path.indexOf('/');
    if (i < 0) { if (deleted) delete doc[path]; else doc[path] = value; return; }
    var k = path.slice(0, i), e = path.slice(i + 1);
    if (doc[k] === undefined) { if (deleted) return; doc[k] = Array.isArray(emptyPriv()[k]) ? [] : {}; }
    if (!Array.isArray(doc[k])) { if (deleted) delete doc[k][e]; else doc[k][e] = value; return; }
    var at = doc[k].findIndex(function (x) { return x.id === e; });
    if (deleted) { if (at >= 0) doc[k].splice(at, 1); } else if (at >= 0) doc[k][at] = value; else doc[k].push(value);
  }
  async function restorePriv() {
    var raw = await kv.get(privjKey());
    if (!raw) return;
    var copy = JSON.parse(raw).copy, paths = Object.keys(copy).filter(function (p) { return copy[p].j !== null; });
    var order = function (p) { return /#order$/.test(p); };
    paths.filter(function (p) { return !order(p); }).forEach(function (p) { applyPath(S.priv, p, false, JSON.parse(copy[p].j)); });
    paths.filter(order).forEach(function (p) { sortByIds(S.priv[p.slice(0, -6)], JSON.parse(copy[p].j)); });
  }
  function sortByIds(list, ids) {
    var rank = function (x) { var n = ids.indexOf(x.id); return n < 0 ? ids.length : n; };
    if (list) list.sort(function (a, b) { return rank(a) - rank(b); });
  }
  // Per-path merge: newest (at, seq) wins, and a local change the server has not named is never overwritten. A seeded record
  // is not a change (it is just what this phone happened to hold), so a newer server value does replace it.
  function mergeRecords(j, records) {
    var unsent = {};
    j.rec.forEach(function (r) { if (!r.held && !r.seed) unsent[r.path] = true; });
    var orders = [], changed = false;
    records.forEach(function (r) {
      var mine = j.copy[r.path];
      if (unsent[r.path] || (mine && !newer(r, mine))) return;
      var json = r.deleted ? null : JSON.stringify(r.value);
      j.copy[r.path] = { j: json, at: r.at, seq: r.seq };
      if (/#order$/.test(r.path)) orders.push(r.path);
      else { applyPath(S.priv, r.path, r.deleted, r.value); changed = true; }
    });
    orders.forEach(function (path) {
      var k = path.slice(0, -6), ids = JSON.parse(j.copy[path].j);
      if (S.priv[k] === undefined) S.priv[k] = [];
      sortByIds(S.priv[k], ids);
      changed = true;
    });
    // The order this phone ends up with is not a new edit to send back.
    orders.forEach(function (path) { var k = path.slice(0, -6); j.copy[path].j = JSON.stringify(S.priv[k].map(function (x) { return x.id; })); });
    return changed;
  }
  function merged() { migrateAffirmations(); flushNow(); emit(); reschedule(); }
  // An old server only has the whole document. Its values are merged in per path under the same rule; nothing local is removed.
  async function pullDocument() {
    var g = await boxFetch('/backup', { method: 'GET' });
    if (g.status === 403) { backupAllowed = false; await ownerSet(false); return; }
    if (g.status === 404) { await ownerSet(true); return; }
    if (!g.ok) { console.error('cycle pull failed: HTTP ' + g.status); return; }
    var remote = await jsonOf(g);
    if (!remote) return;
    await ownerSet(true);
    var at = remote.savedAt || 0, flat = flatten(remote, {});
    var j = await journalChange(function (now, fresh, diffing) {
      diffInto(now, S.priv, fresh, true);
      diffing();
      var records = Object.keys(flat).map(function (path) { return { path: path, value: JSON.parse(flat[path]), at: at, seq: 0 }; });
      // Old pages compare savedAt to decide whose copy wins, so the merged document is at least as new as what went into it.
      S.priv.savedAt = Math.max(S.priv.savedAt || 0, at);
      if (mergeRecords(now, records)) merged();
    });
    return j;
  }
  // Pull the box copy of the private tier so every device shares it.
  var pullPromise = null;
  function pullPriv() {
    if (!canBox() || backupAllowed === false) return Promise.resolve();
    var p = pullPromise = (async function () {
      try {
        await ensureFresh();
        var raw = await kv.get(privjKey()), cursor = raw ? JSON.parse(raw).cursor : null;
        var g = await boxFetch('/priv/records' + (cursor === null ? '' : '?since=' + encodeURIComponent(cursor)), { method: 'GET' });
        if (g.status === 403) { backupAllowed = false; await ownerSet(false); return; }
        var body = g.ok ? await jsonOf(g) : null;
        if (!body || !Array.isArray(body.records)) { if (g.status === 404) await pullDocument(); else if (!g.ok) console.error('cycle pull failed: HTTP ' + g.status); return; }
        await ownerSet(true);
        await journalChange(function (j, fresh, diffing) {
          diffInto(j, S.priv, fresh, true);
          diffing(); // what was typed since the last journal pass is a local change, not something to overwrite
          if (mergeRecords(j, body.records)) merged();
          j.cursor = body.cursor;
        });
      } catch (e) { if (!netDown(e)) console.error('cycle pull failed:', e); }
    })();
    p.then(function () { if (pullPromise === p) pullPromise = null; sendPriv().then(countBacked); });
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
      var body; try { body = await r.json(); } catch (e) { if (netDown(e)) throw e; throw new Error('nudgeInbox: unreadable body'); } // never the parser's message: it can quote the text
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
    webRetry: function (id, webId) { return insBox('POST', '/insights/web', { conversation_id: id, id: webId }); },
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
  // ---- recordings ------------------------------------------------------------------------------
  // Every recording is numbered {clip, seq, install} before it starts and is freed only by a receipt: the server naming the
  // clip in `held` AND its words being on this phone's disk. 'voiceclips' = still needed; 'voicekept' = receipted, deleted
  // 30 days later (shell 7 keeps that copy itself); 'voiceledger' = this install's counter and discarded numbers.
  // recLive: a recording is running or being stopped. speech.orphans can list its half-written file, and importing + acking that
  // deletes the recording under the speaker (2026-12-27: a retry timer fired mid-message), so importOrphans() stays away meanwhile.
  var clipsKey = 'voiceclips', keptKey = 'voicekept', ledgerKey = 'voiceledger', clipsInflight = {}, nativeHeld = {}, taking = {}, recLive = false, take = null;
  async function clipsGet() { return JSON.parse((await kv.get(clipsKey)) || '[]'); }
  // A failed write of anything that holds a recording is shown, never swallowed.
  async function durableSet(key, value) {
    try { await kv.set(key, value); }
    catch (e) { console.error('cycle voice write failed:', e); S.persistError = 'Not saved'; emit(); throw new Error('Not saved'); }
  }
  // Every change to the clip list and the ledger goes through one queue: two overlapping read-then-write calls would drop a clip.
  var clipsTail = Promise.resolve();
  function queued(fn) {
    var run = clipsTail.then(fn);
    clipsTail = run.catch(function () {}); // the caller gets the error; the next change still runs
    return run;
  }
  function clipsChange(fn) { return queued(async function () { await durableSet(clipsKey, JSON.stringify(fn(await clipsGet()))); S.clipsError = null; }); }
  async function ledger() {
    var raw = await kv.get(ledgerKey);
    if (raw) return JSON.parse(raw);
    return queued(async function () {
      var again = await kv.get(ledgerKey);
      if (again) return JSON.parse(again);
      var led = { users: {}, cancelled: {}, open: [], replies: {} };
      await durableSet(ledgerKey, JSON.stringify(led));
      return led;
    });
  }
  async function ledgerChange(fn) {
    await ledger();
    return queued(async function () { var led = JSON.parse(await kv.get(ledgerKey)), res = fn(led); await durableSet(ledgerKey, JSON.stringify(led)); return res; });
  }
  // Each account on this phone counts under its own install id: one shared counter would show the other person's numbers as
  // recordings that never reached the server.
  function account(led) { return led.users[me()] || (led.users[me()] = { install: uuid(), highestSeq: 0 }); }
  async function myAccount() {
    var led = await ledger();
    return led.users[me()] || ledgerChange(account);
  }
  // Whose a recording is. Shell 7 keeps one folder for the whole phone, so the page remembers who started each file.
  function mine(c) { return !!me() && (!c.uid || c.uid === me()); }
  function cancelSeq(install, seq) {
    return ledgerChange(function (led) {
      (led.cancelled[install] || (led.cancelled[install] = [])).push(seq);
      led.open = led.open.filter(function (t) { return !(t.install === install && t.seq === seq); });
    });
  }
  // Numbers a recording. Shell 7 counts natively; on 3-6 the page counts, and the number is on disk before the recorder starts.
  async function startTake(origin) {
    var shell = await shellVersion(), t = { field: origin.field, key: origin.key, uid: me() };
    if (shell >= 7) {
      var got = await bridge('speech.start');
      Object.assign(t, { clip: got.id, nid: got.id, seq: got.seq, install: got.install });
      take = t;
      await ledgerChange(function (led) { led.open.push(t); (led.owners || (led.owners = {}))[got.id] = t.uid; });
      return got;
    }
    await ledgerChange(function (led) { var a = account(led); a.highestSeq++; Object.assign(t, { clip: uuid(), seq: a.highestSeq, install: a.install }); led.open.push(t); });
    take = t;
    try { return await bridge('speech.start'); }
    catch (e) { take = null; await cancelSeq(t.install, t.seq); throw e; } // nothing was recorded: not a hole
  }
  // A number for a recording that has none yet (saved before numbering, imported from an older shell, or restored).
  // One at a time: the check-in and an upload both reach an old clip on boot, and two numbers for one recording would leave
  // the unused one showing as missing for ever.
  var numberTail = Promise.resolve();
  function numbered(rec) {
    if (rec.clip) return Promise.resolve(rec);
    var run = numberTail.then(async function () {
      var saved = (await clipsGet()).filter(function (c) { return c.id === rec.id; })[0];
      var got = saved && saved.clip ? { clip: saved.clip, seq: saved.seq, install: saved.install }
        : await ledgerChange(function (led) { var a = account(led); a.highestSeq++; return { clip: uuid(), seq: a.highestSeq, install: a.install }; });
      Object.assign(rec, got);
      await clipsChange(function (q) { return q.map(function (c) { return c.id === rec.id ? Object.assign(c, got) : c; }); });
      return rec;
    });
    numberTail = run.catch(function () {});
    return run;
  }
  function newId() { return Date.now() + '-' + Math.random().toString(36).slice(2); }
  // Stops the recorder and saves what it held as a numbered clip in kv. Null when the recorder had nothing to give back (a
  // native error already ended it: its file is left for the orphan sweep). The clip is in clipsInflight until the caller lets go.
  async function stopSave(meta) {
    var rec, t = take;
    // The take is over whatever stop answers. A failed stop ("No audio") keeps the file on the phone for recovery, so a later
    // Cancel must not report its number cancelled; speech.ledger says what became of it.
    try { rec = await native.speechStop(); } finally { recLive = false; take = null; }
    if (!rec) {
      // Nothing back is not a loss when recovery already took this recording (an interrupted one it listed and acked).
      if (!t || !t.nid) return null;
      var had = ((await ledger()).placed || {})[t.nid] || (await clipsGet()).some(function (c) { return c.nid === t.nid; });
      return had ? { dup: true } : null;
    }
    if (rec.id) nativeHeld[rec.id] = true; // before any await: the orphan sweep must not take this file as its own
    try {
      var shell = await shellVersion(), saved = true;
      // Recovery may already have this recording (same id): one clip, one upload, one insert. Already saved or being
      // worked on: recovery's. Saved and idle: this stop takes it over, under the number it already has.
      var led = rec.id ? await ledger() : null;
      if (led && led.placed && led.placed[rec.id]) { await ackNative(rec.id); return { dup: true }; }
      // A stop with no take open (the page was reloaded) still sends the number's install: from the open take on disk, else
      // the shell's ledger. Unknown (unreadable ledger) leaves the clip unnumbered, and the upload numbers it.
      if (shell >= 7 && !(t && t.install)) {
        t = (led && led.open.filter(function (o) { return o.nid === rec.id; })[0]) || null;
        if (!t) try { t = { seq: rec.seq, install: (await bridge('speech.ledger')).install }; } catch (e) { logErr('speech ledger', e); }
      }
      t = t || {};
      var named = shell < 7 || !!t.install;
      meta.id = newId();
      var clip = { id: meta.id, nid: rec.id, audio: rec.audio, mime: rec.mime, field: meta.field, key: meta.key, dur: meta.dur, go: meta.go, clip: t.clip || (shell >= 7 && named ? rec.id : undefined), seq: named ? t.seq || rec.seq : undefined, install: t.install, uid: t.uid || me(), at: Date.now() };
      clipsInflight[meta.id] = true;
      var dup = false;
      try {
        await clipsChange(function (q) {
          var had = rec.id && q.filter(function (c) { return c.nid === rec.id; })[0];
          if (!had) return q.concat(clip);
          delete clipsInflight[meta.id];
          if (had.placed || clipsInflight[had.id] || taking[had.id]) { dup = true; return q; }
          meta.id = had.id; clipsInflight[had.id] = true;
          clip = Object.assign(had, { field: meta.field, key: meta.key, dur: meta.dur, go: meta.go });
          return q;
        });
        if (dup) return { dup: true };
        if (clip.seq) await ledgerChange(function (led) { led.open = led.open.filter(function (o) { return o.clip !== clip.clip; }); });
      } catch (e) { saved = false; } // the screen says Not saved; the server still gets the audio
      // Shell 7 is acked only once the words are saved (clipDone): until then its file is the other copy.
      if (saved && rec.id && shell < 7) await ackNative(rec.id);
      return { clip: clip, saved: saved };
    } finally { if (rec.id) delete nativeHeld[rec.id]; }
  }
  // Stops and keeps a recording without uploading it (something else needs the screen or the audio session). recoverClips()
  // files its words in the draft where it began.
  async function keepRecording(meta) {
    var got = await stopSave(meta);
    if (got && !got.dup) { clipRelease(meta.id); countBacked(); }
  }
  // Stops the recording and returns its words. The clip is saved in kv first (meta.id names it); the caller calls clipDone(meta.id)
  // once the words are durably saved. meta.quiet (Talk): hearing nothing returns '' instead of throwing; the clip is kept either way.
  // meta.empty is set when the box heard no words, so the caller can tell that from an upload worth retrying.
  async function transcribe(meta) {
    var got = await stopSave(meta);
    if (!got) throw new Error('Recording lost'); // never silent: the person just spoke
    if (got.dup) { meta.dup = true; meta.id = undefined; return ''; } // recovery has it and files the words
    var reply;
    try { reply = await uploadClip(got.clip); } catch (e) { clipRelease(meta.id); countBacked(); throw got.saved ? e : new Error('Not saved'); }
    countBacked();
    // An empty transcript is a failure, never a reason to drop the clip: it stays kept with Retry / Discard (2026-12-17 a
    // 422 'no speech' auto-deleted a whole voice message).
    if (!reply.text) { meta.empty = true; clipRelease(meta.id); if (meta.quiet) return ''; throw new Error('No words heard'); }
    return reply.text;
  }
  // A failed ack leaves the file for the next orphan sweep, which acks it again once it sees the kv copy.
  function ackNative(id) { return native.speechAck(id).catch(function (e) { logErr('voice ack', e); }); }
  // This build's CycleShellVersion, 0 in a browser. Apps too old for app.info reject it and read as 0.
  var shellP = null, nativeBuild = 0;
  function shellVersion() {
    if (!hasNative) return Promise.resolve(0);
    return shellP || (shellP = bridge('app.info').then(function (info) { nativeBuild = info ? +info.native || 0 : 0; return info ? +info.shell : 0; }, function () { return 0; }));
  }
  // Puts a kept recording back as a saved clip for {field, key}. No nid: the shell's copy stays where it is, so nothing is acked.
  // The id starts with the time it was recorded (for the label); `kept` stops a second Restore from adding it twice.
  async function clipRestore(rec, target) {
    var got = await native.speechKeptRead(rec.id);
    await clipsChange(function (q) {
      if (q.some(function (c) { return c.kept === rec.id; })) return q;
      return q.concat({ id: rec.at + '-' + Math.random().toString(36).slice(2), kept: rec.id, uid: me(), audio: got.audio, mime: got.mime, field: target.field, key: target.key, dur: rec.seconds == null ? null : Math.round(rec.seconds), at: Date.now() });
    });
  }
  // Clips the shell kept that this page never saved (it died mid-recording or between stop and the kv write): saved in kv like a
  // dictated clip, so recoverClips() transcribes them into the draft they started in, else `target` (the latest fight's note).
  // Only shells that know speech.orphans (4+) are asked.
  async function importOrphans(target) {
    if (!hasNative || recLive) return;
    var shell = await shellVersion();
    if (shell < 4) return;
    // Shell 7 lists without audio and hands files over one at a time, so a long backlog never sits in one reply.
    var orphans = shell >= 7 ? await bridge('speech.orphans', { list: true }) : await native.speechOrphans();
    // A ledger that cannot be read is unknown, not empty: the orphans are still uploaded, and none is acked early.
    var nled = null;
    if (shell >= 7 && orphans.length) try { nled = await bridge('speech.ledger'); } catch (e) { logErr('speech ledger', e); }
    for (var i = 0; i < orphans.length; i++) {
      if (recLive) return; // a recording began while the list was fetched and may be in it
      // One unreadable file must not hold back the ones behind it. It stays on the shell's disk for the next pass.
      try { await importOrphan(orphans[i], shell, nled, target); } catch (e) { logErr('voice orphan', e); }
    }
  }
  async function importOrphan(o, shell, nled, target) {
    if (nativeHeld[o.id]) return;
    var led = await ledger();
    if (led.owners && led.owners[o.id] && led.owners[o.id] !== me()) return; // the other account's: waits for them
    // Its words are already saved and only the ack failed: ack again, or they would be inserted a second time. A ledger
    // state of "receipted" alone never counts as this: the server having the audio says nothing about the words here.
    if (led.placed && led.placed[o.id]) { await ackNative(o.id); return; }
    // Shell 7 is acked as soon as the audio is in kv (it moves the file to its kept folder, deleting nothing). A receipted
    // clip is the exception: ack plus receipt starts the shell's delete clock, so that ack waits for the words (clipDone).
    var ackNow = !!nled && !nled.clips.some(function (n) { return n.id === o.id && n.state === 'receipted'; });
    var saved = (await clipsGet()).filter(function (c) { return c.nid === o.id; })[0];
    if (saved) { if (shell < 7 || (ackNow && !saved.placed)) await ackNative(o.id); return; }
    // Shell 7 names the file at start. Older ones do not, so the one take left open is the one that was interrupted.
    var t = shell >= 7 ? led.open.filter(function (x) { return x.nid === o.id; })[0] : led.open[led.open.length - 1];
    if (t && t.uid !== me()) return;
    var to = t && t.key ? t : target;
    if (!to) return; // no surface to put words in yet: stays on the shell's disk
    // A shell without list mode hands the audio back in the list itself, with no number on it.
    var got = o.audio ? o : await bridge('speech.orphanRead', { id: o.id });
    var seq = o.seq, install = o.install;
    if (seq === undefined && nled) { var n = nled.clips.filter(function (c) { return c.id === o.id; })[0]; if (n) { seq = n.seq; install = nled.install; } }
    // null = recorded by shell 6, or its ledger was set aside: upload it anyway, under a number the page gives it.
    var named = seq != null && install != null;
    var isNew = false;
    await clipsChange(function (q) {
      if (nativeHeld[o.id] || q.some(function (c) { return c.nid === o.id; })) return q;
      isNew = true;
      return q.concat({ id: newId(), nid: o.id, audio: got.audio, mime: got.mime, field: to.field, key: to.key, at: o.at || Date.now(), clip: t ? t.clip : named ? o.id : undefined, seq: t ? t.seq : named ? seq : undefined, install: t ? t.install : named ? install : undefined, uid: me() });
    });
    if (t && isNew) await ledgerChange(function (l) { l.open = l.open.filter(function (x) { return x.clip !== t.clip; }); });
    if (isNew && (shell < 7 || ackNow)) await ackNative(o.id);
  }
  function mark(id, fields) { return clipsChange(function (q) { return q.map(function (c) { return c.id === id ? Object.assign(c, fields) : c; }); }); }
  // Uploads a saved clip. Resolves {text, held}; rejects (Offline / Transcription failed) with the clip untouched. A clip the
  // server already holds is asked for with an empty body first, and the audio follows only if it says 409.
  async function uploadClip(rec) {
    await numbered(rec);
    await ensureFresh();
    if (!mine(rec)) throw new Error('Signed out'); // never sent under another account
    var bin = atob(rec.audio), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await shellVersion();
    var url = '/transcribe?clip=' + encodeURIComponent(rec.clip) + '&seq=' + rec.seq + '&install=' + encodeURIComponent(rec.install) + '&build=' + nativeBuild + '&at=' + rec.at;
    // A box that is down behind the Funnel can hang the request forever (2026-12-06): the clip then stays in clipsInflight, so
    // it is never stranded and shows no Retry. boxFetch's timeout turns the hang into the Offline error, which keeps the clip with Retry.
    var post = function (body) { return boxFetch(url, { method: 'POST', headers: { 'Content-Type': rec.mime }, body: body }); };
    var r, j;
    try {
      r = await post(rec.held ? undefined : new Blob([bytes], { type: rec.mime }));
      if (r.status === 409) r = await post(new Blob([bytes], { type: rec.mime }));
      j = await jsonOf(r);
    } catch (e) {
      if (netDown(e)) throw new Error('Offline');
      throw e;
    }
    if (!mine(rec)) throw new Error('Signed out'); // the account changed while it uploaded: nothing is filed in the new one
    var held = !!(j && Array.isArray(j.held) && j.held.indexOf(rec.clip) >= 0);
    if (held && !rec.held) { rec.held = true; await mark(rec.id, { held: true }); }
    if (r.status === 422) return { text: '', held: held };
    if (!r.ok || !j || typeof j.text !== 'string') throw new Error('Transcription failed');
    // A receipt for words that are already on disk frees the clip right here; new words are the caller's to save first.
    var text = j.text.trim() ? j.text : ''; // blank is no transcript
    if (held && rec.placed && text) await receipt(rec.id);
    return { text: text, held: held };
  }
  // The words are durably saved. The clip is freed only if the server has also named it; otherwise it stays, marked so that a
  // later upload never inserts the words a second time.
  async function clipDone(id) {
    try {
      var c = (await clipsGet()).filter(function (x) { return x.id === id; })[0];
      if (!c) return;
      await mark(id, { placed: true });
      if (c.nid && await shellVersion() >= 7) {
        await ledgerChange(function (led) { (led.placed || (led.placed = {}))[c.nid] = true; });
        await ackNative(c.nid);
      }
      if (c.held) await receipt(id);
    } finally { clipRelease(id); countBacked(); }
  }
  // Server named it and the words are saved: shell 7 starts its own 30-day clock, older ones keep our copy 30 days.
  async function receipt(id) {
    var c = (await clipsGet()).filter(function (x) { return x.id === id; })[0];
    if (!c) return;
    // A clip with no shell id (saved by an older shell) has no shell file to age out: keep our own copy.
    if (await shellVersion() >= 7 && c.nid) await bridge('speech.receipt', { id: c.nid });
    else await queued(async function () {
      var kept = JSON.parse((await kv.get(keptKey)) || '[]').filter(function (x) { return x.freedAt > Date.now() - KEEP_MS && x.clip !== c.clip; });
      await durableSet(keptKey, JSON.stringify(kept.concat(Object.assign({}, c, { freedAt: Date.now() }))));
    });
    await clipsChange(function (q) { return q.filter(function (x) { return x.id !== id; }); });
  }
  // The person tapped Discard. The number is reported as cancelled so it never reads as a missing recording.
  async function clipDiscard(id) {
    var c = (await clipsGet()).filter(function (x) { return x.id === id; })[0];
    if (!c) return;
    if (c.clip) await cancelSeq(c.install, c.seq);
    await clipsChange(function (q) { return q.filter(function (x) { return x.id !== id; }); });
    clipRelease(id); countBacked();
  }
  // A transcribed clip stays in clipsInflight until its words are saved (clipDone) or the caller gives up on it: a foreground or
  // `online` in between would otherwise transcribe it again and add the words twice.
  function clipRelease(id) { delete clipsInflight[id]; }
  // Recovery's claim on one clip from upload to insert. Separate from clipsInflight, which would hide its Retry card.
  function clipTake(id) { if (clipsInflight[id] || taking[id]) return false; taking[id] = true; return true; }
  function clipLet(id) { delete taking[id]; }
  // Saved clips whose upload is not running in this page: left by a page that died, or not yet receipted.
  async function strandedClips() { return (await clipsGet()).filter(function (c) { return !clipsInflight[c.id] && mine(c); }); }

  // ---- check-in and the count --------------------------------------------------------------------
  function inRanges(n, ranges) { return (ranges || []).some(function (r) { return n >= r[0] && n <= r[1]; }); }
  // Puts copies the phone still has back in the upload list when the server says it does not hold them.
  async function recallClips(install, reply, nativeLed) {
    var wanted = function (clip, seq) { return (reply.notHeld || []).indexOf(clip) >= 0 || inRanges(seq, reply.missing); };
    var have = {};
    await clipsChange(function (q) {
      q.forEach(function (c) { if (c.install === install && wanted(c.clip, c.seq)) c.held = false; if (c.clip) have[c.clip] = true; });
      return q;
    });
    var kept = JSON.parse((await kv.get(keptKey)) || '[]').filter(function (c) { return c.install === install && mine(c) && !have[c.clip] && wanted(c.clip, c.seq); });
    if (nativeLed && nativeLed.install === install) {
      for (var i = 0; i < nativeLed.clips.length; i++) {
        var n = nativeLed.clips[i];
        var owner = ((await ledger()).owners || {})[n.id];
        if (n.state === 'cancelled' || n.state === 'waiting' || (nativeLed.missing || []).indexOf(n.seq) >= 0 || have[n.id] || (owner && owner !== me()) || !wanted(n.id, n.seq)) continue;
        var got;
        // One unreadable file must not stop the rest; its number stays reported missing.
        try { got = await native.speechKeptRead(n.id); } catch (e) { logErr('recall', e); continue; }
        kept.push({ id: newId(), nid: n.id, audio: got.audio, mime: got.mime, clip: n.id, seq: n.seq, install: install, uid: me(), at: Date.now() });
      }
    }
    if (kept.length) await clipsChange(function (q) { return q.concat(kept.map(function (c) { return Object.assign({}, c, { placed: true, held: false }); })); });
    return kept.length > 0 || (reply.notHeld || []).length > 0;
  }
  // A number whose file is gone with no record of why stays a gap: listed for the person, never sent as cancelled. A
  // dismissal only takes it off this phone's screen and count; the server keeps reporting it missing.
  // `install` is a recording's install, or 'priv' for a private-entry number.
  function dismissLost(install, seq) {
    S.items = S.items.filter(function (x) { return !(x.install === install && x.seq === seq); });
    S.notBacked = S.items.length; emit(); // the row goes on this frame
    return ledgerChange(function (led) { var d = led.dismissed || (led.dismissed = {}); (d[install] || (d[install] = [])).push(seq); }).then(countBacked);
  }
  // What the database refused and why, so it can be found from the box without the phone in hand. The table, the row and the
  // error code only: the error text can quote the row's content, which stays on the phone. The newest 50 keep the body small.
  function refusals() {
    return S.deadLetters.slice(-50).map(function (d) {
      var code = /"code":"(\w+)"/.exec(d.error || ''), e = d.entry;
      return { table: e.table, op: e.op, row: e.id || (e.row && e.row.id) || null, status: d.status, code: code ? code[1] : null, at: d.at };
    });
  }
  // Reports what this phone has to the box, so a recording or entry that never arrived shows as a hole. Sent on every open,
  // foreground and reconnect, even with nothing waiting. Resolves true when something was put back for upload.
  var checking = null;
  function checkin() {
    if (checking) return checking;
    checking = (async function () {
      var again = false;
      try {
        if (!canBox()) return false;
        await ensureFresh();
        var acct = await myAccount(), shell = await shellVersion();
        // Recordings saved by a page from before numbering get their numbers now, so the server can tell if one never arrives.
        var unnumbered = (await clipsGet()).filter(function (c) { return !c.clip && mine(c); });
        for (var u = 0; u < unnumbered.length; u++) await numbered(unnumbered[u]);
        acct = await myAccount();
        var led = await ledger(), clips = (await clipsGet()).filter(mine);
        var nativeLed = null;
        // Unreadable = unknown: nothing is claimed about the shell's numbers, and the last known losses stay listed.
        if (shell >= 7) try { nativeLed = await bridge('speech.ledger'); } catch (e) { logErr('speech ledger', e); }
        // Recorded before the server is asked, so the row shows offline too.
        if (nativeLed) { await ledgerChange(function (l) {
          // Whose each shell number is: one folder serves the whole phone, and the other account's are not this one's missing.
          var owned = {};
          nativeLed.clips.forEach(function (c) { if ((l.owners || {})[c.id]) owned[c.seq] = l.owners[c.id]; });
          l.lost = { install: nativeLed.install, seqs: nativeLed.missing || [], owned: owned };
        }); await countBacked(); }
        var installs = nativeLed && acct.highestSeq === 0 && !(await kv.get(privjKey())) ? [] : [acct.install];
        if (nativeLed) installs.push(nativeLed.install);
        var raw = await kv.get(privjKey()), j = raw ? JSON.parse(raw) : null;
        var owner = await ownerGet() === '1';
        for (var i = 0; i < installs.length; i++) {
          var id = installs[i], mineNative = nativeLed && nativeLed.install === id, priv = owner && j && id === acct.install;
          var gone = mineNative && nativeLed.missing || [];
          var cancelled = (led.cancelled[id] || []).concat(mineNative ? nativeLed.cancelled : []).filter(function (s) { return gone.indexOf(s) < 0; });
          var r = await boxFetch('/durable/checkin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
            install: id, build: { native: nativeBuild, shell: shell, web: window.CYCLE_WEB_VERSION }, highestSeq: mineNative ? nativeLed.highestSeq : acct.highestSeq,
            cancelled: cancelled.filter(function (s, n) { return cancelled.indexOf(s) === n; }),
            waiting: clips.filter(function (c) { return c.install === id && !c.held; }).map(function (c) { return { clip: c.clip, seq: c.seq }; }),
            outbox: S.outbox.length, refused: S.deadLetters.length, refusals: refusals(),
            priv: { highestSeq: priv ? j.seq : 0, waiting: priv ? j.rec.filter(function (x) { return !x.held; }).length : 0 } }) });
          var body = r.ok ? await jsonOf(r) : null;
          if (!body || !Array.isArray(body.missing)) continue; // old server or not the server at all
          body.uid = me();
          await ledgerChange(function (l) { l.replies[id] = body; });
          if (await recallClips(id, body, nativeLed)) again = true;
          if (priv && body.priv && body.priv.missingCount) {
            await journalChange(function (now) { now.rec.forEach(function (x) { if (inRanges(x.seq, body.priv.missing)) delete x.held; }); });
            sendPriv();
          }
        }
        await countBacked();
      } catch (e) { if (!netDown(e)) logErr('checkin', e); }
      return again;
    })().finally(function () { checking = null; });
    return checking;
  }
  // "N not backed up" and the Not sent screen are one list (S.items): a row per thing that has waited over 10s for the server
  // to name it, per refused entry, and per number the server or the shell says is gone that this phone is not holding.
  var COUNT_AFTER_MS = 10000, countTimer = 0;
  async function countBacked() {
    if (!me()) return;
    var now = Date.now(), grace = cfg.countAfterMs === undefined ? COUNT_AFTER_MS : cfg.countAfterMs, soonest = Infinity;
    function waited(t) { if (!t || now - t >= grace) return true; soonest = Math.min(soonest, t); return false; }
    var clips = (await clipsGet()).filter(mine), led = JSON.parse((await kv.get(ledgerKey)) || 'null');
    var raw = await kv.get(privjKey()), owner = await ownerGet() === '1', j = owner && raw ? JSON.parse(raw) : null;
    var items = [], dismissed = (led && led.dismissed) || {};
    clips.forEach(function (c) { if (!c.held && waited(c.at || +String(c.id).split('-')[0])) items.push({ kind: 'voice', id: c.id }); });
    if (j) {
      var waits = {};
      j.rec.forEach(function (r) { if (!r.held) (waits[r.path] || (waits[r.path] = [])).push(r); });
      Object.keys(waits).forEach(function (path) {
        var order = /^(.*)#order$/.exec(path);
        // A list's order record travels with its entries: one row for the entry, not a second for the order.
        if (order && Object.keys(waits).some(function (p) { return p.indexOf(order[1] + '/') === 0; })) return;
        if (waited(Math.min.apply(null, waits[path].map(function (r) { return r.q; })))) {
          var last = waits[path].filter(function (r) { return r.why; }).pop() || waits[path][waits[path].length - 1];
          items.push({ kind: 'priv', path: path, value: last.value, deleted: !!last.deleted, at: last.at, why: last.why });
        }
      });
    }
    S.outbox.forEach(function (o) { if (waited(o.q)) items.push({ kind: 'outbox', op: o }); });
    S.deadLetters.forEach(function (d) { items.push({ kind: 'refused', id: d.id, entry: d }); });
    // Recording numbers with nothing behind them. A clip still here is the same recording, so it is listed once, above.
    var gone = {};
    function missingVoice(install, seq) {
      if ((dismissed[install] || []).indexOf(seq) >= 0 || (led.cancelled[install] || []).indexOf(seq) >= 0) return;
      var owned = led.lost && led.lost.install === install && led.lost.owned;
      if (owned && owned[seq] && owned[seq] !== me()) return;
      if (clips.some(function (c) { return c.install === install && c.seq === seq && !c.held; })) return;
      gone[install + ':' + seq] = { kind: 'missing', install: install, seq: seq };
    }
    function each(ranges, fn) { (ranges || []).forEach(function (r) { for (var n = r[0]; n <= r[1]; n++) fn(n); }); }
    Object.keys(led ? led.replies : {}).forEach(function (install) {
      var rep = led.replies[install];
      if (rep.uid !== me()) return;
      each(rep.missing, function (n) { missingVoice(install, n); });
      // The server's private-entry gaps, less the ones this phone still has a record for (those are sent again).
      if (j && rep.priv) each(rep.priv.missing, function (n) {
        if ((dismissed.priv || []).indexOf(n) < 0 && !j.rec.some(function (r) { return r.seq === n; })) gone['priv:' + n] = { kind: 'pmissing', install: 'priv', seq: n };
      });
    });
    // The shell's own vanished numbers show at once.
    if (led && led.lost) led.lost.seqs.forEach(function (n) { missingVoice(led.lost.install, n); });
    var missing = Object.keys(gone).map(function (k) { return gone[k]; });
    items = items.concat(missing);
    clearTimeout(countTimer);
    if (soonest !== Infinity) countTimer = setTimeout(countBacked, soonest + grace - now + 50);
    var changed = JSON.stringify(S.items) !== JSON.stringify(items);
    S.items = items; S.notBacked = items.length; S.missing = missing.length;
    if (changed) emit();
  }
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
    countBacked().catch(function (e) { S.journalError = 'Not saved'; logErr('count', e); emit(); });
    window.addEventListener('online', function () { retryPush(); pullPriv(); sync(); fightPoints(); flushSignoutReports().catch(function (e) { console.error('cycle sign-out report failed:', e); }); });
    // iOS can kill a backgrounded page without any later event: flush the 50ms debounce the moment the page leaves the screen.
    function flush() { if (S.session) persistNow().then(function () { return journal(true); }).catch(function () {}); }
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
    lostLink: lostLink, syncBlip: syncBlip, nativeUpdateAvailable: nativeUpdateAvailable, updateRequired: updateRequired, cacheInstallUrl: cacheInstallUrl, openInstall: openInstall, talk: talk, ins: ins, checkins: checkins, fightJournal: fightJournal, fightPoints: fightPoints, dueAfter: dueAfter, answerAfter: answerAfter, saveAfter: saveAfter, followups: followups, nudgeInbox: nudgeInbox, upsetSuggest: upsetSuggest, upsetAnswer: upsetAnswer, drainUpsetAnswers: drainUpsetAnswers, transcribe: transcribe, keepRecording: keepRecording, uploadClip: uploadClip, clipDone: clipDone, clipDiscard: clipDiscard, checkin: checkin, countBacked: countBacked, privDelete: privDelete, journal: journal, importOrphans: importOrphans, strandedClips: strandedClips, complain: complain, flushComplaints: flushComplaints, flushSignoutReports: flushSignoutReports, canTalk: !!cfg.boxUrl, api: api, logErr: logErr, errLogText: errLogText, deadLetterText: deadLetterText, dismissDeadLetter: dismissDeadLetter, retryPush: retryPush, abortInflight: abortInflight, notSent: notSent, rawExport: rawExport, persistNow: persistNow, persist: persist, hasNative: hasNative, backup: backup, pullPriv: pullPriv, setPushToken: setPushToken, clipRelease: clipRelease, clipTake: clipTake, clipLet: clipLet, dismissLost: dismissLost, clipRestore: clipRestore, shellVersion: shellVersion
  };
})();
