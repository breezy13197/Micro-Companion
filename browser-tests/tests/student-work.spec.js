const { test, expect } = require('@playwright/test');
const path = require('path');
const fs = require('fs');
const { COMPANIONS, watchProblems, openCompanion } = require('./helpers');

/* Checks that a student never silently loses work or credit, and that a
   module quiz keeps its "drawn from every concept" promise. Each test here
   matches one fix; the comment above it says what used to go wrong. */

/* Starts a 5-question hub exam, answers the first question, then leaves
   it unfinished (as a student does by opening another page). */
async function leaveUnfinishedExam(page) {
  await page.goto('/index.html');
  await page.evaluate(() => { EXAMSETUP.topics = ['hub']; EXAMSETUP.count = 5; EXAMSETUP.timed = false; setView('exam'); });
  await page.getByRole('button', { name: 'Start exam' }).click();
  await expect.poll(() => page.evaluate(() => EXAM.live)).toBe(true);
  await page.evaluate(() => { EXAM.picks[0] = 0; persistExam(); EXAM.stop(); setView('exam'); });
  return page.evaluate(() => JSON.parse(JSON.stringify(H.attempt)));
}

test.describe('an unfinished hub exam is never silently replaced', () => {

  // Before: pressing Start exam (or practicing flagged questions) while an
  // exam was saved overwrote it without a word.
  test('Cancel and Esc leave the saved exam exactly as it was', async ({ page }) => {
    const problems = watchProblems(page);
    const saved = await leaveUnfinishedExam(page);

    // Opened from the keyboard: that is whose focus must come back. (Safari
    // does not focus a button that is clicked with the mouse, so a mouse
    // click leaves nothing to return focus to.)
    await page.getByRole('button', { name: 'Start exam' }).focus();
    await page.keyboard.press('Enter');
    const dlg = page.getByRole('dialog', { name: 'You have an unfinished exam' });
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText('1 of 5 answered');
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await expect(dlg).toHaveCount(0);
    expect(await page.evaluate(() => JSON.parse(JSON.stringify(H.attempt)))).toEqual(saved);
    expect(await page.evaluate(() => EXAM.live)).toBe(false);
    // Keyboard focus goes back to the button that opened the dialog.
    await expect(page.getByRole('button', { name: 'Start exam' })).toBeFocused();

    await page.getByRole('button', { name: 'Start exam' }).click();
    await expect(dlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    expect(await page.evaluate(() => JSON.parse(JSON.stringify(H.attempt)))).toEqual(saved);

    // The flagged-question path is guarded the same way.
    await page.evaluate(id => startFlaggedPractice([{ id: id, topic: 'hub' }]), saved.items[1].id);
    await expect(dlg).toBeVisible();
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    expect(await page.evaluate(() => JSON.parse(JSON.stringify(H.attempt)))).toEqual(saved);
    expect(problems.list()).toEqual([]);
  });

  test('Resume continues the saved exam with its answer', async ({ page }) => {
    const saved = await leaveUnfinishedExam(page);
    await page.getByRole('button', { name: 'Start exam' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Resume unfinished exam' }).click();
    await expect.poll(() => page.evaluate(() => EXAM.live)).toBe(true);
    expect(await page.evaluate(() => EXAM.items.map(x => x.q.id))).toEqual(saved.items.map(x => x.id));
    expect(await page.evaluate(() => EXAM.picks[0])).toBe(0);
  });

  test('Discard replaces the saved exam only when chosen', async ({ page }) => {
    const saved = await leaveUnfinishedExam(page);
    await page.evaluate(id => startFlaggedPractice([{ id: id, topic: 'hub' }]), saved.items[1].id);
    await page.getByRole('dialog').getByRole('button', { name: 'Discard it and start new' }).click();
    await expect.poll(() => page.evaluate(() => EXAM.live && EXAM.mode)).toBe('flagged');
    const now = await page.evaluate(() => JSON.parse(JSON.stringify(H.attempt)));
    expect(now.mode).toBe('flagged');
    expect(now.items.map(x => x.id)).toEqual([saved.items[1].id]);
  });

  test('with nothing saved, Start exam begins at once', async ({ page }) => {
    await page.goto('/index.html');
    await page.evaluate(() => { EXAMSETUP.topics = ['hub']; EXAMSETUP.count = 5; setView('exam'); });
    await page.getByRole('button', { name: 'Start exam' }).click();
    await expect.poll(() => page.evaluate(() => EXAM.live)).toBe(true);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('practicing an activity again keeps its credit', () => {
  // Before: "Try again" (and "Start over" on hand-built activities) erased
  // the saved result, so the section dropped back to incomplete and could
  // re-lock later sections until the student checked a new attempt.
  for (const id of COMPANIONS) {
    test(id + ': every reset button leaves finished activities finished', async ({ page }) => {
      const problems = watchProblems(page);
      page.on('dialog', d => d.accept());
      await openCompanion(page, id);
      await page.evaluate(() => Act.solveAll());
      const required = await page.evaluate(() =>
        Object.keys(SECTION_REQ).map(k => SECTION_REQ[k].activity).filter(Boolean));
      const before = await page.evaluate(names => names.filter(n => state.activities[n] != null), required);
      expect(before.length).toBe(required.length);
      const incomplete = () => page.evaluate(() => Object.keys(SECTION_REQ).filter(k => !sectionComplete(k)));
      const incompleteBefore = await incomplete();

      const clicked = await page.evaluate(() => {
        const label = /^(Try again|Start over|Start this case over|Restart|Reset)\b/i;
        const btns = [...document.querySelectorAll('#main button, main button, button')]
          .filter(b => label.test(b.textContent.trim()) && !b.closest('.quiz, [data-quiz]'));
        btns.forEach(b => b.click());
        return btns.length;
      });
      expect(clicked).toBeGreaterThan(0);
      await page.waitForTimeout(500); // let any timer-based checks run

      const lost = await page.evaluate(names => names.filter(n => state.activities[n] == null), required);
      expect(lost).toEqual([]);
      expect(await incomplete()).toEqual(incompleteBefore);

      // And after a reload.
      await openCompanion(page, id);
      expect(await page.evaluate(names => names.filter(n => state.activities[n] == null), required)).toEqual([]);
      expect(await incomplete()).toEqual(incompleteBefore);
      expect(problems.list()).toEqual([]);
    });
  }
});

test.describe('module quizzes cover every concept area', () => {
  // Before: an 8-question quiz was a plain random draw, so in a module
  // with six areas most quizzes skipped at least one, despite the page
  // promising "questions drawn from every concept in this module".
  for (const id of COMPANIONS) {
    test(id + ': 200 draws per module all cover every area they can', async ({ page }) => {
      await openCompanion(page, id);
      const bad = await page.evaluate(() => {
        const out = [];
        const n = (typeof MODULE_QUIZ_SIZE !== 'undefined') ? MODULE_QUIZ_SIZE : 8;
        const mods = [...new Set(POOL.map(q => q.m))].filter(m => m !== 'final');
        mods.forEach(m => {
          const pool = POOL.filter(q => q.m === m);
          const areas = new Set(pool.map(q => q.area || ''));
          const size = Math.min(n, pool.length);
          for (let i = 0; i < 200; i++) {
            const set = buildSet(m);
            const ids = set.map(q => q.id);
            const got = new Set(set.map(q => q.area || ''));
            if (set.length !== size) out.push(m + ': size ' + set.length + ' not ' + size);
            if (new Set(ids).size !== ids.length) out.push(m + ': repeated question');
            if (set.some(q => q.m !== m)) out.push(m + ': question from another module');
            if (got.size !== Math.min(areas.size, size)) out.push(m + ': covered ' + got.size + ' of ' + areas.size + ' areas');
            // No area gets a third question before every area has a second, and so on.
            const counts = {};
            set.forEach(q => { const a = q.area || ''; counts[a] = (counts[a] || 0) + 1; });
            const avail = {};
            pool.forEach(q => { const a = q.area || ''; avail[a] = (avail[a] || 0) + 1; });
            const max = Math.max(...Object.values(counts));
            [...areas].forEach(a => {
              if ((counts[a] || 0) < max - 1 && (counts[a] || 0) < avail[a]) out.push(m + ': uneven spread');
            });
            if (out.length) break;
          }
        });
        return out;
      });
      expect(bad).toEqual([]);
    });
  }
});

test.describe('BankBridge answer key', () => {
  // Before: removing the correct choice quietly marked choice A correct,
  // and the file could be saved with that wrong key.
  test('removing the correct choice leaves no key and pauses saving', async ({ page, isMobile }) => {
    // BankBridge is the instructor's desktop authoring tool. On a phone-sized
    // screen its editor fields overlap the Remove buttons (a layout issue
    // that predates this test), so this runs in the three desktop browsers.
    test.skip(isMobile, 'BankBridge is a desktop tool');
    const problems = watchProblems(page);
    await page.goto('/tools/bankbridge.html');
    const bank = fs.readFileSync(path.resolve(__dirname, '..', '..', 'banks', 'bacteria1.js'), 'utf8');
    await page.locator('#file').setInputFiles({ name: 'bacteria1.js', mimeType: 'text/javascript', buffer: Buffer.from(bank) });
    await expect.poll(() => page.evaluate(() => S.pool.length)).toBeGreaterThan(0);

    // Pick a question with 4+ choices, so removing one still leaves 3.
    const idx = await page.evaluate(() => S.pool.findIndex(q => q.options.length >= 4));
    await page.evaluate(i => { S.sel.pool = i; setView('pool'); }, idx);
    const keyRow = page.locator('#editor .opt-row').filter({ has: page.locator('button.mark.on') });
    await keyRow.getByRole('button', { name: 'Remove' }).click();
    expect(await page.evaluate(i => S.pool[i].answer, idx)).toBe(-1);
    await expect(page.locator('#editor button.mark.on')).toHaveCount(0);

    await page.evaluate(() => setView('save'));
    await expect(page.locator('#panel')).toContainText('Saving is paused');
    await expect(page.getByRole('button', { name: /^Download / })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Copy the file text instead' })).toBeDisabled();

    // Marking a new key on purpose lets the file save again.
    await page.evaluate(i => { S.sel.pool = i; setView('pool'); }, idx);
    await page.locator('#editor button.mark').first().click();
    await page.evaluate(() => setView('save'));
    await expect(page.locator('#panel')).not.toContainText('Saving is paused');
    await expect(page.getByRole('button', { name: /^Download / })).toBeEnabled();

    // Removing a choice that is not the key just shifts the key.
    await page.evaluate(i => { S.pool[i].answer = 2; S.sel.pool = i; setView('pool'); }, idx);
    const kept = await page.evaluate(i => S.pool[i].options[2], idx);
    await page.locator('#editor .opt-row').first().getByRole('button', { name: 'Remove' }).click();
    expect(await page.evaluate(i => S.pool[i].options[S.pool[i].answer], idx)).toBe(kept);
    expect(problems.list()).toEqual([]);
  });
});
