#!/usr/bin/env node
// Checks question banks, manifests and pages against each other.
//
// Usage (from the project folder):
//   node .claude/skills/new-companion/scripts/check-companion.js mycoses   one companion
//   node .claude/skills/new-companion/scripts/check-companion.js hub       the hub's own bank
//   node .claude/skills/new-companion/scripts/check-companion.js --all     every companion + the hub
//
// `--all` is what GitHub runs on every pull request (.github/workflows/
// browser-tests.yml, the "Question banks" check). It finds the companions by
// looking for banks/<id>.manifest.js files, so a new companion is checked as
// soon as its manifest exists. Nothing has to be added to a list.
//
// Why this exists: a manifest that points at a checkpoint or concept that
// does not exist still loads without any error, but students can then never
// reach 100% (architecture doc, section 14.4). Those mismatches are easy to
// make and hard to see by eye, so this finds them in about a second.
//
// ERRORS   mean something is broken and must be fixed. Any error makes the
//          check fail (exit code 1), which turns the GitHub check red.
// WARNINGS are things a person should look at (for example a stem that uses
//          "NOT"), but may be fine. They never fail the check. On GitHub they
//          appear as yellow notes on the changed lines of the pull request.
//
// It only reads files. It never changes anything.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..', '..', '..', '..');
const rel = (f) => path.relative(root, f).split(path.sep).join('/');
const ON_GITHUB = process.env.GITHUB_ACTIONS === 'true';

/* Every companion is a banks/<id>.manifest.js file. The hub's own bank has
   no manifest (doc section 14.5), so it is not in this list. */
function discoverCompanions() {
  return fs.readdirSync(path.join(root, 'banks'))
    .filter((f) => f.endsWith('.manifest.js'))
    .map((f) => f.replace(/\.manifest\.js$/, ''))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/* ---------------------------------------------------------------- helpers */

/* Collects problems for one bank. Each problem can point at a file and,
   where it can be found, the line that holds the question or checkpoint, so
   GitHub can show it next to that line. */
function makeReport(name) {
  const r = { name, errors: [], warnings: [], stats: '' };
  r.err = (msg, where) => r.errors.push({ msg, ...(where || {}) });
  r.warn = (msg, where) => r.warnings.push({ msg, ...(where || {}) });
  return r;
}

/* Loads bank/manifest files the way a browser would, without a browser.
   Returns the shared context, or null after recording why it failed. */
function loadFiles(files, report) {
  const ctx = { window: {}, console: { log() {}, warn() {}, error() {} } };
  vm.createContext(ctx);
  for (const f of files) {
    if (!fs.existsSync(f)) { report.err('Missing file: ' + rel(f) + '.', { file: rel(f) }); return null; }
    try {
      vm.runInContext(fs.readFileSync(f, 'utf8'), ctx, { filename: path.basename(f) });
    } catch (e) {
      report.err('Could not read ' + rel(f) + ': ' + e.message, { file: rel(f) });
      return null;
    }
  }
  return ctx;
}

/* Finds the line where an id (a question id or checkpoint key) is written,
   so a problem can be shown on that line. Returns undefined if not found. */
function lineFinder(file) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
  return (id) => {
    const esc = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const asValue = new RegExp(`["']?id["']?\\s*:\\s*["']${esc}["']`);
    const asKey = new RegExp(`(^|[\\s{,])["']?${esc}["']?\\s*:\\s*\\{`);
    for (let i = 0; i < lines.length; i++) if (asValue.test(lines[i])) return i + 1;
    for (let i = 0; i < lines.length; i++) if (asKey.test(lines[i])) return i + 1;
    return undefined;
  };
}

/* Lists the top-level keys of an object literal written in `source` after
   `var NAME =`, in the order written, INCLUDING repeats. A repeated key is
   legal JavaScript, but the later one silently replaces the earlier one, so
   a checkpoint can vanish without any error. That is why this reads the
   text instead of the loaded object. Understands quotes and comments. */
