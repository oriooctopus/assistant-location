// Generic layout sweep: every Cycle screen and the main sheets, seeded with realistic content and a 14-char partner
// name ("Alexandria Rae"), at 375 and 430px. Each one is checked for the CLASS of bug that keeps shipping one at a time
// (see CycleApp/web/LAYOUT.md): glyphs spilling out of their control, overlapping sibling controls, horizontal overflow,
// content jammed under the pink band, undersized tap targets. Add every new screen or sheet to SCENARIOS below.
// WebKit only (WKWebView parity): needs GL_WEBKIT_PW / GL_WEBKIT_EXEC. LAYOUT_SHOTS=<dir> writes <screen>-<width>.png.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HAS_WK = !!(process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC);
const pw = HAS_WK ? await import(process.env.GL_WEBKIT_PW) : null;
const URL_ = 'file://' + path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web/index.html');
const CSS = fs.readFileSync(fileURLToPath(new URL('../../CycleApp/web/cycle.css', import.meta.url)), 'utf8') + '\n#fx{display:none}';
const SHOTS = process.env.LAYOUT_SHOTS;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

// Minimum distance (px) from the bottom of the header (.hd) to the top of the first content under it.
// Measured on the existing screens at 375 and 430: Auth, Setup, Fight detail, Nudge screens, Acks use 22 (the .p2 main gap);
// Home and Points 28, Cycle 24. Tap-target height is deliberately not swept: tags, plus and points chips are small by design.
const BAND_GAP = 22;
// Min px from the rotated band's lower edge (a diagonal, lowest on the left) to the first content's ink, at its left and right edge.
// Measured at 375/430: other screens 11.9 (To-dos at 430) to 39; the chat was 8.9 and 7, which read as touching the slash.
const BAND_DIAG = 11;
const PILL_INSET = 4; // min px between a pill's glyphs and its left/right edge
// Min vertical px between stacked blocks, measured ink to ink. A frame is any bordered/filled box at least CTRL_H tall
// (text boxes, pills, cards; smaller tags and badges count as text). A rule is a one-sided border line. Text to text is
// unchecked (headings and their meta lines sit tight on purpose). Set after Oliver flagged the same cramped look on the
// intensity rule, the When row and the to-do sheet rows; stacked cards and buttons use 10 by design.
const MIN_V = { frame: 10, rule: 10 };
const CTRL_H = 30;

const ME = 'u-me', HER = 'u-her', PARTNER = 'Alexandria Rae';
const NOW = '2026-10-21T15:00:00Z'; // Wed 11:00 New York
const iso = (hoursAgo) => new Date(Date.parse(NOW) - hoursAgo * 36e5).toISOString();
const base = { couple_id: 'c1', created_at: iso(72), updated_at: iso(72), deleted_at: null };
const td = (id, o) => ({ ...base, id, owner_id: ME, created_by: ME, item_id: null, fight_marker_id: null, title: id, description: null, type: 'task',
  due_date: null, target: null, period: null, points_earn: null, points_miss: null, needs_note: false, edited_at: null, tally: 0, done_at: null, ...o });
const item = (id, o) => ({ ...base, id, sender_id: ME, recipient_id: HER, kind: 'ask', body: id, ask_type: 'task', description: null, due_date: null, target: null,
  period: null, points_earn: null, points_miss: null, needs_note: false, origin: null, response_type: null, fight_marker_id: null,
  held_until: new Date(Date.parse(NOW) + 45 * 6e4).toISOString(), status: 'held', delivered_at: null, opened_at: null, kept: null, ...o });
const nudge = (id, body, o) => ({ ...base, id, author_id: ME, body, tag: 'Calm', pinned: false, sort_order: 0, archived_at: null, ...o });

