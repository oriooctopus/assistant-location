// Insights footnotes: a block with [^n] markers gets a Source chip in its chip row; the tap opens an inline panel from stored data (no network) with the excerpt marked.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const URL_ = 'file://' + path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web/index.html');
const CSS = fs.readFileSync(fileURLToPath(new URL('../../CycleApp/web/cycle.css', import.meta.url)), 'utf8') + '\n#fx{display:none}';
const haveWebkit = !!(process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC);
const pw = haveWebkit ? await import(process.env.GL_WEBKIT_PW) : null;

const OLIVER = '78b76b33-e11c-4491-baa4-28aa38bd17c6', ESME = '31f233a3-8acf-4d0f-a609-1f3854c6613e';
const NOW = '2026-11-23T15:00:00Z';
const COUPLE = { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 };
const MEMBERS = [{ user_id: OLIVER, name: 'Oliver', checkin_time: '21:00', hits_self: false }, { user_id: ESME, name: 'Esme', checkin_time: '21:00', hits_self: true }];
const EMPTY = ['items', 'todos', 'todo_events', 'todo_comments', 'todo_nudges', 'checkins', 'fight_markers', 'fight_notes', 'rewards', 'redemptions', 'nudges', 'nudge_sends', 'nudge_replies', 'nudge_awards', 'challenges', 'challenge_logs', 'upsets', 'issues', 'kudos'];
function seed(uid, convs) {
  const rows = Object.fromEntries(EMPTY.map((t) => [t, {}]));
  const sd = {
    session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: uid, email: 'x@x.test' } },
    ['shared.' + uid]: { couple: COUPLE, members: MEMBERS, rows, cursors: {}, outbox: [], deadLetters: [] },
    ['priv.' + uid]: { fights: [], nudges: [], nudge_sends: [], prefs: {}, queued: [], drafts: {} },
  };
  if (convs) sd['ins.' + uid] = convs;
  return sd;
}

