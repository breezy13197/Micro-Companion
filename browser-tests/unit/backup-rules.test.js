/* Checks the backup rules in shared/storage-core.js without a browser:
   which backup files are refused before they can overwrite anything, and
   how the hub repairs a damaged record when it starts.

   The browser tests (backup-restore.spec.js) run the same cases through the
   real hub page; these pin down each rule on its own.

   Run with:  npm run test:unit   (from browser-tests/) */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SOURCE = fs.readFileSync(path.resolve(__dirname, '..', '..', 'shared', 'storage-core.js'), 'utf8');
function load() {
  const store = new Map();
  const ctx = {
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: {}, setTimeout, console
  };
  vm.createContext(ctx);
  vm.runInContext(SOURCE, ctx, { filename: 'storage-core.js' });
  return ctx.MCStore;
}
const S = load();
/* Objects made inside the vm come from a different realm, so compare them
   as plain JSON. */
const plain = v => JSON.parse(JSON.stringify(v));

const blankHub = () => ({ history: [], seen: {}, cards: { known: {}, again: {} }, flags: {}, lastExam: null, attempt: null });
const goodExam = { ts: 1, mode: 'normal', pct: 80, correct: 4, total: 5, topics: ['hub'],
  byArea: { 'hub::Shock': { got: 1, total: 1 } }, items: [{ id: 'HUB-001', topic: 'hub', pick: 2, flag: 0 }, { id: 'HUB-002', topic: 'hub', pick: null, flag: 1 }] };
const goodHub = { history: [goodExam], seen: { 'HUB-001': { n: 2, ok: 1 } }, cards: { known: { c1: 1 }, again: {} },
  flags: { 'HUB-002': { topic: 'hub', ts: 5 } }, attempt: null };
const file = (over) => JSON.stringify(Object.assign({ kind: 'micro-hub-backup', version: 1, label: '', hub: goodHub,
  companions: { bacteria1: '{"checks":{"c1":2},"myCards":[{"id":"a","t":"x","d":"y"}]}' } }, over));

/* ---------------- the hub record ---------------- */

test('a sound hub record passes, including an older one missing newer fields', () => {
  assert.strictEqual(S.validateHubRecord(goodHub).ok, true);
  assert.strictEqual(S.validateHubRecord({ history: [{ ts: 1, pct: 50 }] }).ok, true);
  assert.strictEqual(S.validateHubRecord({}).ok, true);
});

test('a hub record with damaged history, marks, flags or seen counts is refused', () => {
  const bad = [
    { history: { not: 'a list' } },                       // the review's crash: history.slice is not a function
    { history: [{ ts: 1 }] },                             // no score
    { history: [Object.assign({}, goodExam, { items: 'x' })] },
    { history: [Object.assign({}, goodExam, { items: [{ id: 'A', topic: 'hub', pick: 'b' }] })] },
    { history: [Object.assign({}, goodExam, { byArea: { k: 3 } })] },
    { history: [Object.assign({}, goodExam, { topics: 'hub' })] },
    { seen: { q: 3 } },
    { cards: [] },
    { cards: { known: 'all' } },
    { flags: { q: true } },
    { attempt: 'yes' }
  ];
  bad.forEach(h => {
    const r = S.validateHubRecord(Object.assign({}, goodHub, h));
    assert.strictEqual(r.ok, false, JSON.stringify(h));
    assert.match(r.problem, /damaged/);
  });
});

test('start-up repair keeps good entries and sets aside only damaged ones', () => {
  const r = S.repairHubRecord({
    history: [goodExam, { ts: 'x' }],
    seen: { a: { n: 1, ok: 1 }, b: 7 },
    cards: { known: { c1: 1 }, again: 'x' },
    flags: 'oops',
    lastExam: { anything: true }
  }, blankHub());
  const rec = plain(r.record);
  assert.strictEqual(rec.history.length, 1);
  assert.deepStrictEqual(rec.seen, { a: { n: 1, ok: 1 } });
  assert.deepStrictEqual(rec.cards, { known: { c1: 1 }, again: {} });
  assert.deepStrictEqual(rec.flags, {});
  assert.deepStrictEqual(rec.lastExam, { anything: true }, 'fields the rules do not know about are kept');
  assert.strictEqual(r.dropped.length, 4);
});