const TODOS = [
  td('t-mine', { fight_marker_id: 'fm5', title: 'Book the dentist appointment', description: 'Ask about the Tuesday slot', due_date: '2026-10-23' }),
  td('t-habit', { title: 'Stretch for ten minutes every morning', type: 'habit', target: 3, period: 'week' }),
  td('t-month', { title: 'Call mum', type: 'habit', target: 20, period: 'month' }),
  td('t-from-her', { title: 'Take the bins out', created_by: HER }),
  td('t-resp', { fight_marker_id: 'fm5', title: 'Apologise', type: 'response', created_by: HER }),
  td('t-note', { title: 'Water the plants', needs_note: true }),
  td('t-late-mine', { title: 'Sort out the whole of the paperwork for the car before the end of the month', due_date: '2026-10-15' }),
  td('t-late-long', { title: 'Can you tell me what you are doing for the whole of next weekend so that I can plan around it please', owner_id: HER, created_by: ME, due_date: '2026-10-15' }),
  td('t-hers', { fight_marker_id: 'fm5', title: 'Renew the car insurance', owner_id: HER, created_by: ME, due_date: '2026-10-25' }),
  td('t-hers-h', { title: 'Run', owner_id: HER, created_by: ME, type: 'habit', target: 2, period: 'day' }),
  // Owning up: one open of mine, one she finished with a long note (Home card + view page).
  td('t-note-open', { title: 'I went quiet when you asked about Friday and left the room', type: 'task', needs_note: true, points_earn: 0, points_miss: 0 }),
  td('t-note-done', { title: 'I interrupted you at dinner and brushed off what you said', type: 'task', owner_id: HER, created_by: HER, needs_note: true, done_at: iso(6) }),
  // Scheduled: stamped with a future time, so they show only under the To do screen's "Scheduled" section until then.
  // Raise issue: one delivered each way (apologize owed by her, change owed by me) plus one she finished.
  td('t-iss-mine', { title: 'You went quiet at dinner and I did not know whether I had done something wrong', owner_id: HER, created_by: ME, type: 'task', needs_note: true, item_id: 'i-iss-sent', created_at: iso(30) }),
  td('t-iss-done', { title: 'Please text when you are running late', owner_id: HER, created_by: ME, item_id: 'i-iss-done', created_at: iso(60), done_at: iso(40) }),
  td('t-iss-hers', { title: 'You promised to call the landlord about the heating and it is still not done', type: 'task', created_by: HER, item_id: 'i-iss-hers', created_at: iso(20) }),
  td('t-sched-me', { title: 'Renew the passport before the trip in March', created_at: iso(-44) }),
  td('t-sched-her', { title: 'Take the recycling out', owner_id: HER, created_by: ME, item_id: 'i-sched', created_at: iso(-20) }),
];
const SHARED = {
  couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60 },
  members: [{ user_id: ME, name: 'Me', checkin_time: '21:00' }, { user_id: HER, name: PARTNER, checkin_time: '21:00' }],
  rows: {
    items: Object.fromEntries([item('i-kg', { kind: 'kudos', ask_type: null, body: 'Thank you for cooking when I was exhausted this week', gift_points: 5, status: 'delivered', delivered_at: iso(30), held_until: null }),
      item('i-kr', { kind: 'kudos', ask_type: null, sender_id: HER, recipient_id: ME, body: 'You listened', points: false, status: 'delivered', delivered_at: iso(10), held_until: null }),
      item('i-iss-held', { body: 'You said you would plan the weekend and then left it all to me again, and I would like that to change', origin: 'issue', response_type: 'change', held_until: iso(-10) }),
      item('i-iss-ready', { body: 'You brushed me off in front of your friends', origin: 'issue', response_type: 'apologize', ask_type: 'task', needs_note: true, held_until: iso(1) }),
      item('i-iss-sent', { body: 'You went quiet at dinner', origin: 'issue', response_type: 'apologize', ask_type: 'task', needs_note: true, status: 'delivered', delivered_at: iso(30), held_until: iso(31) }),
      item('i-iss-done', { body: 'Please text when you are running late', origin: 'issue', response_type: 'change', status: 'delivered', delivered_at: iso(60), held_until: iso(61) }),
      item('i-iss-hers', { body: 'You promised to call the landlord', origin: 'issue', response_type: 'change', sender_id: HER, recipient_id: ME, status: 'delivered', delivered_at: iso(20), held_until: iso(21) }),
      item('i-held', { body: 'Clean the kitchen before Sunday dinner' }),
      item('i-drop', { body: 'Stop leaving the washing up until the morning', status: 'dropped', held_until: iso(5) }),
      item('i-ready', { body: 'Pick up the parcel', held_until: iso(1) }),
      item('i-sched', { body: 'Take the recycling out', held_until: null, status: 'delivered', delivered_at: iso(-20) })].map((r) => [r.id, r])),
    todos: Object.fromEntries(TODOS.map((r) => [r.id, r])),
    // View-page thread: a long unbroken word and a long sentence from the partner so wrapping is exercised.
    todo_comments: Object.fromEntries([
      { ...base, id: 'tc1', todo_id: 't-hers', author_id: ME, body: 'Can you do this before Friday, the quote runs out then and the price goes up again', created_at: iso(30) },
      { ...base, id: 'tc3', todo_id: 't-hers', author_id: ME, body: 'Removed text', created_at: iso(20), deleted_at: iso(19) },
      { ...base, id: 'tc2', todo_id: 't-hers', author_id: HER, body: 'Supercalifragilisticexpialidocious_policy_number_1234567890_ok', created_at: iso(5) },
    ].map((r) => [r.id, r])),
    // Nudged today already, so the habit's view page shows the disabled "Nudged" state.
    todo_nudges: { tn1: { ...base, id: 'tn1', todo_id: 't-hers-h', sender_id: ME, created_at: iso(1) } },
    todo_events: { e2: { ...base, id: 'e2', todo_id: 't-note-done', user_id: HER, kind: 'done', at: iso(6), note: 'I went quiet because I felt judged, and next time I will say so instead of leaving' }, e1: { ...base, id: 'e1', todo_id: 't-habit', user_id: ME, kind: 'tally', at: iso(2), note: null } },
    checkins: {},
    fight_markers: { fm5: { ...base, id: 'fm5', logged_by: HER, at: iso(26), repaired_at: null, hit_self: false, hit_related: false, intensity: 3, summary: 'We argued about the weekend plans and it escalated into whether either of us ever really listens to the other one' },
      fm4: { ...base, id: 'fm4', logged_by: ME, at: iso(0.1), created_at: iso(0.1), repaired_at: null, hit_self: false, hit_related: false }, fm1: { ...base, id: 'fm1', logged_by: ME, at: iso(30), repaired_at: null, hit_self: false, hit_related: false, intensity: 3 },
      fm2: { ...base, id: 'fm2', logged_by: HER, at: iso(5), repaired_at: null, hit_self: null, hit_related: null, intensity: 2 },
      fm3: { ...base, id: 'fm3', logged_by: HER, at: iso(29), repaired_at: iso(20), hit_self: true, hit_related: false, hit_count: 1, intensity: 4 } },
    // One challenge per card state, with a long partner name and a long title so the card row is swept at its worst.
    challenges: Object.fromEntries([
      { ...base, id: 'c-new', name: 'No snacking', start: '2026-10-01', for_user: HER, breaks_on: 'tap', accepted_at: null, rule: 'r' },
      { ...base, id: 'c-goal', name: 'Mental health work every single day', start: '2026-10-19', for_user: ME, breaks_on: 'goal', goal_days: 10, goal_window_days: 14, goal_earn: 150, goal_miss: 50, accepted_at: iso(48), rule: 'r' },
      { ...base, id: 'c-done', name: 'Sleep early', start: '2026-10-05', for_user: ME, breaks_on: 'goal', goal_days: 1, goal_window_days: 14, goal_earn: 10, goal_miss: 5, accepted_at: iso(400), rule: 'r' },
      { ...base, id: 'c-fail', name: 'Stretch', start: '2026-10-05', for_user: ME, breaks_on: 'goal', goal_days: 10, goal_window_days: 3, goal_earn: 10, goal_miss: 5, accepted_at: iso(400), rule: 'r' },
    ].map((r) => [r.id, r])),
    challenge_days: Object.fromEntries([
      { ...base, id: 'cd1', challenge_id: 'c-goal', day: '2026-10-20', note: 'chapter 2', by: ME },
      { ...base, id: 'cd3', challenge_id: 'c-goal', day: '2026-10-21', note: 'Day 3 summary\n## Research notes\n- A longer research bullet that wraps onto a second line so the seen circle sits beside two lines of text\n- Short seen one\n- Third one with my comment\n- Fourth has her comment\n## Mental Health Exercise\n### Card one\n**Q one?**\nan answer', by: ME },
      { ...base, id: 'cd2', challenge_id: 'c-done', day: '2026-10-12', note: 'ok', by: ME },
    ].map((r) => [r.id, r])),
    challenge_day_marks: Object.fromEntries([
      { ...base, id: 'm1', day_id: 'cd3', item: 'Short seen one', by: ME, seen_at: iso(3), comment: null },
      { ...base, id: 'm2', day_id: 'cd3', item: 'Third one with my comment', by: ME, seen_at: iso(3), comment: 'Worth rereading before Thursday, it matches what we talked about' },
      { ...base, id: 'm3', day_id: 'cd3', item: 'Fourth has her comment', by: HER, seen_at: iso(3), comment: 'This one hit home for me' },
    ].map((r) => [r.id, r])),
    fight_vents: {},
    fight_notes: { fn1: { ...base, id: 'fn1', fight_marker_id: 'fm1', author_id: ME, created_at: iso(30), body: 'I raised my voice about the dishes' } },
    rewards: { r1: { ...base, id: 'r1', name: 'Breakfast in bed', price: 40, archived: false, art: null }, r2: { ...base, id: 'r2', name: 'Pick the next film', price: 120, archived: false, art: null }, r3: { ...base, id: 'r3', name: 'Breast implants', price: 5, archived: false, art: 'upgrading' }, r4: { ...base, id: 'r4', name: 'Breast implants', price: 10000, archived: false, art: 'cupid' }, r5: { ...base, id: 'r5', name: 'Plain', price: 5, archived: false, art: null }, r6: { ...base, id: 'r6', name: 'Shopping', price: 5, archived: false, art: 'shopper' } },
    redemptions: { rd2: { ...base, id: 'rd2', reward_id: 'r2', requested_by: ME, status: 'pending', price: 120, decided_by: null, decided_at: null }, rd1: { ...base, id: 'rd1', reward_id: 'r1', requested_by: HER, status: 'pending', price: 40, decided_by: null, decided_at: null } },
    nudges: { n1: nudge('n1', 'You are doing fine, take a breath'), n2: nudge('n2', 'Done one', { done_at: iso(20) }), n3: nudge('n3', 'Archived reminder about water', { archived_at: iso(40) }) },
    nudge_sends: { s1: { ...base, id: 's1', nudge_id: 'n1', sender_id: HER, recipient_id: ME, body: 'You are doing fine', deliver_at: iso(3), opened_at: null },
      s2: { ...base, id: 's2', nudge_id: 'n1', sender_id: ME, recipient_id: HER, body: 'You are doing fine, take a breath', deliver_at: iso(26), opened_at: iso(25) },
      s3: { ...base, id: 's3', nudge_id: 'n1', sender_id: ME, recipient_id: HER, body: 'Tomorrow morning reminder', deliver_at: iso(-14), opened_at: null } },
    nudge_replies: { rp1: { ...base, id: 'rp1', send_id: 's2', author_id: ME, body: 'Removed reply', created_at: iso(24), deleted_at: iso(23) }, rp2: { ...base, id: 'rp2', send_id: 's2', author_id: HER, body: 'Thank you', created_at: iso(23) } },
    nudge_awards: { aw1: { ...base, id: 'aw1', author_id: ME, recipient_id: HER, nudge_id: 'n2', body: 'Done one', points: 30, payout: '3mo', done_at: iso(20), stopped_at: null } },
  },
  cursors: {}, outbox: [],
};
// Fight detail with a summary, the Missing block and the collapsed note row. Its own page (seed 'fightsum'): these rows on the shared
// page changed the Week ledger that the week scenario measures.
const FIGHT_SUMMARY = {
  fight_markers: { fm6: { ...base, id: 'fm6', logged_by: HER, at: iso(24 * 40), repaired_at: null, hit_self: false, hit_related: false, intensity: 3, summary_notes_at: iso(24 * 39),
    summary_beats: [{ lead: 'It started small', text: 'The weekend plans were never settled, and each of you read the silence as the other not caring.', after: [] }, { lead: 'It escalated', text: 'Voices went up about the dishes, then about who listens, until you both stopped talking.', after: [] }],
    gaps: { [ME]: 'What you were feeling right before the dishes comment, and whether anything had happened earlier that day.' } } },
  fight_notes: { fn6: { ...base, id: 'fn6', fight_marker_id: 'fm6', author_id: HER, created_at: iso(24 * 40 - 1), body: 'I felt unheard and said things I did not mean' } },
  // Vents: mine opening later (tag with a date), mine open, her covered (long name on the cover), her open and long, and one not yet due (must not show).
  fight_vents: Object.fromEntries([
    { ...base, id: 'fv1', fight_marker_id: 'fm6', author_id: ME, reveal: 'tap', body: 'I was so angry I could not even look at you', visible_at: iso(-30), created_at: iso(24 * 40 - 3) },
    { ...base, id: 'fv2', fight_marker_id: 'fm6', author_id: ME, reveal: 'open', body: 'You never listen and then act like I am the one who is difficult every single time', visible_at: iso(24 * 40 - 3), created_at: iso(24 * 40 - 4) },
    { ...base, id: 'fv3', fight_marker_id: 'fm6', author_id: HER, reveal: 'tap', body: 'Hidden until tapped', visible_at: iso(24 * 40 - 5), created_at: iso(24 * 40 - 5) },
    { ...base, id: 'fv4', fight_marker_id: 'fm6', author_id: HER, reveal: 'open', body: 'I just needed you to say sorry and it took three days and a whole lot of silence before you did', visible_at: iso(24 * 40 - 6), created_at: iso(24 * 40 - 6) },
    { ...base, id: 'fv5', fight_marker_id: 'fm6', author_id: HER, reveal: 'open', body: 'Not due yet', visible_at: iso(-5), created_at: iso(24 * 40 - 7) },
  ].map((r) => [r.id, r])),
};
// Home partner cards (.nc.pt): a one-word nudge and a ~120 char one that clamps at 3 lines. Own page (seed 'partnercards'): these
// sends on the shared page changed the Week ledger that the week scenario measures.
const PARTNER_CARDS = { nudge_sends: {
  s4: { ...base, id: 's4', nudge_id: 'n1', sender_id: HER, recipient_id: ME, body: 'Charger', deliver_at: iso(2), opened_at: null },
  s5: { ...base, id: 's5', nudge_id: 'n1', sender_id: HER, recipient_id: ME, body: 'Please remember to call the landlord about the heating today, it has been cold for a week and I keep forgetting to ask', deliver_at: iso(2.5), opened_at: null } } };
