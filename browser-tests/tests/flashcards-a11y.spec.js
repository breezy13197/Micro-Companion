const { test, expect } = require('@playwright/test');
const { watchProblems, openCompanion } = require('./helpers');

/* Flashcards for people who cannot see the flip.
   Before this, a screen reader read the term AND the answer together
   before the card was flipped, the card's name never changed
   ("Flashcard. Press Enter to flip."), nothing was said after a flip or a
   move to the next card, and in the hub every Next or "I know this one"
   dropped the keyboard back at the top of the page.

   The rules checked here:
   - the answer is not in the accessibility tree until it is revealed;
   - Enter or Space reveals it once, and the reveal is announced;
   - moving to another card hides its answer, announces the new position
     once, and leaves the keyboard on the button that was pressed;
   - a student's own card text is still shown as plain text. */

/* What a screen reader can reach inside the card area. */
const tree = loc => loc.ariaSnapshot();
/* The live region's words once its short delay has passed. */
const said = (page, id) => expect.poll(() => page.locator('#' + id).textContent());

test.describe('companion flashcards without seeing the flip', () => {
  async function openDeck(page) {
    await openCompanion(page, 'bacteria1');
    await page.evaluate(() => goTo(FLOW.findIndex(f => f.key === 'flashcards')));
    await expect(page.locator('#fcFront')).not.toBeEmpty();
    return page.evaluate(() => CARDS.map(c => ({ t: c.t, d: c.d })));
  }

  test('the answer stays hidden until revealed, and each reveal is announced once', async ({ page }) => {
    const problems = watchProblems(page);
    const cards = await openDeck(page);
    const card = page.locator('#fcCard');
    const stage = page.locator('.fc-stage');

    await expect(card).toHaveAccessibleName(cards[0].t + '. Press Enter to show the answer.');
    expect(await tree(stage)).not.toContain(cards[0].d);

    await card.focus();
    await page.keyboard.press('Space');
    await expect(card).toHaveClass(/flipped/);
    await expect(card).toHaveAccessibleName('Answer: ' + cards[0].d + '. Press Enter to show the term again.');
    await said(page, 'fcLive').toBe('Answer: ' + cards[0].d);
    expect(await tree(stage)).not.toContain(cards[0].t + '.');

    // Holding the key down repeats it; that must not flip the card back and forth.
    await card.dispatchEvent('keydown', { key: 'Enter', repeat: true });
    await expect(card).toHaveClass(/flipped/);

    await page.keyboard.press('Enter');
    await expect(card).not.toHaveClass(/flipped/);
    await said(page, 'fcLive').toBe('Term: ' + cards[0].t);
    expect(problems.list()).toEqual([]);
  });

  test('Next and Previous hide the answer, announce the position, and keep the keyboard there', async ({ page }) => {
    const problems = watchProblems(page);
    const cards = await openDeck(page);
    const card = page.locator('#fcCard');
    await card.click();
    await expect(card).toHaveClass(/flipped/);

    await page.locator('#fcNext').focus();
    await page.keyboard.press('Enter');
    await expect(card).not.toHaveClass(/flipped/);
    await expect(page.locator('#fcNext')).toBeFocused();
    await said(page, 'fcLive').toBe('Card 2 of ' + cards.length + ': ' + cards[1].t);
    await expect(card).toHaveAccessibleName(cards[1].t + '. Press Enter to show the answer.');
    expect(await tree(page.locator('.fc-stage'))).not.toContain(cards[1].d);

    await page.locator('#fcPrev').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#fcPrev')).toBeFocused();
    await said(page, 'fcLive').toBe('Card 1 of ' + cards.length + ': ' + cards[0].t);
    expect(problems.list()).toEqual([]);
  });

  test("a student's own card is named and announced as plain text", async ({ page }) => {
    const problems = watchProblems(page);
    await openDeck(page);
    const front = '<b>Gram</b> stain';
    await page.fill('#mcFront', front);
    await page.fill('#mcBack', 'Line one\nLine two <i>x</i>');
    await page.getByRole('button', { name: 'Add card' }).click();
    await page.getByRole('button', { name: /^My cards/ }).click();
    await said(page, 'fcLive').toBe('Your card 1 of 1: ' + front);

    const card = page.locator('#fcCard');
    await expect(card).toHaveAccessibleName(front + '. Press Enter to show the answer.');
    await expect(page.locator('#fcFront b')).toHaveCount(0);   // still text, never markup
    await card.press('Enter');
    await said(page, 'fcLive').toBe('Answer: Line one\nLine two <i>x</i>');
    await expect(page.locator('#fcBack i')).toHaveCount(0);
    expect(problems.list()).toEqual([]);
  });

  test('the review deck follows the same rules', async ({ page }) => {
    const problems = watchProblems(page);
    await openDeck(page);
    // Put the first concept area that has a related card on the review list.
    const ok = await page.evaluate(() => {
      const idx = cardAreaIndex();
      for (let i = 0; i < CARDS.length; i++) {
        const area = Object.keys(idx[i])[0];
        if (area) { state.pending[area] = { status: 'retry' }; saveState(); return true; }
      }
      return false;
    });
    expect(ok).toBe(true);
    await page.evaluate(() => openReviewDeck());
    const first = await page.evaluate(() => reviewCards()[0].card);
    const card = page.locator('#fcCard');
    await expect(card).toHaveAccessibleName(first.t + '. Press Enter to show the answer.');
    expect(await page.locator('.fc-stage').ariaSnapshot()).not.toContain(first.d);
    await card.press('Enter');
    await said(page, 'fcLive').toBe('Answer: ' + first.d);
    expect(problems.list()).toEqual([]);
  });
});

