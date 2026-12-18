const { test, expect } = require('@playwright/test');
const { watchProblems } = require('./helpers');

/* A question left blank in a hub exam (skipped, or not reached before the
   timer ran out) still scores zero, but it is not evidence that the
   student misunderstands that concept. Before this, every blank counted as
   a miss: it marked its area weak for the adaptive review, sent the student
   to review links, and counted the question as "seen" so it came up less. */

/* Starts a 5-question hub exam and returns, for each question, its area
   key and its right and wrong choice numbers. */
async function startHubExam(page, timed) {
  await page.goto('/index.html');
  await page.evaluate(t => { localStorage.clear(); H = blankHub(); EXAMSETUP.topics = ['hub']; EXAMSETUP.count = 5;
    EXAMSETUP.timed = t; EXAMSETUP.minutes = 10; setView('exam'); }, timed);
  await page.getByRole('button', { name: 'Start exam' }).click();
  await expect.poll(() => page.evaluate(() => EXAM.live)).toBe(true);
  return page.evaluate(() => EXAM.items.map(it => ({ id: it.q.id, key: areaKey(it.topic, it.q.area || 'General'),
    right: it.q.answer, wrong: (it.q.answer + 1) % it.q.options.length })));
}
/* Answer evidence for each area, as the adaptive review sees it. */
const evidence = page => page.evaluate(() => {
  const W = weaknessMap(), out = {};
  Object.keys(W).forEach(k => { if (W[k].asked) out[k] = { asked: W[k].asked, right: W[k].right }; });
  return out;
});
/* The evidence expected when only the questions at `answered` were
   answered, of which those at `right` were answered correctly. */
function expectedEvidence(qs, answered, right) {
  const out = {};
  answered.forEach(i => {
    const e = out[qs[i].key] || (out[qs[i].key] = { asked: 0, right: 0 });
    e.asked++;
    if (right.includes(i)) e.right++;
  });
  return out;
}