const seed = (couple, extra) => ({
  session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: ME, email: 'me@x.test' } },
  ['shared.' + ME]: couple ? (extra ? { ...SHARED, rows: Object.fromEntries(Object.entries(SHARED.rows).map(([t, r]) => [t, { ...r, ...extra[t] }])) } : SHARED) : { couple: null, members: [], rows: {}, cursors: {}, outbox: [] },
  ['priv.' + ME]: { fights: [{ id: 'fm4', at: Date.parse(NOW) - 0.1 * 36e5, logged_at: Date.parse(NOW) - 0.1 * 36e5, intensity: 3 }, { id: 'f1', at: iso(30), intensity: 3 }, { id: 'f2', at: iso(24 * 20), intensity: 2 }], affirmations: [], prefs: {},
    queued: [{ body: 'Pick up milk on the way home' }], paused: [{ id: 'p1', who: 'them', at: Date.parse(NOW) + 3 * 864e5, f: { title: 'Book the dentist for both of us before the end of the month', description: null, type: 'task', due_date: null, target: null, period: null, points_earn: 0, points_miss: 0, needs_note: false } }], nudges: [], nudge_sends: [], fightJournal: { fm6: { at: Date.parse(NOW), entries: [{ key: 'k1', at: iso(24 * 40 - 1), text: 'Invented line about the evening.\n\n'.repeat(8) + 'x'.repeat(90) }, { key: 'k2', at: iso(24 * 38), text: 'Short invented note.' }] } }, vents: [{ id: 'pv1', fight_marker_id: 'fm6', body: 'Only for me, and it is a longer one so the card wraps onto more than one line', created_at: iso(24 * 40 - 2) }], kudos: [{ id: 'pk1', body: 'I walked away instead of arguing', created_at: iso(8) }],
    nudges: [{ id: 'pn1', body: 'Take a walk before answering', pinned: true, sort_order: 0, archived_at: null, created_at: iso(300), updated_at: iso(300), deleted_at: null }, { id: 'pn2', body: 'Say what I need and not what she did, then ask for the evening together before anything else is decided', pinned: false, sort_order: 0, archived_at: null, created_at: iso(200), updated_at: iso(200), deleted_at: null }],
    // I'm upset: a finished one with a follow-up still to come and one that is due (outcome chips, notes, reminder field).
    upsets: [{ id: 'up1', created_at: iso(30), updated_at: iso(30), step: 'where', dump: 'I was so angry that the weekend plans fell through again and I did not say anything', her: 'She felt ignored', need: 'A proper evening together', done_at: iso(29), routed: { fightId: 'fm6', todoIds: [], issueId: null, talk: false }, follow: { at: iso(-10), hours: 24, done: null }, sug: null },
      { id: 'up2', created_at: iso(60), updated_at: iso(60), step: 'where', dump: 'Short dump', her: '', need: '', done_at: iso(59), routed: { fightId: null, todoIds: [], issueId: null, talk: false }, follow: { at: iso(1), hours: 24, done: null }, sug: null }] },
});