function literalKeys(source, name) {
  const m = new RegExp(`\\bvar\\s+${name}\\s*=\\s*\\{`).exec(source);
  if (!m) return [];
  const keys = [];
  let i = m.index + m[0].length, depth = 1, expectKey = true;
  const line = (at) => source.slice(0, at).split('\n').length;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') { i = source.indexOf('\n', i); if (i < 0) break; continue; }
    if (ch === '/' && source[i + 1] === '*') { i = source.indexOf('*/', i) + 2; if (i < 2) break; continue; }
    if (ch === '"' || ch === "'" || ch === '`') {
      const start = i;
      i++;
      while (i < source.length && source[i] !== ch) i += source[i] === '\\' ? 2 : 1;
      if (depth === 1 && expectKey) { keys.push({ key: source.slice(start + 1, i), line: line(start) }); expectKey = false; }
      i++;
      continue;
    }
    if (ch === '{' || ch === '[' || ch === '(') { depth++; i++; continue; }
    if (ch === '}' || ch === ']' || ch === ')') { depth--; i++; continue; }
    if (depth === 1 && ch === ',') { expectKey = true; i++; continue; }
    if (depth === 1 && expectKey && /[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < source.length && /[\w$]/.test(source[i])) i++;
      keys.push({ key: source.slice(start, i), line: line(start) });
      expectKey = false;
      continue;
    }
    i++;
  }
  return keys;
}

/* ------------------------------------------------ question-writing rules */
// Doc section 10 and docs/Question Writing Guidelines.docx. Broken structure
// (a missing choice, an answer that points nowhere) is an error. Wording
// habits are warnings: a person decides.
const ABSOLUTE = /\b(always|never)\b/i;
const VAGUE = /\b(frequently|occasionally|usually|commonly)\b/i;
const NEGATIVE = /\b(NOT|EXCEPT|INCORRECT)\b/; // capitals only, as written in stems
const AOTA = /\b(all|none) of the above\b/i;

function checkItem(r, label, stem, options, answer, why, where, answerSpots) {
  if (!Array.isArray(options)) { r.err(`${label}: no options list.`, where); return; }
  if (options.length < 3 || options.length > 5) r.err(`${label}: has ${options.length} choices; the guidelines allow 3 to 5.`, where);
  if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) {
    r.err(`${label}: answer number ${JSON.stringify(answer)} does not point at a choice (it must be a whole number from 0 to ${options.length - 1}).`, where);
  } else if (answerSpots && answer < answerSpots.length) answerSpots[answer]++;
  if (!why || !String(why).trim()) r.err(`${label}: no "why" explanation.`, where);
  if (options.some((o) => !String(o == null ? '' : o).trim())) r.err(`${label}: a choice is blank.`, where);
  if (new Set(options.map((o) => String(o).trim().toLowerCase())).size !== options.length) r.err(`${label}: two choices are identical.`, where);
  const text = [stem || ''].concat(options).join(' ');
  if (AOTA.test(text)) r.err(`${label}: uses "All/None of the above".`, where);
  if (stem && NEGATIVE.test(stem)) r.warn(`${label}: stem uses negative wording (NOT/EXCEPT/INCORRECT).`, where);
  if (ABSOLUTE.test(options.join(' '))) r.warn(`${label}: a choice uses an absolute word (always/never).`, where);
  if (VAGUE.test(text)) r.warn(`${label}: uses a vague word (frequently/usually/commonly/occasionally).`, where);
  const lens = options.map((o) => String(o).length);
  if (Math.max(...lens) > 3 * Math.min(...lens) && Math.max(...lens) - Math.min(...lens) > 60) {
    r.warn(`${label}: choices differ a lot in length, which can give away the answer.`, where);
  }
}

/* Checks the POOL and CARDS ids (doc section 4). Ids must be unique within
   the bank; the pattern is only a warning because existing ids are never
   renamed. */