describe('insights (webkit)', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
  after(async () => { await browser.close(); });

  // box(req) -> {status, body}; held answers: return a promise to keep the request open. Every box call lands in `boxCalls`.
  async function open({ uid = OLIVER, box, convs, live, auto = [] } = {}) {
    const boxCalls = [];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await context.clock.setFixedTime(new Date(NOW));
    await context.addInitScript(({ sd, auto }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', insAutoDelays: auto };
      if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k])); }
    }, { sd: seed(uid, convs), auto });
    // live: POST /insights answers with a stream the test feeds by hand (window.__sc), so a half-finished answer can be looked at.
    if (live) await context.addInitScript(() => {
      const real = window.fetch; window.__posts = [];
      window.fetch = (u, o) => {
        if (String(u).endsWith('/insights') && o && o.method === 'POST') {
          window.__posts.push(JSON.parse(o.body));
          return Promise.resolve(new Response(new ReadableStream({ start(c) { window.__sc = c; } }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
        }
        return real.call(window, u, o);
      };
    });
    await context.route('**/cycle.css', (r) => r.fulfill({ contentType: 'text/css', body: CSS }));
    await context.route('https://x.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(new URL(r.request().url()).pathname.endsWith('couples') ? [COUPLE] : new URL(r.request().url()).pathname.endsWith('members') ? MEMBERS : []) }));
    await context.route('https://box.test/**', async (route) => {
      const req = route.request(), u = new URL(req.url()), rec = { method: req.method(), path: u.pathname, query: u.search, body: req.postData() ? JSON.parse(req.postData()) : null };
      boxCalls.push(rec);
      const r = box && u.pathname.startsWith('/insights') ? await box(rec) : undefined; // other box paths (state backups) are refused, as when offline
      if (!r) return route.abort();
      if (r.sse) return route.fulfill({ status: 200, contentType: 'text/event-stream', body: r.sse.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('') });
      return route.fulfill({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body) });
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; }); if (process.env.DBG) page.on('console', (m) => console.log('CONSOLE', m.text()));
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tabbar');
    return { context, page, boxCalls };
  }
  const tabs = (page) => page.$$eval('.tabbar .tab', (els) => els.map((e) => e.getAttribute('data-a')));
  const posts = (o) => o.boxCalls.filter((c) => c.method === 'POST' && c.path === '/insights');
  const answer = (text, mode = 'normal', model = 'opus', extra = {}) => ({ sse: [{ t: 'start', mode, model }, { t: 'd', text }, { t: 'done', conversation_id: 'x', answer: text, mode, model, stopped: false, vers: 1, sel: 0, ...extra }] });

  test('footnote: a Source chip under the paragraph opens an inline panel with label, file and the marked excerpt; works offline; an orphan marker shows no chip; reload keeps the chip', async () => {
    const SRC = [{ n: 1, label: 'Rita, Aug 27', file: 'Rita’s advice.md', excerpt: 'Tell yourself I won’t carry yesterday into today', context: 'Before line\nTell yourself I won’t carry yesterday into today\nAfter line', verified: true }];
    const o = await open({ box: async (req) => { if (req.method === 'POST' && req.path === '/insights') return answer('Try the reset[^1] and the other thing[^2].', 'normal', 'opus', { sources: SRC }); } });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'what helps');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.im.a .xrow .xchip');
    assert.deepEqual(await o.page.$$eval('.im.a .xchip', (e) => e.map((x) => x.textContent)), ['Source'], 'one chip; the marker with no source adds none');
    assert.equal(await o.page.$('.im.a sup.fn'), null, 'no pink dot');
    assert.equal(await o.page.textContent('.im.a p'), 'Try the reset and the other thing.');
    const posts0 = posts(o).length;
    await o.context.setOffline(true);
    await o.page.tap('.im.a .xchip');
    assert.equal(await o.page.getAttribute('.im.a .xchip', 'aria-expanded'), 'true');
    assert.equal(await o.page.textContent('.im.a .xpn.source .srcit > b'), 'Rita, Aug 27');
    assert.equal(await o.page.textContent('.im.a .xpn.source .cf'), 'Rita’s advice.md');
    assert.equal(await o.page.textContent('.im.a .xpn.source .cq .hl'), SRC[0].excerpt);
    assert.equal(await o.page.$('.bs.cite'), null, 'no bottom sheet');
    assert.equal(posts(o).length, posts0);
    // Mouse drag across the source text selects it (body is user-select:none app-wide; the source text opts back in).
    const qb = await o.page.locator('.im.a .xpn.source .cq').boundingBox();
    await o.page.mouse.move(qb.x + 2, qb.y + 8); await o.page.mouse.down();
    await o.page.mouse.move(qb.x + qb.width - 4, qb.y + qb.height - 8, { steps: 5 }); await o.page.mouse.up();
    assert.ok((await o.page.evaluate(() => String(getSelection()))).trim().length > 5, 'drag selects source text');
    await o.page.tap('.im.a .xchip');
    assert.equal(await o.page.$('.im.a .xpn'), null, 'a second tap closes it');
    await o.context.setOffline(false);
    await o.page.reload({ waitUntil: 'domcontentloaded' });
    await o.page.waitForSelector('.im.a .xchip');
    await o.context.close();
  });

  test('chips sit on their own row under the block: Example, Why and Source in one row in that order, below the last text line; a second source makes it Sources', async () => {
    const SRC = [{ n: 1, label: 'A', file: 'a.md', excerpt: 'x1', context: 'x1', verified: true }, { n: 2, label: 'B', file: 'b.md', excerpt: 'x2', context: 'x2', verified: false }];
    const TEXT = 'Offer her company gently, then give her space for a good while so the paragraph wraps onto several lines of text here[^1] and again[^2]. <example>Knock first.</example> <why>She needs room.</why>';
    const o = await open({ box: async (req) => { if (req.method === 'POST' && req.path === '/insights') return answer(TEXT, 'normal', 'opus', { sources: SRC }); } });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'q');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.im.a .xrow .xchip');
    assert.deepEqual(await o.page.$$eval('.im.a .xrow .xchip', (e) => e.map((x) => x.textContent)), ['Example', 'Why', 'Sources']);
    const g = await o.page.evaluate(() => {
      const p = document.querySelector('.im.a p'), r = document.createRange(); r.selectNodeContents(p);
      const lines = [...r.getClientRects()], textBottom = Math.max(...lines.map((x) => x.bottom)), row = document.querySelector('.im.a .xrow'), chips = [...row.querySelectorAll('.xchip')].map((c) => c.getBoundingClientRect());
      return { textBottom, rowTop: row.getBoundingClientRect().top, rowLeft: row.getBoundingClientRect().left, pLeft: p.getBoundingClientRect().left, tops: chips.map((c) => Math.round(c.top)), lefts: chips.map((c) => c.left), inP: p.contains(row), nlines: new Set(lines.map((x) => Math.round(x.top))).size };
    });
    assert.ok(g.nlines >= 2, 'the paragraph wraps: ' + JSON.stringify(g));
    assert.ok(g.rowTop >= g.textBottom - 1, 'row is below the last text line ' + JSON.stringify(g));
    assert.ok(!g.inP && Math.abs(g.rowLeft - g.pLeft) <= 1, 'row is left-aligned under the text ' + JSON.stringify(g));
    assert.equal(new Set(g.tops).size, 1, 'all chips share one row');
    assert.ok(g.lefts[0] < g.lefts[1] && g.lefts[1] < g.lefts[2], 'reading order');
    await o.page.tap('.im.a .xchip >> nth=2');
    await o.page.tap('.im.a .xchip >> nth=0');
    assert.equal(await o.page.evaluate(() => [...document.querySelectorAll('.im.a .xpn')].map((e) => e.classList[1]).join()), 'example,source', 'panels follow chip order, below the row');
    assert.equal(await o.page.evaluate(() => document.querySelector('.im.a .xrow').nextElementSibling.classList.contains('xpn')), true);
    assert.deepEqual(await o.page.$$eval('.im.a .xpn.source .srcit > b', (e) => e.map((x) => x.textContent)), ['A', 'B']);
    assert.match(await o.page.textContent('.im.a .xpn.source .srcit:nth-child(2) .cf'), /b\.md · unverified/);
    await o.context.close();
  });

  test('footnote phrase: [phrase][^n] is plain text and the block gets a Source chip; an unsourced one is plain; a streaming partial is hidden', async () => {
    const SRC = [{ n: 1, label: 'Rita, Aug 27', file: 'Rita.md', excerpt: 'carry yesterday', context: 'a\ncarry yesterday\nb', verified: true }];
    const o = await open({ live: true, box: async () => ({ status: 200, body: { ok: true } }) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'q');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.im.st.ld .spin');
    const feed = (e) => o.page.evaluate((x) => window.__sc.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(x) + '\n\n')), e);
    await feed({ t: 'start', mode: 'normal', model: 'opus' });
    await feed({ t: 'd', text: 'Say [carry yesterday][^1] then [half' });
    await o.page.waitForFunction(() => /Say carry yesterday then/.test(document.querySelector('.im.st')?.textContent || ''));
    assert.equal(await o.page.textContent('.im.st'), 'Say carry yesterday then');
    await feed({ t: 'done', conversation_id: 'x', answer: 'Say [carry yesterday][^1] then [plain one][^2].', mode: 'normal', model: 'opus', stopped: false, vers: 1, sel: 0, sources: SRC });
    await o.page.waitForSelector('.im.a .xchip');
    assert.equal(await o.page.textContent('.im.a p'), 'Say carry yesterday then plain one.');
    assert.equal((await o.page.$$('.im.a .xchip')).length, 1);
    assert.equal((await o.page.$$('.cp')).length, 0);
    assert.equal(await o.page.$eval('.im.a', (e) => getComputedStyle(e).textDecorationLine), 'none');
    await o.page.tap('.im.a .xchip');
    assert.equal(await o.page.textContent('.im.a .xpn.source .cq .hl'), 'carry yesterday');
    await o.context.close();
  });

  test('footnote panel: the source renders as formatted markdown (headings, nested bullets, bold, no wikilinks) and highlights the whole item holding the excerpt', async () => {
    const ctx = '---\ntitle: x\n---\n### Morning Routine\n- **Waking up** feels heavy\n  - Name something to be thankful for first\n  - See [[2026-08-27 Talkspace session|the session]]\n- Second item\n\nPlain paragraph';
    const SRC = [{ n: 1, label: 'Rita, Aug 27', file: 'Rita.md', excerpt: '  - Name something to be thankful for first', context: ctx, verified: true }];
    const o = await open({ box: async (req) => { if (req.method === 'POST' && req.path === '/insights') return answer('Do [this][^1].', 'normal', 'opus', { sources: SRC }); } });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'q');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.im.a .xchip');
    await o.page.tap('.im.a .xchip');
    await o.page.waitForSelector('.xpn.source .cq');
    const txt = await o.page.textContent('.xpn.source .cq');
    assert.ok(!txt.includes('###') && !/(^|\n)\s*- /.test(txt) && !txt.includes('**') && !txt.includes('[[') && !txt.includes('title: x'), txt);
    assert.equal(await o.page.textContent('.xpn.source .cq h5'), 'Morning Routine');
    assert.equal((await o.page.$$('.xpn.source .cq li')).length, 4);
    assert.equal((await o.page.$$('.xpn.source .cq li li')).length, 2, 'indented bullets nest');
    assert.equal(await o.page.textContent('.xpn.source .cq b'), 'Waking up');
    assert.equal((await o.page.$$('.xpn.source .cq .hl')).length, 1);
    assert.equal(await o.page.textContent('.xpn.source .cq .hl'), 'Name something to be thankful for first');
    assert.ok((await o.page.textContent('.xpn.source .cq')).includes('the session'));
    await o.context.close();
  });
  test('a bold Label: run on after a sentence renders as its own paragraph; a label opening a paragraph or bold mid-sentence is untouched', async () => {
    const o = await open({ live: true, box: async () => ({ status: 200, body: { ok: true } }) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'q');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.im.st.ld .spin');
    const feed = (e) => o.page.evaluate((x) => window.__sc.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(x) + '\n\n')), e);
    await feed({ t: 'start', mode: 'normal', model: 'opus' });
    await feed({ t: 'done', conversation_id: 'x', answer: 'It\u2019s on the brief. **Topic:** dates with no room. **The question to bring:** what helps?\n\nKeep it **short: ok** now.', mode: 'normal', model: 'opus', stopped: false, vers: 1, sel: 0 });
    await o.page.waitForSelector('.im.a p');
    assert.deepEqual(await o.page.$$eval('.im.a p', (e) => e.map((x) => x.textContent)), ['It\u2019s on the brief.', 'Topic: dates with no room.', 'The question to bring: what helps?', 'Keep it short: ok now.']);
    assert.equal(await o.page.$eval('.im.a b', (e) => getComputedStyle(e).webkitTextStrokeWidth), '0.6px', 'bold in answers is stroked heavier than the 700 face alone');
    await o.context.close();
  });
  test('example/why blocks: collapsed chips after the point, tap opens the block on the same frame with its footnote still tappable, a partial block is held back while streaming, an old answer is unchanged', async () => {
    const SRC = [{ n: 1, label: 'BPD research', file: 'shame.md', excerpt: 'shame precedes urges', context: 'a\nshame precedes urges\nb', verified: true }];
    const TEXT = 'Offer her company gently, then give her space. <example>Knock and say "I\'m here if you want company", then leave the door ajar.</example>\n\n- Don\'t bring up the fight yet. <why>Shame precedes [urges to self-injure][^1].</why>';
    const o = await open({ live: true, box: async () => ({ status: 200, body: { ok: true } }) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'q');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.im.st.ld .spin');
    const feed = (e) => o.page.evaluate((x) => window.__sc.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(x) + '\n\n')), e);
    await feed({ t: 'start', mode: 'normal', model: 'opus' });
    await feed({ t: 'd', text: 'Offer her company gently. <example>Knock and sa' });
    await o.page.waitForFunction(() => /Offer her company gently\./.test(document.querySelector('.im.st')?.textContent || ''));
    assert.equal(await o.page.textContent('.im.st'), 'Offer her company gently.', 'an unclosed block is held back');
    await feed({ t: 'd', text: 'y hi</exa' });
    assert.equal(await o.page.textContent('.im.st'), 'Offer her company gently.', 'a half-typed closing tag is held back too');
    await feed({ t: 'done', conversation_id: 'x', answer: TEXT, mode: 'normal', model: 'opus', stopped: false, vers: 1, sel: 0, sources: SRC });
    await o.page.waitForSelector('.im.a .xchip');
    assert.deepEqual(await o.page.$$eval('.im.a .xchip', (e) => e.map((x) => x.textContent)), ['Example', 'Why']);
    assert.equal(await o.page.$('.im.a .xpn'), null, 'collapsed by default');
    assert.doesNotMatch(await o.page.textContent('.im.a'), /Knock|Shame|<example>/);
    await o.context.setOffline(true);
    await o.page.tap('.im.a .xchip >> nth=0');
    assert.match(await o.page.textContent('.im.a .xpn.example'), /Knock and say .I.m here if you want company/);
    assert.equal(await o.page.getAttribute('.im.a .xchip >> nth=0', 'aria-expanded'), 'true');
    await o.page.tap('.im.a .xchip >> nth=1');
    assert.equal((await o.page.$$('.im.a .xpn')).length, 2);
    assert.equal(await o.page.textContent('.im.a .xpn.why p'), 'Shame precedes urges to self-injure.');
    // Spacing: a chip sits one margin (6px) after its point with no text space; the source dot hugs the word before it and the period after it.
    assert.equal(await o.page.$('.im.a sup.fn'), null, 'the why block\'s marker is a Source chip in its panel, never a dot');
    assert.equal(await o.page.evaluate(() => [...document.querySelectorAll('.im.a .xpn')].map((e) => e.classList[1]).join()), 'example,why', 'blocks keep reading order');
    await o.page.tap('.im.a .xpn.why .xchip');
    assert.equal(await o.page.textContent('.im.a .xpn.why .xpn.source .cq .hl'), 'shame precedes urges');
    await o.page.tap('.im.a .xchip >> nth=0');
    assert.equal(await o.page.$('.im.a .xpn.example'), null, 'a second tap closes it');
    await o.context.setOffline(false);
    await o.context.close();
    const old = await open({ live: true, box: async () => ({ status: 200, body: { ok: true } }) });
    await old.page.click('[data-a="tab:insights"]');
    await old.page.fill('[data-d="ins_msg"]', 'q');
    await old.page.click('[data-a="inssend"]');
    await old.page.waitForSelector('.im.st.ld .spin');
    const feed2 = (e) => old.page.evaluate((x) => window.__sc.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(x) + '\n\n')), e);
    await feed2({ t: 'start', mode: 'normal', model: 'opus' });
    await feed2({ t: 'done', conversation_id: 'x', answer: 'Plain old answer with a < b and a list:\n\n- one\n- two', mode: 'normal', model: 'opus', stopped: false, vers: 1, sel: 0 });
    await old.page.waitForSelector('.im.a li');
    assert.equal(await old.page.$('.xchip'), null);
    assert.match(await old.page.textContent('.im.a'), /Plain old answer with a < b and a list:/);
    await old.context.close();
  });
  test('remember chip: labelled "Remember", collapsed after the point, opens with the affirmation, partial tag held back while streaming', async () => {
    const o = await open({ live: true, box: async () => ({ status: 200, body: { ok: true } }) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'q');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.im.st.ld .spin');
    const feed = (e) => o.page.evaluate((x) => window.__sc.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(x) + '\n\n')), e);
    await feed({ t: 'start', mode: 'normal', model: 'opus' });
    await feed({ t: 'd', text: 'Breathe first. <remem' });
    await o.page.waitForFunction(() => /Breathe first\./.test(document.querySelector('.im.st')?.textContent || ''));
    assert.equal(await o.page.textContent('.im.st'), 'Breathe first.', 'a half-typed opening tag is held back');
    await feed({ t: 'done', conversation_id: 'x', answer: 'Breathe first. <remember>She loves to cook.</remember>', mode: 'normal', model: 'opus', stopped: false, vers: 1, sel: 0 });
    await o.page.waitForSelector('.im.a .xchip');
    assert.deepEqual(await o.page.$$eval('.im.a .xchip', (e) => e.map((x) => x.textContent)), ['Remember']);
    assert.equal(await o.page.$('.im.a .xpn'), null, 'collapsed by default');
    assert.doesNotMatch(await o.page.textContent('.im.a'), /loves to cook|<remember>/);
    await o.page.tap('.im.a .xchip');
    assert.equal(await o.page.textContent('.im.a .xpn.remember'), 'She loves to cook.');
    await o.context.close();
  });

  // A touch held 500ms on a sentence (synthetic: WebKit has no real touch long-press driver here); the point is the first word of `sentence`.
  const longPress = async (page, sel, sentence) => {
    await page.evaluate(({ sel, sentence }) => {
      const root = document.querySelector(sel), w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n, r;
      while ((n = w.nextNode())) { const k = n.textContent.indexOf(sentence); if (k >= 0) { r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 2); break; } }
      const b = r.getBoundingClientRect(), x = b.left + 2, y = b.top + b.height / 2, t = document.createTouch(window, root, 1, x, y, x, y), l = document.createTouchList(t), ev = new TouchEvent('touchstart', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'touches', { value: l }); root.dispatchEvent(ev);
    }, { sel, sentence });
    await page.waitForTimeout(650);
  };

  test('flag a span: long-press a sentence opens the sheet with that quote; Save marks it with no network; Save and rewrite flags, shows a spinner and replaces the reply in place', async () => {
    const A1 = 'Give her space with the door open. Then check in later.', A2 = 'Knock once and let her pick.';
    let release; const gate = new Promise((r) => { release = r; });
    const o = await open({ box: async (req) => {
      if (req.method === 'PATCH') return { status: 200, body: {} };
      if (req.method === 'POST' && req.path === '/insights') { if (req.body.regenerate) { await gate; return answer(A2); } return answer(A1); }
    } });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'she shut the door');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.im.a');
    await longPress(o.page, '.im.a', 'Then check in later.');
    await o.page.waitForSelector('.bs.flgs .flq');
    assert.equal(await o.page.textContent('.bs.flgs .flq'), 'Then check in later.', 'the pressed sentence, not the whole message');
    await o.page.keyboard.press('Escape'); await o.page.tap('.dim'); await o.page.waitForSelector('.bs.flgs', { state: 'detached' });
    assert.equal((await o.page.$$('mark.flg')).length, 0, 'closing the sheet flags nothing');
    await longPress(o.page, '.im.a', 'Give her space with the door open.');
    await o.page.waitForSelector('.bs.flgs .flq');
    assert.equal(await o.page.textContent('.bs.flgs .flq'), 'Give her space with the door open.');
    await o.page.fill('[data-d="flag_reason"]', 'she likes privacy when overwhelmed');
    await o.context.setOffline(true);
    const calls0 = o.boxCalls.length;
    await o.page.tap('[data-a="flagsave:0"]');
    await o.page.waitForSelector('mark.flg');
    assert.equal(await o.page.textContent('mark.flg'), 'Give her space with the door open.', 'the span is marked on the same frame');
    await o.context.setOffline(false);
    // the failed save left a visible Retry; a second flag on the last reply, with a rewrite
    await longPress(o.page, '.im.a', 'Then check in later.');
    await o.page.waitForSelector('.bs.flgs .flq');
    await o.page.fill('[data-d="flag_reason"]', 'too vague');
    await o.page.tap('[data-a="flagsave:1"]');
    await o.page.waitForSelector('.im.st.ld .spin, .im.a .spin');
    await o.page.waitForFunction(() => window.__x !== 1);
    release();
    await o.page.waitForFunction((t) => document.body.textContent.includes(t), A2);
    const patches = o.boxCalls.filter((c) => c.method === 'PATCH' && c.body.flag).map((c) => c.body.flag);
    assert.deepEqual(patches.at(-1), { index: 1, quote: 'Then check in later.', reason: 'too vague' });
    const rw = posts(o).at(-1).body; assert.equal(rw.regenerate, true); assert.deepEqual(rw.critique, { quote: 'Then check in later.', reason: 'too vague' });
    assert.ok(o.boxCalls.length > calls0);
    await o.context.close();
  });
});