// The sweep has no server: box and install fetches (and config.js) fail by design and are not layout errors.
const NO_SERVER = /config\.js|Cross origin requests|access control checks|Load failed/;
// Chat (Insights) is Oliver-only: the couple seed re-keyed to his uid, plus one cached chat whose first message is a long user bubble.
const INSIGHTS_UID = '78b76b33-e11c-4491-baa4-28aa38bd17c6';
const chatSeed = () => {
  const s = JSON.parse(JSON.stringify(seed(true)).replaceAll(ME, INSIGHTS_UID));
  const long = 'Something I want to talk about with the therapist is I think she is still not working on stuff that I have made clear is very important and critical for our relationship like integrating her task app with the relationship app. I know I am not supposed to parent her but it does bother me a lot';
  s['ins.' + INSIGHTS_UID] = { convs: [{ id: 'c1', title: 'Therapist', updated_at: iso(5), pinned: false, model: null, gem: null }], x: { chips: [
    { label: 'Make her feel better', body: 'Break the cycle. Warm, not fake.\n- Give her a kiss\n- Say "I love you"' },
    { label: 'Calm down', body: 'Calm yourself first, then you can warm up.\n- Get closure\n- Listen to music\n- Make her feel better', subs: [{ label: 'Get closure', body: 'You can trust yourself without closure.\n- Set a check-in\n- ' + long }] },
    { label: 'Why not be cold', body: 'It hurts you both, and more if you change your mind.\n- ' + long + '\n- It makes you feel bad' }] },
    byId: { c1: { id: 'c1', title: 'Therapist', updated_at: iso(5), local: true, messages: [{ role: 'user', text: long }, { role: 'assistant', text: 'That sounds frustrating.' }] } },
    // Esme's therapist's chats (read-only view): a long title and a long question.
    th: { convs: [{ id: 'th1', title: long, updated_at: iso(60) }, { id: 'th2', title: 'Short', updated_at: iso(2000) }], byId: { th1: { id: 'th1', title: long, updated_at: iso(60), messages: [{ role: 'user', text: long }, { role: 'assistant', text: 'He said he wants to **stay calm** in fights.\n- one\n- two' }] } } } };
  return s;
};

// Evals scenario screen (Oliver-only): one picked scenario with a written Good answer and four candidates, so both tabs (Write answer / Pick from 4) can be opened.
const EV = 'ev000000-0000-4000-8000-000000000001';
const evalsSeed = () => {
  const s = chatSeed();
  s['ins.' + INSIGHTS_UID].x = { evals: [{ id: EV, status: 'picked', title: 'Shut down emotionally', situation: 'He went quiet after the argument', message: 'I just cannot talk right now', at: iso(30), tldr: 'He shut down after an argument and said he could not talk.', tldr_stale: false, source: '', context: [],
    fields: [{ id: 'fld0001', label: 'Good answer', text: 'Normalizes shutdown as his body still processing; one step for tonight; no pushing him to feel warm.\nEncourages him to write how he feels, and if necessary set a checkin or timer. Discourages extended rumination' }],
    cands: [0, 1, 2, 3].map((n) => ({ id: 'cand000' + n, gist: 'Gist ' + n, text: 'Candidate answer number ' + n + ' that goes on for a little while so it wraps' })), gen: { status: 'done', total: 4 },
    created_at: iso(40), updated_at: iso(30), history: [{ at: iso(40), change: 'created' }] }] };
  return s;
};