function checkIds(r, POOL, CARDS, bankRel, at) {
  const prefixes = new Set();
  const seen = new Set();
  POOL.forEach((q) => {
    if (!q.id) { r.err('A POOL question has no id.', { file: bankRel }); return; }
    const where = { file: bankRel, line: at(q.id) };
    if (seen.has(q.id)) r.err(`Question id "${q.id}" is used more than once.`, where);
    seen.add(q.id);
    const m = /^([A-Z0-9]+)-(\d{3,})$/.exec(q.id);
    if (!m) r.warn(`Question id "${q.id}" does not follow the <TOPIC>-### pattern. Never rename an existing id; use the pattern for new companions.`, where);
    else prefixes.add(m[1]);
  });
  if (prefixes.size > 1) r.warn(`Question ids use more than one prefix: ${[...prefixes].join(', ')}.`, { file: bankRel });
  CARDS.forEach((c) => {
    const where = { file: bankRel, line: c.id ? at(c.id) : undefined };
    if (!c.id) r.err('A flashcard has no id.', where);
    else if (seen.has(c.id)) r.err(`Id "${c.id}" is used more than once.`, where);
    else if (!/^[A-Z0-9]+-CARD-\d{2,}$/.test(c.id)) r.warn(`Flashcard id "${c.id}" does not follow the <TOPIC>-CARD-## pattern. Never rename an existing id; use the pattern for new companions.`, where);
    if (c.id) seen.add(c.id);
    if (!c.t || !c.d) r.err(`Flashcard "${c.id}" is missing its front (t) or back (d).`, where);
  });
}

function checkPoolItems(r, POOL, bankRel, at, answerSpots) {
  POOL.forEach((q) => {
    const where = { file: bankRel, line: at(q.id) };
    checkItem(r, q.id, q.stem, q.options, q.answer, q.why, where, answerSpots);
    if (!['concept', 'application', 'integration'].includes(q.level)) r.err(`${q.id}: level is "${q.level}"; use concept, application or integration.`, where);
    if (!q.area) r.err(`${q.id}: no area.`, where);
    if (!q.m) r.err(`${q.id}: no module (m).`, where);
  });
  // Each concept area needs at least 2 questions so the targeted (adaptive)
  // review round can offer a second attempt (doc section 8, "The targeted round").
  const perArea = {};
  POOL.forEach((q) => { perArea[q.area] = (perArea[q.area] || 0) + 1; });
  Object.entries(perArea).forEach(([a, n]) => {
    if (n < 2) r.warn(`Area "${a}" has only ${n} question; the adaptive review needs at least 2 to re-test it.`, { file: bankRel });
  });
}

// American spelling (AGENTS.md)
const BRITISH = /\b(colou?rs?\b(?<=colours?)|behaviour|favour|centre|haem\w*|anaem\w*|oesophag\w*|foet\w*|faec\w*|leukaem\w*|paediatric\w*|oedema|organis(e|ed|es|ing|ation)|recognis\w*|analys(e|ed|es|ing)|labelled|modelled|travelled|programme|grey|tumour|fibre|litre|metre|defence|licence)\b/gi;
// Organism names keep their Latin spelling (Haemophilus, Enterococcus faecalis).
const LATIN = /^(haemophil|haemagog|haemonch|haemaphysal|faecal|faecium|faecis)/;
function checkSpelling(r, files) {
  const allText = files.filter(fs.existsSync).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const brits = new Set((allText.match(BRITISH) || []).map((w) => w.toLowerCase()).filter((w) => !LATIN.test(w)));
  if (brits.size) r.warn(`British spellings found (use American English): ${[...brits].join(', ')}.`);
}

function positionsLine(answerSpots) {
  const total = answerSpots.reduce((a, b) => a + b, 0);
  if (!total) return '';
  return '\n  Correct-answer position in the bank: ' + ['A', 'B', 'C', 'D'].map((L, i) => `${L} ${answerSpots[i]}`).join(', ') +
    ' (the page shuffles choices for students, so this only matters for exports)';
}

