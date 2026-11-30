/* Checks the all-or-nothing restore in shared/storage-core.js (writeAll)
   without a browser. A fake localStorage lets each test decide exactly which
   write fails, so the case that loses progress can be tested directly: some
   values are already written when a LATER one fails, and the earlier ones
   must be put back.

   The browser tests (storage.spec.js) cover a failure on the very first
   write; these cover what happens after that.

   Run with:  npm run test:unit   (from browser-tests/) */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SOURCE = fs.readFileSync(path.resolve(__dirname, '..', '..', 'shared', 'storage-core.js'), 'utf8');

/* A stand-in for the browser's localStorage. `failWhen(key, n)` decides
   whether write number n (counting from 1, ignoring the start-up check)
   throws the error a full browser storage throws. */
function fakeStorage(initial, failWhen) {
  const data = new Map(Object.entries(initial || {}));
  let writes = 0;
  const quota = () => Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
  return {
    data,
    writes: () => writes,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem(k, v) {
      if (k !== '__t') { writes++; if (failWhen && failWhen(k, writes)) throw quota(); }
      data.set(k, String(v));
    },
    removeItem: (k) => { data.delete(k); }
  };
}

/* Loads storage-core.js the way a page does, with the fake storage in
   place of the browser's. Returns its MCStore. */
function load(storage) {
  const ctx = { localStorage: storage, document: {}, setTimeout, console };
  vm.createContext(ctx);
  vm.runInContext(SOURCE, ctx, { filename: 'storage-core.js' });
  return ctx.MCStore;
}

const before = {
  'companion.bacteria1.v1': '{"checks":{"old1":1}}',
  'companion.bacteria2.v1': '{"checks":{"old2":1}}',
  'hub.v1': '{"history":[{"score":80}]}'
};
const entries = [
  { key: 'companion.bacteria1.v1', value: '{"checks":{"new1":1}}' },
  { key: 'companion.bacteria2.v1', value: '{"checks":{"new2":1}}' },
  { key: 'companion.viruses1.v1', value: '{"checks":{"new3":1}}' }, // not on this device yet
  { key: 'hub.v1', value: '{"history":[]}' }
];

test('everything is written when no write fails', () => {
  const s = fakeStorage(before);
  const out = load(s).writeAll(entries);
  assert.deepStrictEqual({ ...out }, { ok: true });
  entries.forEach((e) => assert.strictEqual(s.data.get(e.key), e.value));
});

test('when a later write fails, the earlier writes are undone', () => {
  // Writes 1-3 succeed (two replace saved progress, one adds a new key);
  // write 4, the hub record, fails.
  const s = fakeStorage(before, (k, n) => n === 4);
  const store = load(s);
  const out = store.writeAll(entries);

  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.failed, 'hub.v1');
  assert.deepStrictEqual([...out.rollbackFailed], []);
  // The device is exactly as it was before the restore started.
  assert.deepStrictEqual(Object.fromEntries(s.data), before);
  assert.strictEqual(s.data.has('companion.viruses1.v1'), false, 'a key the restore added is removed again');
  // What the page reads back is the old progress too, not the half-restored copy.
  Object.entries(before).forEach(([k, v]) => assert.strictEqual(store.get(k), v));
  assert.strictEqual(store.get('companion.viruses1.v1'), null);
});

test('a failure in the middle undoes only what was written before it', () => {
  const s = fakeStorage(before, (k) => k === 'companion.bacteria2.v1' && s.writes() === 2);
  const out = load(s).writeAll(entries);
  assert.strictEqual(out.failed, 'companion.bacteria2.v1');
  assert.deepStrictEqual(Object.fromEntries(s.data), before);
  // Nothing after the failure was attempted: 2 restore writes, then 1 put-back
  // (bacteria1) and 1 for the failed key itself.
  assert.strictEqual(s.writes(), 4);
});

test('if putting an old value back also fails, the restore says which key', () => {
  // The hub write fails, and so does every later attempt to write bacteria1.
  let failedOnce = false;
  const s = fakeStorage(before, (k) => {
    if (k === 'hub.v1' && !failedOnce) { failedOnce = true; return true; }
    return failedOnce && k === 'companion.bacteria1.v1';
  });
  const store = load(s);
  const out = store.writeAll(entries);
  assert.strictEqual(out.ok, false);
  assert.deepStrictEqual([...out.rollbackFailed], ['companion.bacteria1.v1']);
  // The others were still put back.
  assert.strictEqual(s.data.get('companion.bacteria2.v1'), before['companion.bacteria2.v1']);
  assert.strictEqual(s.data.has('companion.viruses1.v1'), false);
  // The page keeps the old value in memory, so the student can still
  // download it from the warning bar.
  assert.strictEqual(store.get('companion.bacteria1.v1'), before['companion.bacteria1.v1']);
});

test('a failure on the very first write leaves storage untouched', () => {
  const s = fakeStorage(before, (k, n) => n === 1);
  const out = load(s).writeAll(entries);
  assert.strictEqual(out.failed, 'companion.bacteria1.v1');
  assert.deepStrictEqual(Object.fromEntries(s.data), before);
});