// Each scenario is a sequence of data-a actions fired from the Today tab. `signedOut`/`setup` use their own seed.
const SCENARIOS = [
  ['chat', { seed: 'chat', steps: ['tab:insights', 'insopen:c1'] }], ['chips', { seed: 'chat', steps: ['tab:insights', 'insto:chips'] }], ['chips-open', { seed: 'chat', steps: ['tab:insights', 'insto:chips', 'chipopen:good'] }], ['chips-open-calm', { seed: 'chat', steps: ['tab:insights', 'insto:chips', 'chipopen:calm%20down'] }], ['chips-open-sub', { seed: 'chat', steps: ['tab:insights', 'insto:chips', 'chipopen:calm%20down', 'chipsub:calm%20down%7Cget%2520closure'] }], ['chips-open-options', { seed: 'chat', steps: ['tab:insights', 'insto:chips', 'chipopen:why%20not%20be%20cold'] }], ['therapist-list', { seed: 'chat', steps: ['tab:insights', 'go:inslist', 'therlist'] }], ['therapist-thread', { seed: 'chat', steps: ['tab:insights', 'go:inslist', 'therlist', 'therpen:th1'] }], ['chats-list', { seed: 'chat', steps: ['tab:insights', 'go:inslist'] }], ['auth', { seed: 'auth' }], ['setup', { seed: 'setup' }],
  ['home', []], ['todo', ['tab:todo']],
  ['todo-add-picker', ['tab:todo', 'addpick']], ['challenge-detail-goal', ['tab:progress', 'challenge:c-goal']], ['challenge-detail-new', ['tab:progress', 'challenge:c-new']],
  ['challenge-day-sheet', ['tab:progress', 'challenge:c-goal', 'chlogview:cd3']], ['challenge-day-comment-edit', ['tab:progress', 'challenge:c-goal', 'chlogview:cd3', 'rdcard:0-1', 'rdopen:0']],
  ['challenge-new', ['tab:progress', 'newch']],
  ['todo-new-task', ['tab:todo', 'addpick', 'newtodo:task']], ['todo-new-task-me', ['tab:todo', 'addpick', 'newtodo:task', 'nfor:me']],
  ['todo-new-task-points', ['tab:todo', 'addpick', 'newtodo:task', 'npts']],
  ['todo-new-habit', ['tab:todo', 'addpick', 'newtodo:task', 'nkind:habit']], ['todo-new-habit-month', ['tab:todo', 'addpick', 'newtodo:task', 'nkind:habit', 'nper:month']],
  ['todo-edit', ['tab:todo', 'etodo:t-mine']], ['todo-edit-habit', ['tab:todo', 'etodo:t-habit']],
  ['todo-note', ['tab:todo', 'done:t-note']], ['todo-still', ['tab:todo', 'still:i-held']],
  ['todo-detail-hers', ['tab:todo', 'tview:t-hers']], ['todo-detail-hers-habit', ['tab:todo', 'tview:t-hers-h']],
  ['todo-detail-from-her', ['tab:todo', 'tview:t-from-her']], ['todo-detail-habit', ['tab:todo', 'tview:t-habit']],
  ['todo-detail-edit', ['tab:todo', 'tview:t-hers', 'etodo:t-hers']], ['todo-detail-time-sheet', ['tab:todo', 'tview:t-hers', 'timeopen:t-hers']],
  ['todo-detail-long-title', ['tab:todo', 'tview:t-late-long']],
  ['fight', ['go:fight']], ['fight-custom', ['go:fight', 'chip:custom']], ['fight-detail', ['go:fight', 'openfight:fm1']], ['fight-detail-own-editable', ['go:fight', 'openfight:fm4']], ['fight-detail-own-hit', ['go:fight', 'openfight:fm4', 'fyn:yes']], ['fight-delete-ask', ['go:fight', 'openfight:fm4', 'fightdelq']], ['shop-cancel-ask', ['go:points', 'go:shop', 'reward:r2']],
  ['more', ['go:more']], ['settings', ['go:more', 'go:settings']], ['points', ['go:points']], ['shop', ['go:points', 'go:shop']],
  ['shop-redeem', ['go:points', 'go:shop', 'reward:r1']], ['shop-redeem-art', ['go:points', 'go:shop', 'reward:r3']], ['shop-redeem-null-art', ['go:points', 'go:shop', 'reward:r5']], ['shop-redeem-shopper', ['go:points', 'go:shop', 'reward:r6']], ['shop-add', ['go:points', 'go:shop', 'addreward']],
  ['week', ['go:week']], ['cycle', ['go:more', 'go:cycle']],
  ['nudges', ['tab:todo', 'todoseg:rem']], ['nudge', ['tab:todo', 'todoseg:rem', 'nudge:n1']], ['nudge-done', ['tab:todo', 'todoseg:rem', 'nudge:n1', 'nudgedone']],
  ['nudge-incoming', ['nudgein:s1']], ['nudge-new', ['tab:todo', 'todoseg:rem', 'nudgenew']], ['to-partner-do', ['toask']], ['to-partner-read', ['toask', 'tokind:read']],
  ['todo-new-later', ['tab:todo', 'addpick', 'newtodo:task', 'nwhen:later']], ['todo-new-later-me', ['tab:todo', 'addpick', 'newtodo:task', 'nfor:me', 'nwhen:later']],
  ['note-new', ['tab:todo', 'addpick', 'newtodo:task']], ['note-new-later', ['tab:todo', 'addpick', 'newtodo:task', 'nwhen:later']], ['note-edit', ['tab:todo', 'etodo:t-note-open']],
  ['note-note', ['tab:todo', 'done:t-note-open']], ['note-detail-hers', ['tview:t-note-done']],
  ['fights', ['tab:fights']], ['progress', ['tab:progress']], ['dropped', ['go:more', 'go:dropped']], ['updates', ['go:more', 'go:settings', 'go:updates']],
  ['todo-done-all', ['tab:todo', 'doneopen', 'doneall']], ['rem-sent', ['tab:todo', 'todoseg:rem', 'remview:sent']], ['rem-recv', ['tab:todo', 'todoseg:rem', 'remview:recv']],
  ['rem-arch', ['tab:todo', 'todoseg:rem', 'remview:arch']], ['shop-edit', ['go:points', 'go:shop', 'shopedit']], ['shop-edit-sheet', ['go:points', 'go:shop', 'shopedit', 'reward:r1']],
  ['issues', ['go:issues']], ['issue-still', ['go:issues', 'still:i-iss-held']], ['issue-still-ready', ['go:issues', 'still:i-iss-ready']],
  ['issue-new', ['go:issues', 'issuenew']], ['issue-new-long', ['go:issues', 'issuenew', 'fill:ibody=You said you would plan the weekend and then left it all to me again, and I would like that to change because it keeps happening', 'itype:change']],
  ['fight-detail-summary', { seed: 'fightsum', steps: ['go:fight', 'openfight:fm6'] }],
  ['home-partner-cards', { seed: 'partnercards', steps: [] }],
  ['upset', ['upset']], ['upset-rem', ['upset', 'fill:dump=x', 'upnext', 'wait']], ['upset-turn', ['upset', 'upnext', 'wait']], ['upset-where', ['upset', 'fill:need=Time together', 'upnext', 'wait']], // resumes the draft upset-turn left on the shared page (an upset reopens at its step)
  ['upset-past', ['upset', 'uppast']], ['upset-detail', ['upset', 'uppast', 'updetail:up1']], ['upset-detail-due', ['upset', 'uppast', 'updetail:up2']], ['upset-detail-delete', ['upset', 'uppast', 'updetail:up1', 'updel']],
  ['evals-write', { seed: 'evals', steps: ['evopen:' + EV, 'wait'] }], ['evals-pick', { seed: 'evals', steps: ['evopen:' + EV, 'evmode:' + EV + '|p', 'wait'] }],
  ['fight-detail-vent-revealed', { seed: 'fightsum', steps: ['go:fight', 'openfight:fm6', 'ventshow:fv3', 'vwho:me'] }]
];