/* -------------------------------------------------------- one companion */
function checkCompanion(topic, hubHtml) {
  const r = makeReport(topic);
  const bankFile = path.join(root, 'banks', topic + '.js');
  const manifestFile = path.join(root, 'banks', topic + '.manifest.js');
  const htmlFile = path.join(root, topic + '.html');
  const bankRel = rel(bankFile), manRel = rel(manifestFile), htmlRel = rel(htmlFile);

  const ctx = loadFiles([bankFile, manifestFile], r);
  if (!ctx) return r;
  const { TOPIC_ID, CHECKPOINTS, CARDS, POOL, MANIFEST } = ctx;
  const at = lineFinder(bankFile);

  // ---- Basic shape
  if (TOPIC_ID !== topic) r.err(`TOPIC_ID in the bank is "${TOPIC_ID}", expected "${topic}".`, { file: bankRel });
  if (!CHECKPOINTS || typeof CHECKPOINTS !== 'object') r.err('The bank has no CHECKPOINTS object.', { file: bankRel });
  if (!Array.isArray(CARDS)) r.err('The bank has no CARDS list.', { file: bankRel });
  if (!Array.isArray(POOL)) r.err('The bank has no POOL list.', { file: bankRel });
  if (!MANIFEST || !Array.isArray(MANIFEST.modules)) r.err('The manifest has no MANIFEST.modules list.', { file: manRel });
  if (r.errors.length) return r;

  if (MANIFEST.topic !== topic) r.err(`MANIFEST.topic is "${MANIFEST.topic}", expected "${topic}".`, { file: manRel });
  if (MANIFEST.file && MANIFEST.file !== topic + '.html') r.err(`MANIFEST.file is "${MANIFEST.file}", expected "${topic}.html".`, { file: manRel });

  // A repeated checkpoint key silently replaces the earlier checkpoint.
  const cpSeen = new Set();
  literalKeys(fs.readFileSync(bankFile, 'utf8'), 'CHECKPOINTS').forEach(({ key, line }) => {
    if (cpSeen.has(key)) r.err(`Checkpoint id "${key}" is written more than once in CHECKPOINTS; the later one silently replaces the earlier one.`, { file: bankRel, line });
    cpSeen.add(key);
  });

  // ---- Manifest structure (architecture doc sections 14.6 and 15.4)
  const manAt = lineFinder(manifestFile);
  const sectionKeys = new Set();
  const quizValues = new Set();
  const activityNames = [];
  const usedChecks = new Set();
  MANIFEST.modules.forEach((m) => {
    if (!Array.isArray(m.sections)) { r.err(`Module "${m.id}" has no sections list.`, { file: manRel }); return; }
    m.sections.forEach((s) => {
      if (sectionKeys.has(s.key)) r.err(`Section key "${s.key}" is used more than once.`, { file: manRel });
      sectionKeys.add(s.key);
      (s.checks || []).forEach((c) => {
        if (!Object.prototype.hasOwnProperty.call(CHECKPOINTS, c)) r.err(`Section "${s.key}" lists checkpoint "${c}", which is not in CHECKPOINTS.`, { file: manRel });
        if (usedChecks.has(c)) r.warn(`Checkpoint "${c}" is listed in more than one section.`, { file: manRel });
        usedChecks.add(c);
      });
      if (s.quiz) quizValues.add(s.quiz);
      if (s.activity) {
        if (activityNames.includes(s.activity)) r.err(`Activity name "${s.activity}" is used more than once.`, { file: manRel });
        if (/_(v|n|g)$/.test(s.activity)) r.err(`Activity name "${s.activity}" must not end in _v, _n or _g (doc section 9).`, { file: manRel });
        activityNames.push(s.activity);
      }
    });
    if (/^m\d/.test(m.id)) {
      if (!m.sections.some((s) => s.key === m.id + 'home')) r.err(`Module "${m.id}" has no "${m.id}home" overview section.`, { file: manRel });
      if (!m.sections.some((s) => s.quiz === m.id)) r.warn(`Module "${m.id}" has no end-of-module quiz.`, { file: manRel });
    }
  });
  if (!sectionKeys.has('start') && !sectionKeys.has('welcome')) r.err('No Start page section (key "start").', { file: manRel });
  if (!sectionKeys.has('flashcards')) r.err('No section with key "flashcards".', { file: manRel });
  if (!quizValues.has('final')) r.warn('No final mastery exam (a section with quiz:"final").', { file: manRel });
  Object.keys(CHECKPOINTS).forEach((c) => {
    if (!usedChecks.has(c)) r.warn(`Checkpoint "${c}" is in the bank but no section lists it, so it never counts toward progress.`, { file: bankRel, line: at(c) });
  });

  // ---- Question pool vs manifest
  const poolModules = new Set(POOL.map((q) => q.m));
  const poolAreas = new Set(POOL.map((q) => q.area));
  quizValues.forEach((qv) => {
    if (qv !== 'final' && !poolModules.has(qv)) r.err(`A section has quiz:"${qv}", but no POOL question has m:"${qv}".`, { file: manRel });
  });
  const areaSection = MANIFEST.areaSection || {};
  Object.entries(areaSection).forEach(([area, key]) => {
    if (!poolAreas.has(area)) r.err(`areaSection names "${area}", but no POOL question uses that exact area (spelling and capitals must match).`, { file: manRel, line: manAt(area) });
    if (!sectionKeys.has(key)) r.err(`areaSection sends "${area}" to section "${key}", which does not exist.`, { file: manRel });
  });
  poolAreas.forEach((a) => {
    if (!(a in areaSection)) r.err(`POOL area "${a}" has no entry in areaSection, so "revisit this" has nowhere to send students.`, { file: manRel });
  });

  // ---- IDs and question-writing rules
  checkIds(r, POOL, CARDS, bankRel, at);
  const answerSpots = [0, 0, 0, 0, 0];
  checkPoolItems(r, POOL, bankRel, at, answerSpots);
  Object.entries(CHECKPOINTS).forEach(([k, c]) => checkItem(r, 'Checkpoint ' + k, c.q || c.stem, c.options, c.answer, c.why, { file: bankRel, line: at(k) }, answerSpots));

  // Final exam needs enough questions of each level (default mix 8/10/7, doc section 10).
  const levels = { concept: 0, application: 0, integration: 0 };
  POOL.forEach((q) => { if (q.level in levels) levels[q.level]++; });
  [['concept', 8], ['application', 10], ['integration', 7]].forEach(([l, n]) => {
    if (levels[l] < n) r.warn(`Only ${levels[l]} "${l}" questions; the default final exam asks for ${n}.`, { file: bankRel });
  });

  // ---- The page itself. A manifest with no page is a companion students
  // cannot open, and the hub links to it anyway.
  if (!fs.existsSync(htmlFile)) {
    r.err(`${htmlRel} does not exist, but banks/${topic}.manifest.js does. Every manifest needs its page.`, { file: manRel });
  } else {
    const html = fs.readFileSync(htmlFile, 'utf8');
    sectionKeys.forEach((k) => {
      if (!new RegExp(`data-key=["']${k}["']`).test(html)) r.err(`The page has no <section data-key="${k}"> for manifest section "${k}".`, { file: htmlRel });
    });
    // The engine only draws a checkpoint's answer buttons where the page has a
    // matching data-check="<id>" element, so a missing one makes its section
    // impossible to finish (shared/engine.js, the [data-check] loop).
    usedChecks.forEach((c) => {
      if (!new RegExp(`data-check=["']${c}["']`).test(html)) r.err(`Checkpoint "${c}" is required by the manifest, but ${htmlRel} has no data-check="${c}" element, so students can never answer it.`, { file: htmlRel });
    });
    activityNames.forEach((a) => {
      if (!html.includes(a)) r.err(`Activity "${a}" is in the manifest but never mentioned in ${htmlRel}.`, { file: htmlRel });
    });
    ['banks/' + topic + '.js', 'banks/' + topic + '.manifest.js'].forEach((src) => {
      if (!html.includes(`src="${src}"`)) r.err(`${htmlRel} does not load ${src}.`, { file: htmlRel });
    });
    if (!/initWelcome\s*\(/.test(html)) r.err(`${htmlRel} never calls initWelcome() (doc section 15.3).`, { file: htmlRel });
  }

  // ---- The hub (doc section 14.5)
  if (!hubHtml.includes(`HUB.capture('${topic}')`)) r.err(`index.html does not load this companion (add its bank, manifest and HUB.capture('${topic}') lines).`, { file: 'index.html' });
  if (!new RegExp(`\\b${topic}\\s*:\\s*\\{\\s*title`).test(hubHtml)) r.err(`index.html has no HUB.META entry for "${topic}".`, { file: 'index.html' });

  checkSpelling(r, [bankFile, manifestFile, htmlFile]);

  r.stats = `  ${POOL.length} quiz questions, ${Object.keys(CHECKPOINTS).length} checkpoints, ${CARDS.length} flashcards, ${activityNames.length} activities` +
    positionsLine(answerSpots);
  return r;
}

/* ------------------------------------------------- the hub's own bank */
// Doc section 14.5: same fields and rules as any bank, no checkpoints, no
// manifest, and each question's `m` names its home companion(s) joined by
// "+" (for example "bacteria2+bacteria4"). The hub silently ignores a name it
// does not know (homeTopics() in index.html), so a misspelled tag would just
// make the question disappear from filtered exams and stop sending students
// back to that lecture. Here it is an error instead.
function checkHub(companions, hubHtml) {
  const r = makeReport('hub');
  const bankFile = path.join(root, 'banks', 'hub.js');
  const bankRel = rel(bankFile);
  const ctx = loadFiles([bankFile], r);
  if (!ctx) return r;
  const { TOPIC_ID, CHECKPOINTS, CARDS, POOL, MANIFEST } = ctx;
  const at = lineFinder(bankFile);

  if (TOPIC_ID !== 'hub') r.err(`TOPIC_ID in banks/hub.js is "${TOPIC_ID}", expected "hub".`, { file: bankRel });
  if (!Array.isArray(CARDS)) r.err('banks/hub.js has no CARDS list.', { file: bankRel });
  if (!Array.isArray(POOL)) r.err('banks/hub.js has no POOL list.', { file: bankRel });
  if (MANIFEST !== undefined) r.err('banks/hub.js must not define a MANIFEST (the hub bank has none).', { file: bankRel });
  if (CHECKPOINTS && Object.keys(CHECKPOINTS).length) r.err('banks/hub.js has checkpoints, but the hub has no page to show them on. CHECKPOINTS must be {}.', { file: bankRel });
  if (r.errors.length) return r;

  const known = new Set(companions);
  const tagCount = {};
  POOL.forEach((q) => {
    if (!q.id || !q.m) return; // reported by checkPoolItems/checkIds
    const where = { file: bankRel, line: at(q.id) };
    const raw = String(q.m);
    if (/\s/.test(raw)) r.err(`${q.id}: companion tag "${raw}" contains a space; join ids with "+" only (for example "bacteria2+bacteria4").`, where);
    const parts = raw.split('+').map((s) => s.trim());
    if (parts.some((p) => !p)) r.err(`${q.id}: companion tag "${raw}" has an empty part (a stray or doubled "+").`, where);
    const named = parts.filter(Boolean);
    named.filter((p) => !known.has(p)).forEach((p) => {
      r.err(`${q.id}: companion tag names "${p}", which is not a companion (known: ${companions.join(', ')}). The hub would silently ignore it.`, where);
    });
    if (new Set(named).size !== named.length) r.err(`${q.id}: companion tag "${raw}" names the same companion twice.`, where);
    if (named.length === 1 && known.has(named[0])) r.warn(`${q.id}: tagged with one companion only ("${raw}"). Hub questions are meant to need two or more lectures.`, where);
    named.forEach((p) => { if (known.has(p)) tagCount[p] = (tagCount[p] || 0) + 1; });
  });
  companions.forEach((c) => {
    if (!tagCount[c]) r.warn(`No hub question is tagged with "${c}", so picking only that companion in "Build an exam" adds nothing from the hub bank.`, { file: bankRel });
  });

  checkIds(r, POOL, CARDS, bankRel, at);
  const answerSpots = [0, 0, 0, 0, 0];
  checkPoolItems(r, POOL, bankRel, at, answerSpots);

  if (!hubHtml.includes('src="banks/hub.js"') || !hubHtml.includes("HUB.capture('hub')")) {
    r.err('index.html does not load banks/hub.js followed by HUB.capture(\'hub\').', { file: 'index.html' });
  }
  checkSpelling(r, [bankFile]);
  r.stats = `  ${POOL.length} cross-lecture questions, ${CARDS.length} flashcards` + positionsLine(answerSpots);
  return r;
}

/* Companions loaded by index.html that have no manifest. The hub would show
   them as broken ("no manifest file yet"). */
function checkHubRegistrations(companions, hubHtml) {
  const r = makeReport('index.html');
  const captured = [...hubHtml.matchAll(/HUB\.capture\('([^']+)'\)/g)].map((m) => m[1]).filter((id) => id !== 'hub');
  captured.forEach((id) => {
    if (!companions.includes(id)) r.err(`index.html loads "${id}" with HUB.capture('${id}'), but there is no banks/${id}.manifest.js.`, { file: 'index.html' });
  });
  return r;
}

/* ------------------------------------------------------------- output */
// On GitHub, each problem is also printed as a "workflow command", which
// GitHub turns into a note on that file and line in the pull request.
function annotate(kind, p) {
  if (!ON_GITHUB) return;
  const props = [p.file && `file=${p.file}`, p.line && `line=${p.line}`].filter(Boolean).join(',');
  const msg = String(p.msg).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`::${kind} ${props}::${msg}`);
}
const where = (p) => (p.file ? ` [${p.file}${p.line ? ':' + p.line : ''}]` : '');

function printReport(r, { quiet } = {}) {
  if (quiet && !r.errors.length && !r.warnings.length && !r.stats) return;
  console.log(`\nCompanion check: ${r.name}`);
  if (r.stats) console.log(r.stats);
  if (r.errors.length) {
    console.log(`\nERRORS (${r.errors.length}) - these must be fixed:`);
    r.errors.forEach((e) => { console.log('  - ' + e.msg + where(e)); annotate('error', e); });
  }
  if (r.warnings.length) {
    console.log(`\nWARNINGS (${r.warnings.length}) - have a person look at these:`);
    r.warnings.forEach((w) => { console.log('  - ' + w.msg + where(w)); annotate('warning', w); });
  }
  if (!r.errors.length && !r.warnings.length) console.log('\nEverything matches.');
}

/* ---------------------------------------------------------------- CLI */
function main(argv) {
  const arg = argv[0];
  if (!arg) {
    console.error('Give a topic id, "hub", or --all. For example: node check-companion.js mycoses');
    return 2;
  }
  const hubFile = path.join(root, 'index.html');
  const hubHtml = fs.existsSync(hubFile) ? fs.readFileSync(hubFile, 'utf8') : '';
  const companions = discoverCompanions();
  let reports;
  if (arg === '--all') {
    reports = companions.map((c) => checkCompanion(c, hubHtml));
    reports.push(checkHub(companions, hubHtml));
    reports.push(checkHubRegistrations(companions, hubHtml));
  } else if (arg === 'hub') {
    reports = [checkHub(companions, hubHtml)];
  } else {
    reports = [checkCompanion(arg, hubHtml)];
  }
  reports.forEach((r) => printReport(r, { quiet: r.name === 'index.html' }));

  const errs = reports.reduce((n, r) => n + r.errors.length, 0);
  const warns = reports.reduce((n, r) => n + r.warnings.length, 0);
  if (reports.length > 1) {
    console.log(`\n==== ${reports.length - 1} banks checked (${companions.length} companions + the hub): ` +
      `${errs} error${errs === 1 ? '' : 's'}, ${warns} warning${warns === 1 ? '' : 's'}.`);
    const bad = reports.filter((r) => r.errors.length).map((r) => r.name);
    if (bad.length) console.log('Fix the errors in: ' + bad.join(', '));
  }
  writeGithubSummary(reports, errs, warns);
  return errs ? 1 : 0;
}

/* On GitHub, also writes a short table to the run's summary page. GitHub
   shows only the first few file/line notes, so this is where every bank's
   count can be seen at a glance; the full list is in the step's log. */
function writeGithubSummary(reports, errs, warns) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!ON_GITHUB || !file) return;
  const rows = reports.filter((r) => r.name !== 'index.html' || r.errors.length)
    .map((r) => `| ${r.name} | ${r.errors.length ? '**' + r.errors.length + '**' : 0} | ${r.warnings.length} |`);
  const lines = [
    `### Question banks: ${errs ? '❌ ' + errs + ' error' + (errs === 1 ? '' : 's') : '✅ no errors'}, ${warns} warning${warns === 1 ? '' : 's'}`,
    '', '| Bank | Errors | Warnings |', '|---|---|---|', ...rows, ''
  ];
  reports.forEach((r) => r.errors.forEach((e) => lines.push(`- **${r.name}**: ${e.msg}${where(e)}`)));
  lines.push('', 'Warnings never fail the check. The step log lists each one with its file and line.', '');
  try { fs.appendFileSync(file, lines.join('\n')); } catch (e) { /* the summary is a nicety */ }
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { checkCompanion, checkHub, discoverCompanions, literalKeys, main };
