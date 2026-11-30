const { test, expect } = require('@playwright/test');
const { COMPANIONS, watchProblems, openCompanion } = require('./helpers');

/* Proves that every companion can really be finished: every checkpoint
   answered, every activity done, every quiz and the final exam submitted,
   until the progress ring reads exactly 100%. Then checks that the progress
   survives a reload and that the hub unlocks the companion's questions for
   hub exams.

   Before anything is done it also checks the LOCKED state: the final exam
   shows its lock card, and the hub lists the companion as locked at 0%.

   How it answers: the checkpoint and quiz buttons on the page are clicked
   (their own click handlers run, exactly as for a student). To keep this
   quick, all the clicks for one step are made inside the page in one go
   rather than one Playwright click at a time. The right choice is found
   from the question bank by its text, because the page shuffles the order.
   Activities are finished with Act.solveAll(), which every activity
   provides for testing.

   Chromium only: this checks the companions' rules for "done", which do not
   change from browser to browser, and the other browsers already run the
   per-companion tests in companions.spec.js. */

test.skip(({ browserName, isMobile }) => browserName !== 'chromium' || isMobile, 'Runs in desktop Chromium only');

/* Clicks the right choice of every checkpoint on the page that is not yet
   answered. Returns the checkpoint ids it could not find a right choice for. */
const answerAllCheckpoints = (page) => page.evaluate(() => {
  const norm = (t) => String(t).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const label = (b) => norm(b.textContent.replace(/^[A-Z]/, ''));
  const missing = [];
  document.querySelectorAll('[data-check]').forEach((host) => {
    const cp = CHECKPOINTS[host.dataset.check];
    const right = [...host.querySelectorAll('.choice')].find((b) => label(b) === norm(cp.options[cp.answer]));
    if (!right) missing.push(host.dataset.check);
    else if (!right.disabled) right.click();
  });
  return missing;
});

/* Opens a quiz section, clicks the right choice for every question, and
   presses Submit. Returns what the page shows afterwards. */
const submitQuizCorrectly = (page, key) => page.evaluate((key) => {
  goTo(FLOW.findIndex((f) => f.key === key));
  const sec = document.querySelector('.section[data-key="' + key + '"]');
  const norm = (t) => String(t).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const label = (b) => norm(b.textContent.replace(/^[A-Z]/, ''));
  const unmatched = [];
  sec.querySelectorAll('.quiz-body .q').forEach((wrap, i) => {
    const stem = wrap.querySelector('.q-stem').innerHTML;
    const q = POOL.find((x) => x.stem === stem);
    const right = q && [...wrap.querySelectorAll('.choice')].find((b) => label(b) === norm(q.options[q.answer]));
    if (!right) unmatched.push(i + 1);
    else right.click();
  });
  sec.querySelector('.q-submit').click();
  return {
    questions: sec.querySelectorAll('.quiz-body .q').length,
    unmatched,
    graded: !sec.querySelector('.q-result').classList.contains('hidden'),
    submitDisabled: sec.querySelector('.q-submit').disabled
  };
}, key);

/* Sections that still count as not done, by the page's own rule. */
const unfinishedSections = (page) => page.evaluate(() =>
  FLOW.map((f) => f.key).filter((k) => isGradable(k) && !sectionComplete(k)));

/* The hub's "Build an exam" row for one companion. */
async function hubExamRow(page, id) {
  await page.goto('/index.html');
  await page.evaluate(() => setView('exam'));
  const title = await page.evaluate((id) => HUB.byId[id].title, id);
  return page.locator('#main .pickgrid .pick', { hasText: title });
}