// Runs in the page. Returns violation strings: "<selector> <what> <numbers>".
function sweepInPage({ bandGap, bandDiag, pillInset: PILL_INSET, minV: MIN_V, ctrlH: CTRL_H, probe }) {
  const vw = window.innerWidth, out = [];
  const TEXT = 'button, .seg span, .chip, .pick, .save, .ghost, .tdrop, .done, .go, .pillb, .usb, .bal, .fight, .txtbtn, .back, .cd, .p1b, .hv, ' +
    '.tab b, .tab i, .lab, .lab0, h1, h2, h3, .dl, .tag, .eb, .it .nm, .it .pr, .nc .s, .nc .x, .stp b, .stp span, .tg, .ln .am, .big, .cl .t, small, .frow > span';
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.opacity !== '0' && !e.closest('.band'); };
  const name = (e) => { let s = e.tagName.toLowerCase(); if (e.className && typeof e.className === 'string') s += '.' + e.className.trim().split(/\s+/).join('.'); const a = e.getAttribute('data-a'); if (a) s += `[data-a="${a}"]`;
    const t = (e.textContent || '').trim().slice(0, 18); return s + (t ? ` "${t}"` : ''); };
  const f = (n) => Math.round(n * 10) / 10;
  // A node inside an ellipsised ancestor (a truncated name) is deliberately cut, not overflowing.
  const clipped = (n) => { for (let p = n.parentElement; p && !p.classList.contains('phone'); p = p.parentElement) if (getComputedStyle(p).textOverflow === 'ellipsis') return true; return false; };
  const textRect = (e) => {
    const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT), rs = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) { if (!n.textContent.trim() || clipped(n)) continue; const r = document.createRange(); r.selectNodeContents(n); for (const q of r.getClientRects()) if (q.width > 0) rs.push(q); }
    return rs.length ? { left: Math.min(...rs.map((q) => q.left)), right: Math.max(...rs.map((q) => q.right)), top: Math.min(...rs.map((q) => q.top)), bottom: Math.max(...rs.map((q) => q.bottom)) } : null;
  };
  // 1. glyphs inside their own element and inside the nearest rounded, bordered or filled ancestor control.
  const box = (e) => e.getBoundingClientRect();
  const frame = (e) => { for (let p = e.parentElement; p && !p.classList.contains('phone'); p = p.parentElement) {
    const s = getComputedStyle(p), bordered = ['Top', 'Right', 'Bottom', 'Left'].some((d) => parseFloat(s['border' + d + 'Width']) > 0 && s['border' + d + 'Style'] !== 'none');
    if (parseFloat(s.borderTopLeftRadius) > 0 && (bordered || s.backgroundColor !== 'rgba(0, 0, 0, 0)') && !p.classList.contains('bs') && !p.classList.contains('scr')) return p; } return null; };
  for (const e of document.querySelectorAll(TEXT)) {
    if (!vis(e)) continue;
    const s = getComputedStyle(e);
    if (s.overflow !== 'visible' || s.textOverflow === 'ellipsis') continue; // deliberate clipping / ellipsis
    const t = textRect(e); if (!t) continue;
    const b = box(e), fr = frame(e);
    // A pill (rounded and filled/bordered) needs breathing room: glyphs touching its left/right edge read as clipped (MONTH in a 52px cell).
    const bordered = ['Top', 'Right', 'Bottom', 'Left'].some((d) => parseFloat(s['border' + d + 'Width']) > 0 && s['border' + d + 'Style'] !== 'none');
    if (parseFloat(s.borderTopLeftRadius) > 0 && (bordered || s.backgroundColor !== 'rgba(0, 0, 0, 0)') && s.display !== 'block') {
      const inL = t.left - b.left, inR = b.right - t.right;
      if (Math.min(inL, inR) < PILL_INSET) out.push(`glyphs of ${name(e)} sit ${f(Math.min(inL, inR))}px from the edge of their own pill (needs >= ${PILL_INSET}px; text ${f(t.left)}..${f(t.right)}, box ${f(b.left)}..${f(b.right)})`);
    }
    for (const [who, r] of [['own box', b], ['ancestor ' + (fr ? name(fr) : ''), fr && box(fr)]]) {
      if (!r) continue;
      const over = { left: r.left - t.left, right: t.right - r.right, top: r.top - t.top, bottom: t.bottom - r.bottom };
      const bad = Object.entries(over).filter(([, v]) => v > 1);
      if (bad.length) out.push(`glyphs of ${name(e)} extend outside ${who} by ${bad.map(([k, v]) => `${k} ${f(v)}px`).join(', ')} (text ${f(t.left)}..${f(t.right)}, box ${f(r.left)}..${f(r.right)})`);
    }
  }
  // 2. sibling controls in a row do not overlap.
  const CTRL = '.seg span, .chip, .pick, .save, .ghost, .tdrop, .done, .go, .pillb, .usb, .bal, .fight, .txtbtn, .p1b, .tab, .stp span, .tg, .it, .hact > *';
  for (const parent of new Set([...document.querySelectorAll(CTRL)].map((e) => e.parentElement))) {
    const kids = [...parent.children].filter((k) => k.matches(CTRL) && vis(k) && getComputedStyle(k).position !== 'absolute');
    for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
      const a = box(kids[i]), c = box(kids[j]), ox = Math.min(a.right, c.right) - Math.max(a.left, c.left), oy = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top);
      if (ox > 1 && oy > 1) out.push(`siblings ${name(kids[i])} and ${name(kids[j])} overlap by ${f(ox)}x${f(oy)}px`);
    }
  }
  // 3. no horizontal overflow (the page itself and every element, bar the rotated band, the sheet's dim layer and the Actions card row, which scrolls sideways on purpose; its bleed past the page is covered by the page scrollWidth check).
  const de = document.documentElement;
  if (de.scrollWidth > vw) out.push(`page scrollWidth ${de.scrollWidth} > viewport ${vw}`);
  for (const e of document.querySelectorAll('.phone *')) {
    if (!vis(e) || clipped(e) || e.closest('.dim, svg, .errbar, .deck, .techf') || e.tagName === 'INPUT' && e.type === 'date') continue;
    const r = box(e); if (r.right > vw + 1 || r.left < -1) out.push(`${name(e)} spans x ${f(r.left)}..${f(r.right)}, viewport 0..${vw}`);
  }
  // 4. the first content under the header clears the pink band.
  const band = document.querySelector('.band'), hd = document.querySelector('main > .hd');
  if (band && hd && !document.querySelector('.bs')) {
    const first = [...hd.parentElement.children].filter((k) => k !== hd && vis(k))[0];
    if (first) { const gap = box(first).top - box(hd).bottom; if (probe) out.push('PROBE-GAP ' + f(gap) + ' ' + name(first)); if (gap < bandGap) out.push(`first content ${name(first)} is ${f(gap)}px under the header (needs >= ${bandGap}px)`);
      // The band is the header's rotated ::before, whose lower edge runs diagonally (lowest on the left): the clearance is
      // measured from that line, at the content's left and right edge, not from the header box.
      const ps = getComputedStyle(hd, '::before'), h = box(hd), m = new DOMMatrix(ps.transform);
      if (ps.content !== 'none' && ps.transform !== 'none' && getComputedStyle(first).transform === 'none') { // a rotated first block (the Week card) has no meaningful box
        const w = parseFloat(ps.width), ph = parseFloat(ps.height), cx = h.left + parseFloat(ps.left) + w / 2, cy = h.top + parseFloat(ps.top) + ph / 2;
        const p0x = cx - (ph / 2) * m.b, p0y = cy + (ph / 2) * m.a, edge = (x) => p0y + (x - p0x) * (m.b / m.a);
        // The ink at the top of the first block: descend through children that start flush with their parent (the chat's wrapper to its first bubble).
        let top = first; for (let k; (k = [...top.children].filter(vis)[0]) && box(k).top <= box(top).top + 1; ) top = k;
        const fb = box(top);
        const diag = Math.min(fb.top - edge(fb.left), fb.top - edge(fb.right));
        if (probe) out.push('PROBE-DIAG ' + f(diag) + ' ' + name(top));
        if (diag < bandDiag) out.push(`first content ${name(top)} is ${f(diag)}px under the band's diagonal edge (needs >= ${bandDiag}px)`);
      } }
  }
  // 5. vertical gaps between stacked blocks, measured between what is actually drawn (ink): a framed or filled box's
  // border box, a one-sided rule's line, else the union of glyphs and drawn children.
  const sides = (s) => ['Top', 'Right', 'Bottom', 'Left'].filter((d) => parseFloat(s['border' + d + 'Width']) > 0 && s['border' + d + 'Style'] !== 'none');
  const framed = (e) => { const s = getComputedStyle(e), sd = sides(s); return sd.length > 1 || s.backgroundColor !== 'rgba(0, 0, 0, 0)'; };
  // Ink rects carry the kind of what forms their top edge (tk) and bottom edge (bk): a gap is judged by the two edges that face it.
  const U = (a, c) => !a ? c : !c ? a : { left: Math.min(a.left, c.left), right: Math.max(a.right, c.right), top: Math.min(a.top, c.top), bottom: Math.max(a.bottom, c.bottom),
    tk: a.top <= c.top ? a.tk : c.tk, bk: a.bottom >= c.bottom ? a.bk : c.bk };
  const K = (rect, k) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, tk: k, bk: k });
  const worst = (x, y) => [x, y].includes('frame') ? 'frame' : [x, y].includes('rule') ? 'rule' : 'text';
  const inkCache = new Map();
  function ink(e) {
    if (inkCache.has(e)) return inkCache.get(e);
    let r = null;
    if (vis(e) && getComputedStyle(e).position !== 'absolute' && getComputedStyle(e).position !== 'fixed') {
      if (e.tagName.toLowerCase() === 'svg') r = K(box(e), 'text');
      else if (framed(e)) r = K(box(e), box(e).height >= CTRL_H ? 'frame' : 'text');
      // A line-clamped block still reports rects for the lines it hides; only its own box is drawn.
      else if (getComputedStyle(e).webkitLineClamp !== 'none') r = K(box(e), 'text');
      else {
        for (const n of e.childNodes) if (n.nodeType === 3 && n.textContent.trim()) { const g = document.createRange(); g.selectNodeContents(n); for (const q of g.getClientRects()) if (q.width > 0) r = U(r, K(q, 'text')); }
        for (const k of e.children) r = U(r, ink(k));
        const sd = sides(getComputedStyle(e)), b = box(e);
        if (sd[0] === 'Bottom') { if (r) gaps.push([b.bottom - r.bottom, 'rule', name(e) + ' content -> its bottom rule']); r = U(r, K({ left: b.left, right: b.right, top: b.bottom - 2, bottom: b.bottom }, 'rule')); }
        if (sd[0] === 'Top') { if (r) gaps.push([r.top - b.top, 'rule', name(e) + ' top rule -> its content']); r = U(r, K({ left: b.left, right: b.right, top: b.top, bottom: b.top + 2 }, 'rule')); }
      }
    }
    inkCache.set(e, r); return r;
  }
  // 3. Dark header text (h2, .dl, back label, bare buttons) must lie wholly inside the pink band's rotated shape, else it reads dark on black.
  // The band is the fixed .band, or the header's ::before when the band grows with the header; text with its own filled background is skipped.
  {
    const hd = document.querySelector('.scr > main > .hd:first-child'), fixed = document.querySelector('.scr > .band');
    // Desktop (>= 760px) draws the band unrotated with clip-path, so the rotated-shape test below does not apply; check 6 covers it there.
    if (hd && fixed && vw < 760) {
      const hr = box(hd);
      let cx, cy, w, h;
      if (getComputedStyle(fixed).display !== 'none') { const r = box(fixed); cx = r.left + r.width / 2; cy = r.top + r.height / 2; w = fixed.offsetWidth; h = fixed.offsetHeight; }
      else { const c = getComputedStyle(hd, '::before'); w = parseFloat(c.width); h = parseFloat(c.height); cx = hr.left + parseFloat(c.left) + w / 2; cy = hr.top + parseFloat(c.top) + h / 2; }
      const th = -5 * Math.PI / 180, inBand = (x, y) => { const dx = x - cx, dy = y - cy; return Math.abs(dx * Math.cos(th) + dy * Math.sin(th)) <= w / 2 + 0.5 && Math.abs(-dx * Math.sin(th) + dy * Math.cos(th)) <= h / 2 + 0.5; };
      const dark = (c) => { const [r, g, b] = c.match(/[\d.]+/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.35; };
      const filled = (e) => { for (let p = e; p && p !== hd.parentElement; p = p.parentElement) if (getComputedStyle(p).backgroundColor !== 'rgba(0, 0, 0, 0)') return true; return false; };
      const tw = document.createTreeWalker(hd, NodeFilter.SHOW_TEXT);
      for (let n = tw.nextNode(); n; n = tw.nextNode()) {
        const el = n.parentElement;
        if (!n.textContent.trim() || !vis(el) || !dark(getComputedStyle(el).color) || filled(el)) continue;
        const rg = document.createRange(); rg.selectNodeContents(n);
        for (const q of rg.getClientRects()) {
          if (!q.width) continue;
          // The client rect is the line box; an uppercase line's ink sits well inside it, so test the middle 60% vertically (a wrapped second line is a whole line away, far outside).
          const iy = q.height * 0.2, out4 = [[q.left, q.top + iy], [q.right, q.top + iy], [q.left, q.bottom - iy], [q.right, q.bottom - iy]].filter(([x, y]) => !inBand(x, y));
          if (out4.length) { out.push(`header text ${name(el)} lies outside the pink band (${out4.length}/4 corners; text box ${f(q.left)},${f(q.top)}..${f(q.right)},${f(q.bottom)}) so it reads dark on black`); break; }
        }
      }
    }
  }
  // 6. Desktop: the header band's painted box must sit on the content column's edges. The column is the header's own box (it fills main's content
  // width); the band is the header's ::before (clip-path keeps the full width, a rotation widens it), so it may not be wider or narrower than the column.
  {
    const hd = document.querySelector('.scr > main > .hd:first-child');
    // A phone-width frame (#app 430px) keeps the phone look, the band running to the frame's edges; a wider frame (Evals 1100px, the 860px blocks) must match the column.
    if (vw >= 760 && hd && document.querySelector('#app').getBoundingClientRect().width > 440) {
      const c = getComputedStyle(hd, '::before'), hr = box(hd);
      if (c.content !== 'none') {
        const w = parseFloat(c.width), h = parseFloat(c.height), left = hr.left + parseFloat(c.left);
        const m = c.transform === 'none' ? [1, 0, 0, 1] : c.transform.match(/matrix\(([^)]+)\)/)[1].split(',').map(Number), hw = (Math.abs(m[0]) * w + Math.abs(m[2]) * h) / 2, cx = left + w / 2;
        const l = cx - hw, r = cx + hw;
        if (Math.abs(l - hr.left) > 2 || Math.abs(r - hr.right) > 2) out.push(`header band spans ${f(l)}..${f(r)} but the content column is ${f(hr.left)}..${f(hr.right)} (edges must match within 2px)`);
      }
    }
  }
  // 7. A text field or text box inside a framed (bordered/filled) box: it fills that box's inner width (a sibling to its right excepted), and its
  // glyphs sit at least 8px from its own left edge.
  {
    const FIELD_PAD = 8;
    for (const e of document.querySelectorAll('textarea, input:not([type=checkbox]):not([type=radio]):not([type=range]), .im')) {
      if (!vis(e) || e.closest('.tabbar, .bs') || !framed(e)) continue;
      const b = box(e); if (b.height < CTRL_H) continue;
      const cs = getComputedStyle(e);
      // Glyph inset: the left of the first text line vs the box's own left edge (inputs and textareas: padding + border; text boxes: first text rect).
      let gl = null;
      if (/^(textarea|input)$/i.test(e.tagName)) { gl = b.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft); }
      else { const t = textRect(e); if (t) gl = t.left; }
      if (gl !== null && gl - b.left < FIELD_PAD - 0.5 && (e.value || e.textContent || '').trim()) out.push(`${name(e)} glyphs sit ${f(gl - b.left)}px from the box's left edge (needs >= ${FIELD_PAD}px)`);
      for (let p = e.parentElement; p && !p.matches('main, .scr, .phone'); p = p.parentElement) {
        if (!framed(p)) continue;
        const pb = box(p), ps = getComputedStyle(p), innerR = pb.right - parseFloat(ps.borderRightWidth) - parseFloat(ps.paddingRight);
        const beside = [...p.querySelectorAll('*')].some((o) => o !== e && !e.contains(o) && !o.contains(e) && vis(o) && box(o).left >= b.right - 1 && box(o).top < b.bottom && box(o).bottom > b.top);
        if (!beside && innerR - b.right > 2) out.push(`${name(e)} ends ${f(innerR - b.right)}px short of the right inner edge of its frame ${name(p)}`);
        break;
      }
    }
  }
  const gaps = [];
  const root =document.querySelector('.bs') || document.querySelector('main');
  for (const p of [root, ...root.querySelectorAll('*')]) {
    if (p.closest('svg') || framed(p) && p !== root) continue;
    const kids = [...p.children].filter((k) => !k.matches('.grab') && ink(k));
    for (let i = 1; i < kids.length; i++) {
      const a = ink(kids[i - 1]), c = ink(kids[i]);
      if (c.top < a.bottom - 1 || Math.min(a.right, c.right) - Math.max(a.left, c.left) < -400) continue; // side by side, not stacked
      // Repeated rows of one kind (a list, wrapped chips) are spaced by their own rule; only unlike neighbours are checked.
      // A field label sits on the control it names at the shared .lab margin (8px), so label -> control is not checked.
      if (kids[i].className === kids[i - 1].className && kids[i].tagName === kids[i - 1].tagName || kids[i - 1].matches('.lab, .lab0, .hl0')) continue;
      gaps.push([c.top - a.bottom, worst(a.bk, c.tk), name(kids[i - 1]) + ' -> ' + name(kids[i])]);
    }
  }
  if (probe) for (const [g, k, w] of gaps) if (g < 20) out.push(`PROBE-V ${f(g)} ${k} ${w}`);
  for (const [g, k, w] of gaps) if (k !== 'text' && g < MIN_V[k]) out.push(`${w}: ${f(g)}px apart (a ${k} needs >= ${MIN_V[k]}px)`);
  return out;
}

