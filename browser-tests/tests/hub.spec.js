const { test, expect } = require('@playwright/test');
const { COMPANIONS, COMPANION_COUNT, COUNT_TEXT, watchProblems, openCompanion } = require('./helpers');

const VIEWS = {
  dash: 'Dashboard', companions: 'My companions', exam: 'Build an exam',
  adaptive: 'Adaptive review', cards: 'Flashcards', flagged: 'Flagged questions',
  history: 'Past results', backup: 'Save & load your progress', help: 'How this works'
};

/* On a phone the menu is folded away until the Menu button is pressed. */
async function openHubView(page, view) {
  const toggle = page.locator('.menu-toggle');
  if (await toggle.isVisible() && (await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await page.locator('#nav button[data-view="' + view + '"]').click();
}

test.describe('hub (index.html)', () => {

  test('loads cleanly with every companion on the dashboard', async ({ page }) => {
    const problems = watchProblems(page);
    await page.goto('/index.html');
    await expect(page).toHaveTitle(/Microbiology Study Hub/);
    await expect(page.locator('#main')).toContainText(COUNT_TEXT);
    // One progress card per companion file in the folder, plus the hub's own
    // "Integration & review" card.
    await expect(page.locator('#main .d-card')).toHaveCount(COMPANION_COUNT + 1);
    expect(problems.list()).toEqual([]);
  });

  test('every menu item opens its page without errors', async ({ page }) => {
    const problems = watchProblems(page);
    await page.goto('/index.html');
    for (const [view, title] of Object.entries(VIEWS)) {
      await openHubView(page, view);
      await expect(page.locator('#main'), view).toContainText(title);
    }
    expect(problems.list()).toEqual([]);
  });

  test('the health check lists every question bank as loaded', async ({ page }) => {
    await page.goto('/index.html');
    await openHubView(page, 'help');
    const chips = page.locator('#main table.tbl tr td:nth-child(5) .chip');
    await expect(chips).toHaveCount(COMPANION_COUNT + 1); // every companion plus the hub's own bank
    const texts = await chips.allTextContents();
    expect(texts.filter(t => t === 'manifest loaded')).toHaveLength(COMPANION_COUNT);
    expect(texts.filter(t => t === 'not needed')).toHaveLength(1);
    await expect(page.locator('#main .note.bad')).toHaveCount(0);
  });

  test('companions are locked for hub exams until finished', async ({ page }) => {
    await page.goto('/index.html');
    await openHubView(page, 'exam');
    await expect(page.locator('#main')).toContainText(/locked/i);
  });

  test('progress made in a companion shows up in the hub, and Back to hub works', async ({ page }) => {
    await page.goto('/index.html');
    await expect(page.locator('#main')).toContainText(/start here\s*·\s*bacteria i/i);

    await openCompanion(page, 'bacteria1');
    await page.evaluate(() => Act.solveAll());
    await page.locator('.back-to-hub').click(); // on a phone this link stays visible too
    await page.waitForURL(/index\.html$/);
    await expect(page.locator('#main')).toContainText(/continue\s*·\s*bacteria i/i);
  });

  test('a backup file can be downloaded and loaded back in', async ({ page }) => {
    const problems = watchProblems(page);
    await page.goto('/index.html');
    await openHubView(page, 'backup');
    await page.getByLabel('Backup label').fill('Test Student');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download backup file' }).click()
    ]);
    expect(download.suggestedFilename()).toMatch(/^microbiology-progress.*\.json$/);
    const path = await download.path();
    const text = require('fs').readFileSync(path, 'utf8');
    expect(() => JSON.parse(text)).not.toThrow();

    await page.getByLabel('Choose a backup file').setInputFiles({
      name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(text)
    });
    await expect(page.locator('#main')).toContainText('Backup: “Test Student”');
    expect(problems.list()).toEqual([]);
  });

  // The test above stops at the preview. This one goes all the way: real
  // progress is made, saved to a file, wiped (as on a new device), loaded
  // back with "Replace my progress", and checked after the page reloads.
  test('a restored backup brings real progress back after the reload', async ({ page }) => {
    const problems = watchProblems(page);

    // ---- Real progress in Bacteria I: every activity, every Module 1 checkpoint.
    await openCompanion(page, 'bacteria1');
    await page.evaluate(() => Act.solveAll());
    await expect.poll(() => page.evaluate(() => MANIFEST.modules.flatMap(m => m.sections)
      .filter(s => s.activity && state.activities[s.activity] == null).length)).toBe(0);
    await page.evaluate(() => {
      const norm = t => String(t).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      MANIFEST.modules.find(m => m.id === 'm1').sections.forEach(s => (s.checks || []).forEach(id => {
        const cp = CHECKPOINTS[id];
        const b = [...document.querySelectorAll('[data-check="' + id + '"] .choice')]
          .find(x => norm(x.textContent.replace(/^[A-Z]/, '')) === norm(cp.options[cp.answer]));
        b.click();
      }));
    });
    const original = await page.evaluate(() => ({
      ring: document.getElementById('ringPct').textContent,
      checks: JSON.parse(JSON.stringify(state.checks)),
      activities: JSON.parse(JSON.stringify(state.activities))
    }));
    expect(Object.keys(original.checks).length).toBeGreaterThan(0);
    expect(original.ring).not.toBe('0%');

    // ---- A hub exam, so the hub's own record has something in it too.
    await page.goto('/index.html');
    await page.evaluate(() => { EXAMSETUP.topics = ['hub']; EXAMSETUP.count = 5; setView('exam'); });
    await page.getByRole('button', { name: 'Start exam' }).click();
    page.once('dialog', d => d.accept()); // "some questions are unanswered"
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect.poll(() => page.evaluate(() => H.history.length)).toBe(1);
    const bacPct = await page.evaluate(() => progressFor(HUB.byId.bacteria1).pct);
    expect(bacPct).toBeGreaterThan(0);

    // ---- Save the backup file through the page.
    await openHubView(page, 'backup');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download backup file' }).click()
    ]);
    const text = require('fs').readFileSync(await download.path(), 'utf8');
    expect(Object.keys(JSON.parse(text).companions)).toEqual(['bacteria1']);

    // ---- "New device": nothing saved, then some progress in a companion
    // that is NOT in the file. The restore must leave that alone.
    await page.evaluate(() => localStorage.clear());
    await openCompanion(page, 'viruses1');
    await page.evaluate(() => Act.solveAll());
    const viruses1Before = await page.evaluate(() => localStorage.getItem('companion.viruses1.v1'));
    expect(viruses1Before).not.toBeNull();

    // ---- Load the file, check the preview, and confirm the replace.
    await page.goto('/index.html');
    await openHubView(page, 'backup');
    await page.getByLabel('Choose a backup file').setInputFiles({
      name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(text)
    });
    const preview = page.locator('#main table.tbl', { has: page.locator('th', { hasText: 'In this backup' }) });
    const row = preview.locator('tr', { hasText: await page.evaluate(() => HUB.byId.bacteria1.title) });
    await expect(row.locator('td').nth(1)).toHaveText('0%');
    await expect(row.locator('td').nth(2)).toHaveText(bacPct + '%');
    await expect(row.locator('td').nth(3)).toHaveText('Replaced');
    const hubRow = preview.locator('tr', { hasText: 'Hub record' });
    await expect(hubRow.locator('td').nth(1)).toHaveText(/^0 exams · /);
    await expect(hubRow.locator('td').nth(2)).toHaveText(/^1 exam · /);
    await expect(hubRow.locator('td').nth(3)).toHaveText('Replaced');
    // A companion that is not in the file is left alone, and says so.
    const v1 = preview.locator('tr', { hasText: await page.evaluate(() => HUB.byId.viruses1.title) });
    await expect(v1.locator('td').nth(3)).toHaveText('Kept as it is');

    let confirmText = '';
    page.once('dialog', d => { confirmText = d.message(); d.accept(); });
    await Promise.all([
      page.waitForEvent('load'), // the hub reloads itself after a restore
      page.getByRole('button', { name: 'Replace my progress with this backup' }).click()
    ]);
    expect(confirmText).toContain("can't be undone");

    // ---- After the reload: the hub sees the restored progress...
    await page.waitForFunction(() => typeof HUB !== 'undefined' && HUB.topics.length > 0);
    expect(await page.evaluate(() => progressFor(HUB.byId.bacteria1).pct)).toBe(bacPct);
    expect(await page.evaluate(() => H.history.length)).toBe(1);
    expect(await page.evaluate(() => localStorage.getItem('companion.viruses1.v1'))).toBe(viruses1Before);

    // ...and so does the companion itself.
    await openCompanion(page, 'bacteria1');
    await expect(page.locator('#ringPct')).toHaveText(original.ring);
    expect(await page.evaluate(() => JSON.parse(JSON.stringify(state.checks)))).toEqual(original.checks);
    expect(await page.evaluate(() => JSON.parse(JSON.stringify(state.activities)))).toEqual(original.activities);
    expect(problems.list()).toEqual([]);
  });

  test('a file that is not a backup is refused politely', async ({ page }) => {
    await page.goto('/index.html');
    await openHubView(page, 'backup');
    await page.getByLabel('Choose a backup file').setInputFiles({
      name: 'nope.json', mimeType: 'application/json', buffer: Buffer.from('this is not json')
    });
    await expect(page.locator('#main .note.bad')).toBeVisible();
  });
});
