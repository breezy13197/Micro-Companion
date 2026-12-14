const { test, expect } = require('@playwright/test');
const { watchProblems } = require('./helpers');

/* A damaged or unfamiliar backup file must never replace good progress,
   and the preview must say exactly what a restore will change. These are
   the cases from the outside review, run through the real hub page. The
   rules themselves are unit-tested in unit/backup-rules.test.js. */

const MY_CARDS = [
  { id: 'a1', t: 'Gram stain', d: 'Crystal violet, iodine, alcohol, safranin', ts: 1 },
  { id: 'a2', t: 'Capsule', d: 'Polysaccharide layer that resists phagocytosis', ts: 2 }
];
const DEVICE_COMPANION = JSON.stringify({ checks: {}, activities: {}, best: {}, flags: {}, myCards: MY_CARDS });
const DEVICE_HUB = JSON.stringify({ history: [{ ts: 1700000000000, mode: 'normal', pct: 60, correct: 3, total: 5, topics: ['hub'] }],
  seen: {}, cards: { known: { k1: 1 }, again: {} }, flags: {}, lastExam: null, attempt: null });

/* Puts known progress on "this device", then opens the backup screen. */
async function deviceWithProgress(page) {
  await page.goto('/index.html');
  await page.evaluate(({ c, h }) => {
    localStorage.clear();
    localStorage.setItem('companion.bacteria1.v1', c);
    localStorage.setItem('hub.v1', h);
  }, { c: DEVICE_COMPANION, h: DEVICE_HUB });
  await page.goto('/index.html');
  await page.evaluate(() => setView('backup'));
}
async function chooseFile(page, payload) {
  await page.getByLabel('Choose a backup file').setInputFiles({
    name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload))
  });
}
const backup = over => Object.assign({ kind: 'micro-hub-backup', version: 1, exportedAt: '2026-12-01T10:00:00Z', label: 'test',
  hub: null, companions: {} }, over);
const stored = page => page.evaluate(() => ({ c: localStorage.getItem('companion.bacteria1.v1'), h: localStorage.getItem('hub.v1') }));
/* The preview table (the download section above it has a table too). */
const previewRow = (page, text) => page.locator('#main table.tbl', { has: page.locator('th', { hasText: 'In this backup' }) }).locator('tr', { hasText: text });
const replaceButton = page => page.getByRole('button', { name: 'Replace my progress with this backup' });

test.describe('loading a backup file', () => {

  test('a file whose exam history is damaged is refused, and nothing changes', async ({ page }) => {
    // Before: this passed the preview and the restore, and the dashboard
    // then crashed with "H.history.slice is not a function".
    const problems = watchProblems(page);
    await deviceWithProgress(page);
    const before = await stored(page);
    await chooseFile(page, backup({ hub: { history: { 0: { ts: 1, pct: 90 } }, cards: { known: {}, again: {} } } }));
    await expect(page.locator('#main .note.bad')).toContainText('exam history is damaged');
    await expect(replaceButton(page)).toHaveCount(0);
    expect(await stored(page)).toEqual(before);
    expect(problems.list()).toEqual([]);
  });

  test('a file from a newer version of the hub is refused with an explanation', async ({ page }) => {
    await deviceWithProgress(page);
    const before = await stored(page);
    await chooseFile(page, backup({ version: 2, companions: { bacteria1: '{}' } }));
    await expect(page.locator('#main .note.bad')).toContainText('newer version of the hub');
    await expect(replaceButton(page)).toHaveCount(0);
    expect(await stored(page)).toEqual(before);
  });

  test('a companion whose personal cards are damaged is kept as it is, and the preview says so', async ({ page }) => {
    // Before: a numeric myCards was written over the device's copy, and the
    // student's own flashcards were gone after the companion next loaded.
    const problems = watchProblems(page);
    await deviceWithProgress(page);
    const before = await stored(page);
    await chooseFile(page, backup({ companions: { bacteria1: '{"checks":{},"myCards":7}' } }));
    const title = await page.evaluate(() => HUB.byId.bacteria1.title);
    const row = previewRow(page, title);
    await expect(row.locator('td').nth(1)).toContainText('2 own cards');
    await expect(row.locator('td').nth(2)).toHaveText('damaged');
    await expect(row.locator('td').nth(3)).toContainText('Kept as it is');
    await expect(row.locator('td').nth(3)).toContainText('personal flashcards are damaged');

    let confirmText = '';
    page.once('dialog', d => { confirmText = d.message(); d.accept(); });
    await Promise.all([page.waitForEvent('load'), replaceButton(page).click()]);
    expect(confirmText).toContain('damaged and will be left untouched');
    expect((await stored(page)).c).toBe(before.c);
    expect(problems.list()).toEqual([]);
  });

  test('the preview counts personal cards, warns before losing any, and offers a download first', async ({ page }) => {
    await deviceWithProgress(page);
    await chooseFile(page, backup({ companions: { bacteria1: JSON.stringify({ checks: {}, myCards: [MY_CARDS[0]] }) } }));
    const title = await page.evaluate(() => HUB.byId.bacteria1.title);
    const row = previewRow(page, title);
    await expect(row.locator('td').nth(2)).toContainText('1 own card');
    await expect(row.locator('td').nth(3)).toHaveText('Replaced');
    await expect(page.locator('#main .note.bad')).toContainText('would remove flashcards you made yourself');
    await expect(page.locator('#main .note.bad')).toContainText('2 on this device, 1 in the file');
    // No hub record in the file: the hub row says it is kept.
    await expect(previewRow(page, 'Hub record').locator('td').nth(3)).toHaveText('Kept as it is');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download a backup of this device first' }).click()
    ]);
    const saved = JSON.parse(require('fs').readFileSync(await download.path(), 'utf8'));
    expect(JSON.parse(saved.companions.bacteria1).myCards.length).toBe(2);
    expect(saved.hub.history.length).toBe(1);
  });

  test('a sound older backup with no version and a sparse hub record still restores', async ({ page }) => {
    await deviceWithProgress(page);
    const older = backup({ hub: { history: [{ ts: 1600000000000, pct: 75 }], cards: { known: { k9: 1 } } },
      companions: { bacteria1: '{"checks":{}}' } });
    delete older.version;
    await chooseFile(page, older);
    page.once('dialog', d => d.accept());
    await Promise.all([page.waitForEvent('load'), replaceButton(page).click()]);
    const h = await page.evaluate(() => JSON.parse(JSON.stringify(H)));
    expect(h.history.map(a => a.pct)).toEqual([75]);
    expect(h.cards.known).toEqual({ k9: 1 });
    expect(Array.isArray(h.cards.again) || typeof h.cards.again).toBe('object');
    await page.evaluate(() => setView('dash'));
    await expect(page.locator('#main')).toContainText('Recent hub exams');
  });
});