describe('layout sweep (webkit)', { skip: !HAS_WK && 'needs GL_WEBKIT_PW and GL_WEBKIT_EXEC' }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
  after(async () => { await browser.close(); });

  async function open(w, kind) {
    const context = await browser.newContext({ viewport: { width: w, height: 844 }, hasTouch: w < 760 }); // 1440 is the desktop browser: no touch, hover and fine pointer, so the desktop layout rules apply
    await context.clock.setFixedTime(new Date(NOW));
    await context.addInitScript((s) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: '' };
      if (!localStorage.getItem('cycle:session')) for (const k in s) localStorage.setItem('cycle:' + k, JSON.stringify(s[k]));
    }, kind === 'auth' ? {} : kind === 'chat' ? chatSeed() : kind === 'evals' ? evalsSeed() : seed(kind !== 'setup', kind === 'fightsum' ? FIGHT_SUMMARY : kind === 'partnercards' ? PARTNER_CARDS : null));
    await context.route('**/cycle.css', (r) => r.fulfill({ contentType: 'text/css', body: CSS }));
    await context.route('https://x.test/**', (r) => r.abort()); // offline: everything comes from the seed
    const page = await context.newPage();
    const errors = []; // a thrown render leaves the previous screen up, which would be swept as if it were the target
    page.on('pageerror', (e) => !NO_SERVER.test(String(e)) && errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && !NO_SERVER.test(m.text()) && errors.push('console: ' + m.text()));
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(kind === 'auth' ? '[data-a="signin"], input[type="email"]' : kind === 'setup' ? 'input[data-d="name"]' : '[data-a="go:fight"]');
    return { context, page, errors };
  }
  // Fires the action through the app's own delegated click handler from an injected [data-a] element (no tab bar needed,
  // and a sheet covering the page cannot intercept it).
  async function act(page, a) {
    if (a === 'wait') return page.waitForTimeout(150); // an async action (guard) renders a tick after its click
    if (a.startsWith('fill:')) { const [k, v] = a.slice(5).split('='); return page.evaluate(([k, v]) => { const el = document.querySelector(`[data-d="${k}"]`); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, [k, v]); }
    await page.evaluate((a) => { const m = document.querySelector('main'); m.insertAdjacentHTML('beforeend', `<span id="sweep-nv" data-a="${a}">x</span>`); const el = document.getElementById('sweep-nv'); el.click(); el.remove(); }, a);
  }

  for (const w of [375, 430, 1440]) {
    describe(`${w}px`, () => {
      let main;
      before(async () => { main = await open(w, 'couple'); });
      after(async () => { await main.context.close(); });
      for (const [screen, spec] of SCENARIOS) test(`${screen} at ${w}px`, { timeout: 20000 }, async () => {
        const solo = !Array.isArray(spec);
        const { context, page, errors } = solo ? await open(w, spec.seed) : main;
        try {
          if (!solo) { await act(page, 'tab:home'); for (const a of spec) { await act(page, a); } } else for (const a of spec.steps || []) await act(page, a);
          await page.waitForTimeout(60);
          if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${screen}-${w}.png`) });
          assert.deepEqual(errors.splice(0), [], `${screen} @ ${w}px threw`);
          const v = await page.evaluate(sweepInPage, { bandGap: BAND_GAP, bandDiag: BAND_DIAG, pillInset: PILL_INSET, minV: MIN_V, ctrlH: CTRL_H, probe: !!process.env.PROBE });
          assert.deepEqual(v, [], `${screen} @ ${w}px:\n  ` + v.join('\n  '));
        } finally { if (solo) await context.close(); }
      });
    });
  }
  test('desktop #app width: Chat keeps the 430px column, only Evals goes wide', { timeout: 30000 }, async () => {
    const width = async (seed, steps) => {
      const { context, page, errors } = await open(1440, seed);
      try { for (const a of steps) await act(page, a); await page.waitForTimeout(100); assert.deepEqual(errors, []); return await page.$eval('#app', (e) => Math.round(e.getBoundingClientRect().width)); } finally { await context.close(); }
    };
    assert.deepEqual([await width('chat', ['tab:insights']), await width('chat', ['tab:insights', 'insopen:c1']), await width('evals', ['evopen:' + EV, 'wait'])], [430, 430, 1100]);
  });
  test('shop-redeem-art: 112px art tile on every row, no overflow at 375px, sheet and its buttons fit 375x667', { timeout: 20000 }, async () => {
    const { context, page, errors } = await open(375, 'couple');
    try {
      await page.setViewportSize({ width: 375, height: 667 });
      await act(page, 'tab:home'); await act(page, 'go:points'); await act(page, 'go:shop');
      await page.waitForFunction(() => document.styleSheets.length > 1 && document.querySelector('.shop .rthumb').offsetWidth > 0); // stylesheet arrives async
      assert.deepEqual(await page.$$eval('.shop .it:not(.add) .rthumb', (e) => e.map((x) => { const r = x.getBoundingClientRect(); return [r.width, r.height]; })), Array(6).fill([112, 112]));
      assert.deepEqual(await page.evaluate(() => [document.documentElement.scrollWidth <= innerWidth, [...document.querySelectorAll('.shop .it')].every((e) => e.getBoundingClientRect().right <= innerWidth && e.scrollWidth <= e.clientWidth)]), [true, true]);
      assert.equal(await page.$eval('[data-a="reward:r5"] .rthumb', (e) => e.innerHTML), await page.evaluate(() => { const d = document.createElement('div'); d.innerHTML = artSvg(null, 'row'); return d.innerHTML; }));
      for (const id of ['r3', 'r5', 'r6']) {
        await act(page, 'reward:' + id);
        const fit = await page.evaluate(() => [document.querySelectorAll('.rart svg').length, ...[...document.querySelectorAll('.bs [data-a^="redeem:"], .bs [data-a="sheet:close"]')].map((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; })]);
        assert.deepEqual(fit, [1, true, true, true], 'sheet ' + id);
        await act(page, 'sheet:close');
      }
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
});