for (const id of COMPANIONS) {
  test(id + ': can be finished to 100% and then unlocks in the hub', async ({ page }) => {
    const problems = watchProblems(page);

    // ---- Locked before anything is done
    let row = await hubExamRow(page, id);
    await expect(row).toHaveClass(/locked/);
    await expect(row).toContainText('Locked at 0%');
    await expect(row.locator('input[type=checkbox]')).toBeDisabled();
    expect(await page.evaluate((id) => unlockStatus(id).unlocked, id)).toBe(false);

    await openCompanion(page, id);
    await expect(page.locator('#ringPct')).toHaveText('0%');
    const finals = await page.evaluate(() => MODULES.filter((m) => m.unlockAfter).map((m) => ({
      id: m.id, keys: m.sections.map((s) => s.key), quizKeys: m.sections.filter((s) => QUIZ_KEY_FOR_SECTION[s.key] !== undefined).map((s) => s.key)
    })));
    expect(finals.length, 'every companion gates its final exam behind the other modules').toBeGreaterThan(0);
    for (const f of finals) {
      expect(await page.evaluate((fid) => moduleLocked(MODULES.find((m) => m.id === fid)), f.id)).toBe(true);
      await page.evaluate((k) => goTo(FLOW.findIndex((x) => x.key === k)), f.keys[0]);
      const sec = page.locator('.section[data-key="' + f.keys[0] + '"]');
      await expect(sec.locator('.lock-card')).toBeVisible();
      await expect(sec.locator('.lock-card')).toContainText('unlocks once the following are complete');
    }

    // ---- Activities, then every checkpoint
    await page.evaluate(() => Act.solveAll());
    // Composite activities (such as the Mycoses consult) update on a timer.
    await expect.poll(() => page.evaluate(() => MANIFEST.modules.flatMap((m) => m.sections)
      .filter((s) => s.activity && state.activities[s.activity] == null).map((s) => s.activity)),
      { message: 'activities still empty after solveAll' }).toEqual([]);
    expect(await answerAllCheckpoints(page), 'checkpoints with no matching right choice').toEqual([]);

    // ---- Every quiz outside the locked module(s), then the final exam
    const lockedQuizKeys = finals.flatMap((f) => f.quizKeys);
    const quizKeys = await page.evaluate(() => Object.keys(QUIZ_KEY_FOR_SECTION));
    for (const key of quizKeys.filter((k) => !lockedQuizKeys.includes(k))) {
      const r = await submitQuizCorrectly(page, key);
      expect(r, key).toEqual({ questions: r.questions, unmatched: [], graded: true, submitDisabled: true });
      expect(r.questions, key + ' has questions').toBeGreaterThan(0);
    }
    expect(await unfinishedSections(page), 'everything but the final exam is done')
      .toEqual(lockedQuizKeys);

    for (const f of finals) {
      expect(await page.evaluate((fid) => moduleLocked(MODULES.find((m) => m.id === fid)), f.id), f.id + ' unlocks').toBe(false);
      await page.evaluate((k) => goTo(FLOW.findIndex((x) => x.key === k)), f.keys[0]);
      await expect(page.locator('.section[data-key="' + f.keys[0] + '"] .lock-card')).toBeHidden();
      for (const key of f.quizKeys) {
        const r = await submitQuizCorrectly(page, key);
        expect(r, key).toEqual({ questions: r.questions, unmatched: [], graded: true, submitDisabled: true });
      }
    }

    // ---- Exactly 100%, and still 100% after a reload
    expect(await unfinishedSections(page)).toEqual([]);
    await expect(page.locator('#ringPct')).toHaveText('100%');
    expect(await page.evaluate(() => Object.values(state.best).every((s) => s === 100))).toBe(true);
    await page.reload();
    await page.waitForFunction(() => typeof FLOW !== 'undefined' && document.querySelectorAll('#nav > *').length > 0);
    await expect(page.locator('#ringPct')).toHaveText('100%');
    expect(await unfinishedSections(page)).toEqual([]);

    // ---- Unlocked in the hub
    row = await hubExamRow(page, id);
    await expect(row).not.toHaveClass(/locked/);
    await expect(row.locator('input[type=checkbox]')).toBeEnabled();
    expect(await page.evaluate((id) => unlockStatus(id), id)).toEqual({ unlocked: true, reason: 'complete', pct: 100 });
    expect(problems.list()).toEqual([]);
  });
}