test.describe('starting the hub with a damaged record', () => {

  test('keeps the good parts, sets the damaged ones aside, and still opens', async ({ page }) => {
    const problems = watchProblems(page);
    await page.goto('/index.html');
    const damaged = JSON.stringify({
      history: [{ ts: 1700000000000, mode: 'normal', pct: 70, correct: 7, total: 10, topics: ['hub'] }, 'broken'],
      seen: { 'HUB-001': { n: 1, ok: 1 } }, cards: 'broken', flags: {}
    });
    await page.evaluate(d => { localStorage.clear(); localStorage.setItem('hub.v1', d); }, damaged);
    await page.goto('/index.html');
    await expect(page.locator('#toast')).toContainText('set aside');
    const h = await page.evaluate(() => JSON.parse(JSON.stringify(H)));
    expect(h.history.length).toBe(1);
    expect(h.seen).toEqual({ 'HUB-001': { n: 1, ok: 1 } });
    expect(h.cards).toEqual({ known: {}, again: {} });
    // The original is kept, untouched, in case it is ever needed.
    expect(await page.evaluate(() => localStorage.getItem('hub.v1.before-repair'))).toBe(damaged);
    // The repaired record is saved, so the next visit opens quietly.
    expect(JSON.parse(await page.evaluate(() => localStorage.getItem('hub.v1'))).history.length).toBe(1);
    await expect(page.locator('#main')).toContainText('Recent hub exams');
    expect(problems.list()).toEqual([]);
  });

  test('a history that is not a list no longer breaks the dashboard', async ({ page }) => {
    const problems = watchProblems(page);
    await page.goto('/index.html');
    await page.evaluate(() => { localStorage.clear(); localStorage.setItem('hub.v1', '{"history":{"0":{"ts":1,"pct":50}}}'); });
    await page.goto('/index.html');
    expect(await page.evaluate(() => Array.isArray(H.history))).toBe(true);
    for (const view of ['dash', 'history', 'adaptive', 'backup']) {
      await page.evaluate(v => setView(v), view);
    }
    expect(problems.list()).toEqual([]);
  });

  test('a sound record loads with no warning and nothing set aside', async ({ page }) => {
    await page.goto('/index.html');
    await page.evaluate(h => { localStorage.clear(); localStorage.setItem('hub.v1', h); }, DEVICE_HUB);
    await page.goto('/index.html');
    await page.waitForTimeout(200);
    await expect(page.locator('#toast')).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('hub.v1.before-repair'))).toBeNull();
  });
});