test.describe('questions left blank in a hub exam', () => {

  test('time runs out with one answer: the blanks score zero but are not counted as misses', async ({ page }) => {
    const problems = watchProblems(page);
    const qs = await startHubExam(page, true);
    // Answer only the first question, wrongly, then let the clock run out.
    await page.evaluate(w => { EXAM.picks[0] = w; EXAM.endsAt = Date.now() - 1; }, qs[0].wrong);
    await expect.poll(() => page.evaluate(() => H.history.length)).toBe(1);

    const a = await page.evaluate(() => H.history[0]);
    expect(a.pct).toBe(0);
    expect(a.correct).toBe(0);
    expect(a.total).toBe(5);
    expect(a.unanswered).toBe(4);
    expect(a.timedOut).toBe(true);

    // Only the one answered question counts as seen, and as evidence.
    expect(await page.evaluate(() => Object.keys(H.seen))).toEqual([qs[0].id]);
    const ev = await evidence(page);
    expect(ev).toEqual({ [qs[0].key]: { asked: 1, right: 0 } });

    // The results say what happened, in words.
    await expect(page.locator('#main .outcome')).toHaveText('1 answered incorrectly · 4 not answered before time ran out.');
    await expect(page.locator('#main .rev .chip', { hasText: 'Not answered (time ran out)' })).toHaveCount(4);
    await expect(page.locator('#main .rev .chip', { hasText: /^Missed$/ })).toHaveCount(1);
    // An area where nothing was answered is not called "Needs review".
    const blankOnly = qs.slice(1).map(q => q.key).filter(k => k !== qs[0].key);
    if (blankOnly.length) await expect(page.locator('#main .bdstate', { hasText: /^Not answered/ }).first()).toBeVisible();
    // The only area sent back for review is the one answered wrongly.
    await expect(page.getByRole('button', { name: /Practice what you missed \(1 areas?\)/ })).toBeVisible();
    expect(problems.list()).toEqual([]);
  });

  test('skipped questions are listed as skipped, and can be practiced on their own', async ({ page }) => {
    const problems = watchProblems(page);
    const qs = await startHubExam(page, false);
    await page.evaluate(([r, w]) => { EXAM.picks[0] = r; EXAM.picks[1] = w; persistExam(); }, [qs[0].right, qs[1].wrong]);
    page.once('dialog', d => d.accept()); // "3 questions are still unanswered. Submit anyway?"
    await page.evaluate(() => gradeExam(false));

    const a = await page.evaluate(() => H.history[0]);
    expect([a.correct, a.total, a.unanswered, a.timedOut]).toEqual([1, 5, 3, false]);
    expect(await page.evaluate(() => Object.keys(H.seen).sort())).toEqual([qs[0].id, qs[1].id].sort());
    // Evidence comes from the two answered questions only (one right, one wrong).
    expect(await evidence(page)).toEqual(expectedEvidence(qs, [0, 1], [0]));
    await expect(page.locator('#main .outcome')).toHaveText('1 answered incorrectly · 3 skipped.');
    await expect(page.locator('#main .rev .chip', { hasText: /^Skipped$/ })).toHaveCount(3);
    await expect(page.locator('#main .rev .ra.no', { hasText: 'You did not answer this one.' })).toHaveCount(3);

    // "Try the 3 questions you didn't answer" starts a round of just those.
    await page.getByRole('button', { name: "Try the 3 questions you didn't answer" }).click();
    await expect.poll(() => page.evaluate(() => EXAM.live && EXAM.mode)).toBe('unanswered');
    expect((await page.evaluate(() => EXAM.items.map(x => x.q.id))).sort()).toEqual(qs.slice(2).map(q => q.id).sort());
    await expect(page.locator('#main .et').first()).toHaveText('Unanswered questions');
    // It is saved and resumable like any other round.
    expect(await page.evaluate(() => H.attempt && H.attempt.mode)).toBe('unanswered');
    expect(await page.evaluate(() => loadSavedExam() !== null)).toBe(true);
    expect(problems.list()).toEqual([]);
  });

  test('a past attempt reopened from History shows skips and does not count them as misses', async ({ page }) => {
    const problems = watchProblems(page);
    const qs = await startHubExam(page, false);
    await page.evaluate(w => { EXAM.picks[0] = w; persistExam(); }, qs[0].wrong);
    page.once('dialog', d => d.accept());
    await page.evaluate(() => gradeExam(false));
    await page.evaluate(() => { openAttempt(H.history[0]); });
    await expect(page.locator('#main .outcome')).toHaveText('1 answered incorrectly · 4 skipped.');
    await expect(page.locator('#main .rev .chip', { hasText: /^Skipped$/ })).toHaveCount(4);
    expect(problems.list()).toEqual([]);
  });

  test('history saved before this change is read the same way', async ({ page }) => {
    // An older entry: byArea with no "skipped", but every pick kept in items.
    const qs = await startHubExam(page, false);
    await page.evaluate(() => { EXAM.stop(); H.attempt = null; });
    await page.evaluate(({ qs }) => {
      const byArea = {};
      qs.forEach((q, i) => { const b = byArea[q.key] || (byArea[q.key] = { got: 0, total: 0 }); b.total++; });
      H.history = [{ ts: Date.now(), mode: 'normal', pct: 0, correct: 0, total: qs.length, topics: ['hub'], byArea,
        items: qs.map((q, i) => ({ id: q.id, topic: 'hub', pick: i === 0 ? q.wrong : null, flag: 0 })) }];
      saveHub();
    }, { qs });
    expect(await evidence(page)).toEqual({ [qs[0].key]: { asked: 1, right: 0 } });
    // An entry with no items at all has nothing to go on, so it counts as before.
    await page.evaluate(() => { delete H.history[0].items; });
    const total = (await evidence(page));
    expect(Object.values(total).reduce((s, e) => s + e.asked, 0)).toBe(qs.length);
  });
});
