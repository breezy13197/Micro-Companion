# Microbiology Companion

Use /docs/companion-architecture.md as the reference for how to build a new companion, naming conventions and shared files.

When generating questions from the provided lectures, make sure they adhere to the Question Writing Guidelines, found in /docs/. Each end of module quiz, and mastery exam should include an adaptive exam where the student can answer targeted questions on the subjects they struggled with.

Use American English localization, ex: color, not colour

## SubModule Activities

The lecture supplies the content; the companion should supply the practice, prediction, visualization, feedback, and integration that are difficult to accomplish during a live lecture.

In addition to the checkpoint questions, each submodule should include some sort of interactive activity. The sub modules should be more than just repackaged versions of the lecture material. Types of interactive materials include (feel free to suggest others not found on this list):

* Drag and drop
* Matching Fill
* Fill in the blank
* Predict → Interact → Explain
* Interactive molecular designs
* Put the pathway steps in the correct order
* Interactive Visual elements where students manipulate a variable and see the effect in real time
Check and ensure that there are a variety of different types of activities across modules and companions.
Use the images from my PowerPoint as a starting point for these images

Reference the 'start here' page from Bacteria1.html and use that as design inspiration for all future companions.

## Color Scheme

Provide 3 potential two-tone color schemes before building anything, let me make the final decision.
Each companion should have a distinct color scheme; the following schemes are in use:

|Companion|Primary Color|Highlight|
|-|-|-|
|Bacteria1|Navy|Gold|
|Bacteria2|Espresso|Methylene Blue|
|Bacteria3|Ink|Coral|
|Bacteria4|Graphite|Saffron|
|Viruses1|Plum|Lime|
|Viruses2|Oxblood|Ice Cyan|
|Viruses3|Petrol|Apricot|
|Viruses4|Ultramarine|Magenta|
|Viruses5|Terracotta|Lilac|
|Mycoses|Olive-brown|Cornflower|
|Parasitology|Hunter Green|Giemsa Rose|

## Testing

The browser tests live in `browser-tests/` (see `browser-tests/README.md`).
Run every test command from inside that folder.

### Test browsers in cloud sessions
Use the **Course Companions** cloud environment for this repo. Its setup script
runs `npm ci` in `browser-tests/` and installs the Chromium, Firefox and WebKit
builds that match the pinned Playwright, so every project (`chromium`,
`firefox`, `webkit`, `mobile-chrome`, `mobile-safari`) can run.

- If a test says a browser "Executable doesn't exist", run
  `npx playwright install --with-deps chromium firefox webkit` from
  `browser-tests/`. Use that folder's own `npx playwright`, not a global one, so
  the browser versions match `@playwright/test` in `browser-tests/package.json`.
- The Chromium that comes preinstalled in the cloud image is built for a newer
  Playwright. It does not satisfy these tests, so don't point the tests at it.
- In the Default environment, browser downloads are blocked (the download sites
  `cdn.playwright.dev` and `playwright.download.prss.microsoft.com` are not
  allowed). If installs fail with "request blocked", the session is in the wrong
  environment; tell the owner to start one in Course Companions.



