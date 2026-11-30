/* Proves the question-bank checker really fails on the mistakes it is meant
   to catch. Each test copies the site into a temporary folder, breaks ONE
   thing in the copy, runs the checker there, and expects a red result with
   a message that names the problem. The real files are never touched.

   Run with:  npm run test:unit   (from browser-tests/, takes a few seconds) */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const siteRoot = path.resolve(__dirname, '..', '..');
const SCRIPT = '.claude/skills/new-companion/scripts/check-companion.js';

/* Copies only what the checker reads: the script, the banks, the hub and
   the companion pages. */
const made = [];
function copySite() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bankcheck-'));
  made.push(dir);
  fs.mkdirSync(path.join(dir, path.dirname(SCRIPT)), { recursive: true });
  fs.copyFileSync(path.join(siteRoot, SCRIPT), path.join(dir, SCRIPT));
  fs.cpSync(path.join(siteRoot, 'banks'), path.join(dir, 'banks'), { recursive: true });
  fs.readdirSync(siteRoot).filter((f) => f.endsWith('.html'))
    .forEach((f) => fs.copyFileSync(path.join(siteRoot, f), path.join(dir, f)));
  return dir;
}

function run(dir, arg) {
  const r = spawnSync(process.execPath, [path.join(dir, SCRIPT), arg], {
    encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' }
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

/* Replaces exactly one occurrence of `from` in a copied file, and fails the
   test if it is not there (so a test cannot silently stop breaking anything). */
function edit(dir, file, from, to) {
  const f = path.join(dir, file);
  const text = fs.readFileSync(f, 'utf8');
  assert.ok(text.includes(from), `${file} should contain ${JSON.stringify(from)}`);
  fs.writeFileSync(f, text.replace(from, to));
}

let dir;
before(() => { dir = copySite(); });
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const fresh = () => copySite();

test('the real site passes --all, and the hub bank is included', () => {
  const r = run(dir, '--all');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /Companion check: hub/);
  assert.match(r.out, /0 errors/);
});

test('companions are discovered from their manifests', () => {
  const d = fresh();
  const n = fs.readdirSync(path.join(siteRoot, 'banks')).filter((f) => f.endsWith('.manifest.js')).length;
  assert.match(run(d, '--all').out, new RegExp(`\\(${n} companions \\+ the hub\\)`));
});

test('a manifest without its page is an error', () => {
  const d = fresh();
  fs.unlinkSync(path.join(d, 'mycoses.html'));
  const r = run(d, '--all');
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /mycoses\.html does not exist/);
});

test('a manifest pointing at a checkpoint that does not exist is an error', () => {
  const d = fresh();
  edit(d, 'banks/bacteria1.manifest.js', "checks:['c1a','c1b','c1c'], activity:'microbeMatch' },\n", "checks:['c1a','c1b','c1zz'], activity:'microbeMatch' },\n");
  const r = run(d, 'bacteria1');
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /checkpoint "c1zz", which is not in CHECKPOINTS/);
});

test('a checkpoint written twice is an error, with the line of the repeat', () => {
  const d = fresh();
  edit(d, 'banks/bacteria1.js', '  c8a: {', '  c7b: {options:["A","B","C"], answer:0, why:"x"},\n  c8a: {');
  const r = run(d, 'bacteria1');
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /Checkpoint id "c7b" is written more than once .*\[banks\/bacteria1\.js:\d+\]/);
});

test('a repeated question id is an error', () => {
  const d = fresh();
  edit(d, 'banks/bacteria1.js', '"id":"BAC1-CARD-02"', '"id":"BAC1-CARD-01"');
  const r = run(d, 'bacteria1');
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /Id "BAC1-CARD-01" is used more than once/);
});

test('an answer index that points past the choices is an error', () => {
  const d = fresh();
  edit(d, 'banks/bacteria1.js', 'Brown, from the iodine"], answer:2', 'Brown, from the iodine"], answer:4');
  const r = run(d, 'bacteria1');
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /Checkpoint c7b: answer number 4 does not point at a choice/);
});

test('an answer that is not a whole number is an error', () => {
  const d = fresh();
  edit(d, 'banks/bacteria1.js', 'Brown, from the iodine"], answer:2', 'Brown, from the iodine"], answer:"2"');
  assert.match(run(d, 'bacteria1').out, /Checkpoint c7b: answer number "2" does not point at a choice/);
});

test('wording problems are warnings only and do not fail the check', () => {
  const d = fresh();
  edit(d, 'banks/bacteria1.js', '"Pink, because of an outer membrane"', '"Pink, because it is always Gram-negative"');
  const r = run(d, 'bacteria1');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /WARNINGS[\s\S]*Checkpoint c8a: a choice uses an absolute word/);
});

test('hub: a companion tag that names no companion is an error', () => {
  const d = fresh();
  edit(d, 'banks/hub.js', '"m": "bacteria1+bacteria2"', '"m": "bacteria1+bacterial2"');
  const r = run(d, 'hub');
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /companion tag names "bacterial2", which is not a companion/);
});

test('hub: a tag with a space or a doubled "+" is an error', () => {
  const d = fresh();
  edit(d, 'banks/hub.js', '"m": "bacteria1+bacteria2"', '"m": "bacteria1 + bacteria2"');
  assert.match(run(d, 'hub').out, /contains a space/);
  const d2 = fresh();
  edit(d2, 'banks/hub.js', '"m": "bacteria1+bacteria2"', '"m": "bacteria1++bacteria2"');
  assert.match(run(d2, 'hub').out, /has an empty part/);
});

test('hub: a repeated id and a bad answer index are errors; --all fails too', () => {
  const d = fresh();
  edit(d, 'banks/hub.js', '"id": "HUB-002"', '"id": "HUB-001"');
  edit(d, 'banks/hub.js', '"answer": 1,', '"answer": 9,');
  const r = run(d, '--all');
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /Question id "HUB-001" is used more than once/);
  assert.match(r.out, /HUB-001: answer number 9 does not point at a choice/);
  assert.match(r.out, /Fix the errors in: hub/);
});

test('on GitHub, problems are printed as file/line notes', () => {
  const d = fresh();
  edit(d, 'banks/hub.js', '"m": "bacteria1+bacteria2"', '"m": "bacteria1+bacterial2"');
  const r = spawnSync(process.execPath, [path.join(d, SCRIPT), 'hub'], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true' } });
  assert.match(r.stdout, /^::error file=banks\/hub\.js,line=\d+::HUB-001: companion tag names "bacterial2"/m);
});
