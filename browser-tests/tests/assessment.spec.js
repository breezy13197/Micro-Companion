const { test, expect } = require('@playwright/test');
const { watchProblems } = require('./helpers');

/* One quiz, followed in depth through its whole life: an unfinished attempt
   that survives a reload, grading that is recorded exactly once, a retake
   that starts fresh, and the adaptive review queue over several (pretend)
   days. Bacteria I's Module 1 quiz stands in for every quiz, because they
   all run on the same code in shared/engine.js.

   The browser's clock is fixed to a known date so the spaced rechecks
   (2 days, then 7 days, RECHECK_DAYS in engine.js) can be tested without
   waiting. See the checklist in docs/companion-architecture.md section 12. */

const COMPANION = 'bacteria1';
const QUIZ_SECTION = 'm1quiz';
const QUIZ = 'm1';
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date('2026-03-02T15:00:00Z').getTime();

/* Sets the pretend time, then (re)opens the quiz page so it reads that time. */
async function openQuizAt(page, time) {
  await page.clock.setFixedTime(time);
  await page.goto('/' + COMPANION + '.html?s=' + QUIZ_SECTION);
  await page.waitForFunction(() => typeof FLOW !== 'undefined' && document.querySelector('.section.active .quiz-body .q'));
  expect(await page.evaluate(() => Date.now())).toBe(time);
}

/* Reads the quiz exactly as it is drawn: for each question, its bank id and
   concept, the choices in the order shown, which shown choice is right, and
   which one (if any) is selected. */
const readQuiz = (page) => page.evaluate(() => {
  const sec = document.querySelector('.section.active');
  const norm = (t) => String(t).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return [...sec.querySelectorAll('.quiz-body .q')].map((wrap) => {
    const q = POOL.find((x) => x.stem === wrap.querySelector('.q-stem').innerHTML);
    const shown = [...wrap.querySelectorAll('.choice')].map((b) => norm(b.textContent.replace(/^[A-Z]/, '')));
    return {
      id: q.id, area: q.area, shown,
      right: shown.indexOf(norm(q.options[q.answer])),
      picked: [...wrap.querySelectorAll('.choice')].findIndex((b) => b.getAttribute('aria-pressed') === 'true')
    };
  });
});

/* Clicks one shown choice of question i. */
const pick = (page, i, pos) =>
  page.locator('.section.active .quiz-body .q').nth(i).locator('.choice').nth(pos).click();

/* Answers every question right, except those whose concept is in `missAreas`. */
async function answerAll(page, quiz, missAreas = [], from = 0) {
  for (let i = from; i < quiz.length; i++) {
    const q = quiz[i];
    await pick(page, i, missAreas.includes(q.area) ? (q.right + 1) % q.shown.length : q.right);
  }
}

const submit = (page) => page.locator('.section.active .q-submit').click();
const reviewPanel = (page) => page.locator('.section.active .review-panel');
const strip = (page) => page.locator('.section.active .q-status');

/* Presses "Start over" until the new set of questions passes `wanted`
   (a test of the concepts asked, written as a string so it can run inside
   the page). The real button is clicked; the loop runs inside the page so
   it takes milliseconds.
   A module quiz now asks about every concept in the module, so a set that
   leaves out concept B never turns up by chance. When the test needs one
   (wantB === false: "B was not reassessed"), the draw is wrapped for this
   one retake to leave B's questions out, then put back. */
async function retakeUntil(page, A, B, wantB) {
  const ok = await page.evaluate(({ A, B, wantB }) => {
    const btn = document.querySelector('.section.active .q-retake');
    const real = window.buildSet;
    if (wantB === false) window.buildSet = (id) => real(id).filter((q) => q.area !== B);
    const asked = () => [...document.querySelectorAll('.section.active .quiz-body .q')]
      .map((w) => POOL.find((x) => x.stem === w.querySelector('.q-stem').innerHTML).area);
    try {
      for (let tries = 0; tries < 500; tries++) {
        btn.click();
        const a = asked();
        if (a.includes(A) && (wantB === null || a.includes(B) === wantB)) return true;
      }
      return false;
    } finally { window.buildSet = real; }
  }, { A, B: B || null, wantB: wantB === undefined ? null : wantB });
  expect(ok, 'a retake with the wanted concepts turned up').toBe(true);
  return readQuiz(page);
}

/* Clicks the right choice of every question (or a wrong one for concepts in
   `missAreas`), all in one go inside the page. */
