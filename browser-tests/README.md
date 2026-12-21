# Browser testing for the Study Hub

This folder holds an automatic checker. It opens the hub and every companion in several different browsers, clicks through them the way a student would, and tells you if anything breaks.

**Students never need this folder.** It is only for you (or whoever looks after the site). You can delete it from the version you publish and nothing else will change.

---

## Automatic checking on GitHub

The file `.github/workflows/browser-tests.yml` tells GitHub to run these tests by itself every time someone opens or updates a pull request, and again after each merge into `main`. You do not need to do anything for this to work.

**What you will see:** on each pull request, a list of checks appears near the merge button:

- **`Question banks`** runs first and takes about 10 seconds. It reads every question bank, manifest and page (including the hub's own bank, `banks/hub.js`) and checks that they agree with each other. No browser is involved.
- Then one check per browser (`chromium`, `firefox`, `webkit`, `mobile-chrome`, `mobile-safari`). These only start once `Question banks` has passed. **Why:** a broken bank breaks every browser at once, so it is quicker and clearer to hear about it in 10 seconds than to wait for five slow browser runs to fail for the same reason.

A green tick means that check passed. A red cross means something broke; click **Details**. For `Question banks`, the summary page lists each bank with its number of errors and warnings, and problems in questions you changed also appear as notes right next to those lines under **Files changed**. For a browser, open the saved report at the bottom of the run to see which test failed and a screenshot.

**Errors and warnings in the question check:** an *error* is something that is definitely broken (for example a section that asks for a checkpoint that does not exist, two questions with the same id, or an answer number that points at no choice). Any error turns the check red. A *warning* is a wording habit worth a second look (for example a stem that uses "NOT", or the word "always" in a choice). Warnings never turn the check red; they are there so you can decide.

**Which ones matter:** all six. None are treated as optional.

**Why it is needed:** the tests only protect students if they actually get run. Doing it automatically means a change cannot be merged by accident without being checked first.

**One setting you need to change yourself (on GitHub, not in this folder):** to make a red check actually *stop* a merge, go to the repository's **Settings → Branches**, add a rule for `main` (or edit the existing one), tick **Require status checks to pass**, and choose all six: `Question banks`, `chromium`, `firefox`, `webkit`, `mobile-chrome`, `mobile-safari`. Without this, a red check is a warning but GitHub still lets you click Merge. (A check only appears in that list after it has run at least once, so open a pull request first.)

---

## What "browser compatibility testing" means here

Chrome, Firefox and Safari each read the same web page slightly differently. A page can look perfect in one and be broken in another. The checker uses a free tool called **Playwright** to open the pages in all three engines and compare the results.

| Test name in the list | Browser it stands for |
|---|---|
| `chromium` | Google Chrome and Microsoft Edge |
| `firefox` | Mozilla Firefox |
| `webkit` | Apple Safari (on Mac, iPhone and iPad) |
| `mobile-chrome` | Chrome on an Android phone (Pixel 7 screen) |
| `mobile-safari` | Safari on an iPhone 14 |

**Honest limits:** these are the real browser *engines*, but not the exact Chrome/Safari apps students have. Phones are imitated by a small screen and touch settings, not tested on a physical phone. If something matters a lot, still glance at it on a real phone.

---

## One-time setup (about 10 minutes)

### Step 1. Install Node.js

Go to <https://nodejs.org>, download the button marked **LTS**, and install it like any other program.
**What this does:** Playwright is written in a language called JavaScript. Node.js is the free program that lets your computer run it.

### Step 2. Open a terminal inside this folder

- **Windows:** open the `browser-tests` folder in File Explorer, click the address bar, type `cmd`, press Enter.
- **Mac:** right-click the `browser-tests` folder and choose **New Terminal at Folder**.

**What this does:** A terminal is a window where you type instructions. Opening it inside this folder means the instructions run in the right place.

### Step 3. Download the tools

Type this and press Enter:

```
npm install
```

**What this does:** Downloads Playwright into a new `node_modules` folder here. That folder is large and can be ignored; it is not part of your site.

Then type:

```
npm run install-browsers
```

**What this does:** Downloads private copies of Chrome, Firefox and Safari's engine (about 500 MB). They are only used for testing and will not replace the browsers you normally use.

---

## Running the tests

Type any one of these and press Enter. The first is the most thorough.

| Type this | What it does |
|---|---|
| `npm test` | Runs everything in all five browsers (roughly 10 to 20 minutes) |
| `npm run test:chromium` | Chrome/Edge only (fast, about 3 minutes) |
| `npm run test:firefox` | Firefox only |
| `npm run test:webkit` | Safari only |
| `npm run test:mobile` | The two phone setups only |

You do not need to start a web server yourself. The checker starts a tiny one, runs the tests, and stops it.

### Checking the questions only (a few seconds, no browser)

After editing questions, these two give an answer almost at once:

| Type this | What it does |
|---|---|
| `npm run check-banks` | Checks every companion's bank, manifest and page, plus the hub's bank, against each other. Lists errors (must fix) and warnings (have a look), each with the file and line number. |
| `npm run test:unit` | Runs the quick tests that do not need a browser: it breaks a copy of the files on purpose to make sure the checker catches each kind of mistake, and it checks that a failed restore puts back everything it had already changed. |

**Why both:** `check-banks` checks *your questions*. `test:unit` checks *the checkers themselves*, so you only need it if you change the checker or `shared/storage-core.js`. GitHub runs both on every pull request anyway.

To check a single companion while you work on it, from the main folder (not this one) type `node .claude/skills/new-companion/scripts/check-companion.js mycoses` (or `hub` for the hub's own bank).

### Sharing the results (small file)

Every run also saves a short text file, `failures-summary.txt`, in this folder. It lists only what failed, in which browser, and why, and is usually a few kilobytes. Send that file (or paste its contents) when asking for help. Please do not zip the `playwright-report` or `test-results` folders: they hold screenshots and recordings and can be tens of megabytes.

### Reading the results

Each test prints a line with a tick (passed) or a cross (failed). At the end you get totals such as `223 passed, 19 failed`.

For the full picture type:

```
npm run report
```

**What this does:** Opens a web page listing every test. Clicking a failed one shows a **screenshot of the page at the moment it failed** and a step-by-step recording, which is usually enough to see what went wrong.

---

## What is checked

- **Every page loads with no errors.** No missing files, no red error messages hidden in the browser.
- **Every section of every companion opens**, and only one shows at a time.
- **Checkpoint questions:** a right answer locks, and is still remembered after the page is reloaded.
- **Flashcards actually flip** to show the answer, by click and by keyboard. (Safari has a history of getting this wrong.)
- **Hands-on activities** can all be completed, and their results survive a reload.
- **Quizzes** show up and refuse to be submitted empty.
- **Every companion can be finished to exactly 100%** (Chrome only, about a second per companion). The test checks the final exam is locked first, then answers every checkpoint, does every activity and submits every quiz with the right answers, and checks the final exam unlocks, the ring reads 100% (also after a reload), and the hub unlocks that companion's questions for hub exams.
- **One quiz, start to finish** (`assessment.spec.js`): an unfinished quiz comes back after a reload with the same questions, choice order and selections; pressing Submit twice only counts once; a retake starts fresh. The browser's clock is set to a fixed date so the review list can be followed over several pretend days: a concept that was not asked stays on the list, a fixed concept comes back for its recheck after 2 days and again after 7, then counts as mastered, and missing it again puts it straight back.
- **A student never silently loses work or credit** (`student-work.spec.js`):
  - Starting a new hub exam or flagged-question round while an unfinished exam is saved asks first (Resume, Discard and start new, or Cancel). Cancel and Esc leave the saved exam untouched.
  - Pressing "Try again" or "Start over" on every activity in every companion keeps the section's completion, also after a reload.
  - Each module quiz, drawn 200 times per module, always includes every concept area (or as many as the quiz has room for), with no repeats.
  - In BankBridge, removing the correct choice leaves the question with no answer marked, and saving is paused until a correct choice is picked.
- **Saved progress:** kept separately per companion, shared with the hub, and cleared by "Clear my saved progress".
- **Private-browsing situation:** if the browser refuses to save anything, the pages still work and show the warning message.
- **Opening the file straight from a folder** (the address starts with `file://`) as well as from a website.
- **Hub:** every menu item opens, the "What is loaded right now" table shows everything loaded, and **Download backup file / Load a backup** works round trip. One test goes all the way: real progress, download, wipe (as on a new device), load the file, press **Replace my progress**, and check the progress is really back after the page reloads, while a companion that was not in the file is left alone.
- **A damaged or unfamiliar backup never replaces good progress** (`backup-restore.spec.js`, and every rule on its own in `unit/backup-rules.test.js`): a file with a damaged exam history, or from a newer version of the hub, is refused before the preview with nothing changed; a companion whose own flashcards are damaged is kept as it is and the preview says why; the preview counts own flashcards, warns before a restore would remove any, and offers a download of this device first; an older file with no version still restores; and a hub whose saved record is damaged still opens, keeping the good parts and setting the rest aside.
- **Flashcards work without seeing the flip** (`flashcards-a11y.spec.js`): in a companion's course, personal and review decks and in the hub's deck, the answer is hidden from screen readers until it is revealed; Enter or Space reveals it once and the reveal is announced; Next, Previous, "Mark for review" and "I know this one" hide the new card's answer, announce its position once, and leave the keyboard on the button that was pressed; a student's own card text stays plain text.
- **A blank answer is not a miss** (`unanswered.spec.js`): in a hub exam, a skipped question, or one not reached before time ran out, still scores zero but is listed as skipped, is not counted as seen, and does not mark its area weak for the adaptive review. This includes a timed exam with only one answer, a past attempt reopened from History, and history saved before the change. The results page offers a round of just the unanswered questions.
- **A restore that fails part way** (in `unit/`, no browser): if the browser refuses to save one of the later parts, everything already written is put back.
- **Phone and tablet screens (360, 430, 768 pixels wide):** the menu folds behind the Menu button and works, buttons are big enough to tap, and no page needs sideways scrolling.

Not covered: whether the *content* (questions, answers, facts) is correct. That needs a person (or the `question-reviewer` helper described in `docs/`). The question check only finds mechanical problems.

---

## What the first full run found (and what was done)

A run in all five browsers (549 passed, 60 failed) showed:

1. **Pages too wide for a phone** (every browser). Sorting/matching rows in the companions and the tables on the hub's "How this works" page stretched past a 360 px screen. **Fixed** in `shared/styles.css` and `index.html`; the hub's backup page also had a text box and file chooser a few pixels too wide, **fixed** too.
2. **Safari flashcard failures.** The test was asking Safari a question it answers differently from Chrome (what is on top of a card that has not been flipped), so this was a weakness in the test, not proof the cards were broken. The test now checks that both card faces hide their reverse side, that the picture really changes on flipping, and that the card turns half way round. A `-webkit-` version of the hiding rule was also added for older Safari versions.
3. **Timeouts** in Firefox and Safari. The "every section opens" test made dozens of separate requests to the page, which is slow when many browsers run at once. It now does the work in one step, and the time limit per test is 60 seconds.

After these changes everything passes in Chrome and the Android phone setup. **Please run `npm test` again** to confirm Firefox and Safari.

Two small differences between the written checklist (`companion-architecture.md`, section 12) and the real pages were also noticed, in case you want to update the checklist:

1. The checklist says `state.attempts` should be empty on a first visit. In fact each quiz prepares a blank, unanswered attempt as soon as the page opens, so the test checks that nothing has been answered.
2. Several hands-on labs save the view they open with (stored under names ending `_v`) as soon as the page loads, so `state.activities` is not literally empty. The test ignores those entries and checks that nothing is marked **done**.

---

## Adding a new companion

You do not need to change the tests. Both the question check and the browser tests find companions by their manifest file (`banks/<name>.manifest.js`), so a new companion is tested as soon as its manifest exists, whatever it is called. The hub checks adjust their counts to match. Just add the new files (the page, plus its files in `banks/`) and run `npm run check-banks`, then `npm test`.

If a manifest exists but its page does not, the question check reports it as an error, because the hub would link students to a page that is not there.

## If something goes wrong

| What you see | What it means | What to do |
|---|---|---|
| `npm is not recognized` / `command not found` | Node.js is not installed, or the terminal was open during installation | Close the terminal, reopen it inside this folder, try again |
| `Executable doesn't exist` | The test browsers are not downloaded | Run `npm run install-browsers` |
| A whole browser fails with a message about missing libraries (Linux only) | The computer lacks some system files | Run `npx playwright install-deps` |
| `Port 4173 is already in use` | Something else is using that address | Close it, or run with `PORT=4180 npm test` (Mac/Linux) |
| A test fails once but passes if you run it again | The computer was busy and a page was slow | Run it again; if it keeps failing it is real |

---

## For the person maintaining the tests

- `playwright.config.js` lists the browsers and starts the server.
- `static-server.js` serves the folder above this one, exactly as a web host would.
- `tests/helpers.js` holds shared pieces such as the "watch for errors" helper.
- One file per topic in `tests/`: `companions`, `completion` (reach 100%, Chrome only), `assessment` (one quiz in depth, fixed clock), `hub`, `keyboard`, `storage`, `responsive`, `file-protocol`.
- `unit/` holds tests that run with plain Node (`node --test`), no browser: `check-companion.test.js` (the question checker catches each kind of mistake) and `storage-core.test.js` (a restore that fails part way is undone, using a pretend storage).
- The question checker itself is `.claude/skills/new-companion/scripts/check-companion.js`. `--all` checks everything; GitHub runs it as the `Question banks` check.
- Playwright is pinned to version 1.56.1 on purpose so results do not change on their own. Update it deliberately.