test('start-up repair changes nothing in a sound record', () => {
  const r = S.repairHubRecord(JSON.parse(JSON.stringify(goodHub)), blankHub());
  assert.deepStrictEqual(plain(r.dropped), []);
  assert.deepStrictEqual(plain(r.record), Object.assign(blankHub(), goodHub));
});

test('start-up repair of a record that is not an object gives a blank one', () => {
  for (const v of ['unreadable', [1, 2], 5]) {
    const r = S.repairHubRecord(v, blankHub());
    assert.deepStrictEqual(plain(r.record), blankHub());
    assert.strictEqual(r.dropped.length, 1);
  }
  assert.deepStrictEqual(plain(S.repairHubRecord(null, blankHub()).dropped), []);
});

/* ---------------- companion progress ---------------- */

test('companion progress with personal cards that are not a list is refused', () => {
  // The review's case: a numeric myCards passed, and loading the companion
  // then replaced the student's cards with none.
  const r = S.validateCompanionRaw('{"checks":{},"myCards":3}');
  assert.strictEqual(r.ok, false);
  assert.match(r.problem, /personal flashcards/);
  assert.strictEqual(S.validateCompanionRaw('{"myCards":[]}').ok, true);
  assert.strictEqual(S.validateCompanionRaw('{}').ok, true, 'an older save with no myCards is fine');
});

test('companion progress with damaged answers, scores or stats is refused', () => {
  for (const raw of ['{"checks":{"c1":"b"}}', '{"best":{"m1":"high"}}', '{"areaStats":[]}', '{"pending":5}', 'not json', '[1]']) {
    assert.strictEqual(S.validateCompanionRaw(raw).ok, false, raw);
  }
  assert.strictEqual(S.validateCompanionRaw('{"checks":{"c1":2},"best":{"m1":87.5}}').ok, true);
});

/* ---------------- the backup file ---------------- */

test('a sound backup is accepted', () => {
  const r = S.parseBackup(file({}));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.hasHub, true);
});

test('a backup with no version is read as version 1', () => {
  const f = JSON.parse(file({})); delete f.version;
  assert.strictEqual(S.parseBackup(JSON.stringify(f)).ok, true);
});

test('a backup from a newer hub is refused with an explanation', () => {
  const r = S.parseBackup(file({ version: 2 }));
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /newer version/);
  assert.match(r.error, /Nothing was changed/);
});

test('a backup whose hub record is damaged is refused before anything is shown or written', () => {
  const r = S.parseBackup(file({ hub: { history: { 0: goodExam } } }));
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /exam history is damaged/);
  assert.strictEqual(S.parseBackup(file({ hub: [1] })).ok, false);
});

test('a companion emergency backup (no hub record) is accepted and leaves the hub alone', () => {
  for (const hub of [null, {}]) {
    const r = S.parseBackup(file({ hub }));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.hasHub, false);
  }
  const f = JSON.parse(file({})); delete f.hub;
  assert.strictEqual(S.parseBackup(JSON.stringify(f)).hasHub, false);
});

test('a damaged companion does not fail the file: it is skipped and reported', () => {
  const r = S.parseBackup(file({ companions: { bacteria1: '{"myCards":3}', bacteria2: '{}' } }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(S.validateCompanionRaw(r.payload.companions.bacteria1).ok, false);
});

test('files that are not backups are refused', () => {
  for (const t of ['nope', '[]', '{"kind":"other","companions":{}}', '{"kind":"micro-hub-backup","companions":null}', file({ version: 'one' })]) {
    assert.strictEqual(S.parseBackup(t).ok, false, t);
  }
});