test.describe('hub flashcards without seeing the flip', () => {
  async function startDeck(page) {
    await page.goto('/index.html');
    await page.evaluate(() => { localStorage.clear(); H = blankHub(); DECK.topics = ['hub']; DECK.running = false; setView('cards'); });
    await page.getByRole('button', { name: 'Start the deck' }).click();
    await expect.poll(() => page.evaluate(() => DECK.running)).toBe(true);
    return page.evaluate(() => DECK.cards.map(x => ({ t: x.card.t, d: x.card.d, id: x.card.id })));
  }

  test('starting the deck puts the keyboard on the card, with the answer hidden', async ({ page }) => {
    const problems = watchProblems(page);
    const cards = await startDeck(page);
    const card = page.locator('.fc');
    await expect(card).toBeFocused();
    await expect(card).toHaveAccessibleName(cards[0].t + '. Press Enter to show the answer.');
    expect(await page.locator('.fcstage').ariaSnapshot()).not.toContain(cards[0].d);

    await page.keyboard.press('Space');
    await expect(card).toHaveClass(/flipped/);
    await expect(card).toHaveAccessibleName('Answer: ' + cards[0].d + '. Press Enter to show the term again.');
    await said(page, 'deckLive').toBe('Answer: ' + cards[0].d);
    expect(problems.list()).toEqual([]);
  });

  for (const [name, key, step] of [['Next →', 'next', 1], ['← Previous', 'prev', -1],
    ['I know this one', 'known', 1], ['Mark for review', 'again', 1]]) {
    test(`"${name}" keeps the keyboard on that button and announces the new card`, async ({ page }) => {
      const problems = watchProblems(page);
      const cards = await startDeck(page);
      await page.keyboard.press('Enter');            // reveal the first answer
      await expect(page.locator('.fc')).toHaveClass(/flipped/);

      await page.getByRole('button', { name, exact: true }).focus();
      await page.keyboard.press('Enter');
      const n = cards.length, i = (step + n) % n;
      await expect(page.locator(`[data-fckey="${key}"]`)).toBeFocused();
      await expect(page.locator('.fc')).not.toHaveClass(/flipped/);
      await expect(page.locator('.fc')).toHaveAccessibleName(cards[i].t + '. Press Enter to show the answer.');
      expect(await page.locator('.fcstage').ariaSnapshot()).not.toContain(cards[i].d);
      await said(page, 'deckLive').toBe('Card ' + (i + 1) + ' of ' + n + ': ' + cards[i].t);
      if (key === 'known') expect(await page.evaluate(id => !!H.cards.known[id], cards[0].id)).toBe(true);
      if (key === 'again') expect(await page.evaluate(id => !!H.cards.again[id], cards[0].id)).toBe(true);
      // Only one live region, however many times the deck is redrawn.
      await expect(page.locator('#deckLive')).toHaveCount(1);
      expect(problems.list()).toEqual([]);
    });
  }
});