const answerAllFast = (page, quiz, missAreas = []) => page.evaluate(({ quiz, missAreas }) => {
  const qs = document.querySelectorAll('.section.active .quiz-body .q');
  quiz.forEach((q, i) => {
    const pos = missAreas.includes(q.area) ? (q.right + 1) % q.shown.length : q.right;
    qs[i].querySelectorAll('.choice')[pos].click();
  });
}, { quiz, missAreas });

const saved = (page) => page.evaluate((quiz) => ({
  best: state.best[quiz], lastScore: state.lastScore[quiz],
  areaStats: JSON.parse(JSON.stringify(state.areaStats)),
  seenQ: JSON.parse(JSON.stringify(state.seenQ)),
  recorded: Object.keys(state.recorded),
  attempt: state.attempts[quiz] ? state.attempts[quiz].id : null,
  pending: JSON.parse(JSON.stringify(state.pending)),
  spaced: JSON.parse(JSON.stringify(state.spaced)),
  mastered: Object.keys(state.mastered)
}), QUIZ);

test.describe('a quiz from first answer to mastered concept', () => {

  test('an unfinished attempt resumes, grading counts once, and a retake starts fresh', async ({ page }) => {
    const problems = watchProblems(page);
    await openQuizAt(page, T0);
    const quiz = await readQuiz(page);
    expect(quiz.length).toBe(8);
    expect(quiz.every((q) => q.right >= 0 && q.picked === -1)).toBe(true);
    const missArea = quiz[0].area;

    // ---- Answer half, reload, and get the same attempt back
    await answerAll(page, quiz.slice(0, 4), [missArea]);
    const half = await readQuiz(page);
    const attemptId = (await saved(page)).attempt;
    expect(attemptId).toBeTruthy();
    await page.reload();
    await page.waitForFunction(() => typeof FLOW !== 'undefined' && document.querySelector('.section.active .quiz-body .q'));
    await expect(page.locator('.section.active .q-warn')).toHaveText('Restored your unfinished attempt.');
    // Same questions, same order, same choice order, same selections.
    expect(await readQuiz(page)).toEqual(half);
    expect((await saved(page)).attempt).toBe(attemptId);
    expect(half.slice(0, 4).every((q) => q.picked >= 0)).toBe(true);
    expect(half.slice(4).every((q) => q.picked === -1)).toBe(true);

    // ---- Finish and submit
    await answerAll(page, quiz, [missArea], 4);
    await submit(page);
    const result = page.locator('.section.active .q-result');
    await expect(result).toBeVisible();
    const missed = quiz.filter((q) => q.area === missArea).length;
    await expect(result).toContainText((quiz.length - missed) + ' of ' + quiz.length + ' correct');
    const afterGrade = await saved(page);
    expect(afterGrade.recorded).toEqual([attemptId]);
    expect(afterGrade.attempt, 'the finished attempt is no longer kept for resuming').toBe(null);
    expect(afterGrade.best).toBe(Math.round((quiz.length - missed) / quiz.length * 100));
    expect(Object.keys(afterGrade.pending)).toEqual([missArea]);
    quiz.forEach((q) => expect(afterGrade.seenQ[q.id]).toBe(1));

    // ---- A second Submit (re-enabled, as a stray double click might) changes nothing
    await expect(page.locator('.section.active .q-submit')).toBeDisabled();
    await page.evaluate(() => {
      const b = document.querySelector('.section.active .q-submit');
      b.disabled = false; b.click(); b.disabled = false; b.click();
    });
    expect(await saved(page)).toEqual(afterGrade);
    const flagCounts = await page.locator('.section.active .quiz-body .q').evaluateAll((qs) => qs.map((q) => q.querySelectorAll('.flag-btn').length));
    expect(flagCounts).toEqual(quiz.map(() => 1));

    // ---- A graded attempt is not restored after a reload
    await page.reload();
    await page.waitForFunction(() => typeof FLOW !== 'undefined' && document.querySelector('.section.active .quiz-body .q'));
    await expect(page.locator('.section.active .q-warn')).not.toHaveText(/Restored/);
    expect((await readQuiz(page)).every((q) => q.picked === -1)).toBe(true);
    const reopened = await saved(page);
    expect(reopened.attempt).not.toBe(attemptId);
    expect(reopened.recorded).toEqual([attemptId]);
    // The concept that was missed is still waiting for review.
    await expect(reviewPanel(page)).toContainText('Review next: 1 concept');
    await expect(reviewPanel(page)).toContainText(missArea);

    // ---- Start over: a new attempt with nothing selected and Submit ready
    await page.locator('.section.active .q-retake').click();
    const fresh = await readQuiz(page);
    expect(fresh.every((q) => q.picked === -1)).toBe(true);
    await expect(page.locator('.section.active .q-submit')).toBeEnabled();
    await expect(page.locator('.section.active .q-result')).toBeHidden();
    const retake = await saved(page);
    expect([attemptId, reopened.attempt]).not.toContain(retake.attempt);
    expect(retake.areaStats).toEqual(afterGrade.areaStats);
    expect(problems.list()).toEqual([]);
  });

  test('adaptive review: an untested concept stays pending, a fixed one returns when its recheck is due', async ({ page }) => {
    const problems = watchProblems(page);

    // ---- Day 0: miss two concepts, A and B
    await openQuizAt(page, T0);
    let quiz = await readQuiz(page);
    const areas = [...new Set(quiz.map((q) => q.area))];
    expect(areas.length, 'the quiz covers at least two concepts').toBeGreaterThanOrEqual(2);
    const [A, B] = areas;
    await answerAllFast(page, quiz, [A, B]);
    await submit(page);
    await expect(reviewPanel(page)).toContainText('Review next: 2 concepts');
    await expect(reviewPanel(page).locator('.review-row', { hasText: A })).toContainText('Newly missed');
    await expect(reviewPanel(page).locator('.review-row', { hasText: B })).toContainText('Newly missed');

    // ---- Still day 0: a retake that asks about A but NOT about B, all right
    quiz = await retakeUntil(page, A, B, false);
    await answerAllFast(page, quiz);
    await submit(page);
    let s = await saved(page);
    expect(Object.keys(s.pending), 'B was not asked, so it stays on the list').toEqual([B]);
    expect(s.spaced[A]).toEqual({ step: 0, due: T0 + 2 * DAY });
    expect(s.mastered, 'fixing a concept once is not mastery').toEqual([]);
    await expect(reviewPanel(page)).toContainText('1 concept improved; 1 not yet reassessed');
    await expect(reviewPanel(page)).toContainText('Review next: 1 concept');
    await expect(reviewPanel(page).locator('.review-row', { hasText: B })).toContainText('Not yet reassessed');
    await expect(reviewPanel(page).locator('.review-row', { hasText: A })).toHaveCount(0);
    await expect(reviewPanel(page)).not.toContainText('Nothing is waiting for review');

    // ---- Day 1: A's recheck is not due yet, B still waits
    await openQuizAt(page, T0 + 1 * DAY);
    await expect(strip(page)).toContainText('Review pending1 concept');
    await expect(strip(page)).not.toContainText('recheck due');
    await expect(reviewPanel(page).locator('.review-row', { hasText: A })).toHaveCount(0);
    await expect(reviewPanel(page).locator('.review-row', { hasText: B })).toContainText('Not yet reassessed');

    // ---- Day 2 (plus a minute): A comes back as a due recheck
    const day2 = T0 + 2 * DAY + 60 * 1000;
    await openQuizAt(page, day2);
    await expect(strip(page)).toContainText('2 concepts (1 recheck due)');
    await expect(reviewPanel(page).locator('.review-row', { hasText: A })).toContainText('Recheck due');
    await expect(reviewPanel(page).locator('.review-row', { hasText: B })).toContainText('Not yet reassessed');

    // Pass A's recheck: the next one is 7 days out.
    quiz = await retakeUntil(page, A);
    const bAsked = quiz.some((q) => q.area === B);
    await answerAllFast(page, quiz);
    await submit(page);
    s = await saved(page);
    expect(s.spaced[A]).toEqual({ step: 1, due: day2 + 7 * DAY });
    expect(Object.keys(s.pending)).toEqual(bAsked ? [] : [B]);

    // ---- Day 9 (plus a minute): pass the last recheck, and A is mastered
    const day9 = day2 + 7 * DAY + 60 * 1000;
    await openQuizAt(page, day9);
    await expect(reviewPanel(page).locator('.review-row', { hasText: A })).toContainText('Recheck due');
    quiz = await retakeUntil(page, A);
    await answerAllFast(page, quiz);
    await submit(page);
    s = await saved(page);
    expect(s.mastered).toContain(A);
    expect(s.spaced[A]).toBeUndefined();

    // ---- Missing a mastered concept puts it straight back on the list
    quiz = await retakeUntil(page, A);
    await answerAllFast(page, quiz, [A]);
    await submit(page);
    s = await saved(page);
    expect(s.mastered).not.toContain(A);
    expect(s.pending[A].status).toBe('retry');
    await expect(reviewPanel(page).locator('.review-row', { hasText: A })).toContainText('Slipped back');
    expect(problems.list()).toEqual([]);
  });
});
