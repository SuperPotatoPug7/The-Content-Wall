# Capture kit

A small unpacked Chrome extension that looks at how YouTube's pages are built and writes down what
it finds as one report file. Milestone 0 uses it to turn the open questions in `ARCHITECTURE.md`
section 7 into facts, and to produce the sanitised fixtures in `test/fixtures`. It can be run again
whenever YouTube changes and the fixtures need refreshing.

It is a development tool. It is not part of the extension that ships.

## What leaves the browser

Only the report, and only when the person running the kit downloads it and passes it on. The
report holds two kinds of things:

- **Shapes**: names of YouTube's page elements and data fields, counts, yes/no answers and timings
  in milliseconds.
- **Sanitised samples** (fixtures): built by keeping a fixed list of fields and replacing every id,
  title, name, number and address in them with a made-up value.

Nothing in it identifies a person, an account, a device or a session, and nothing reflects an
account's history, subscriptions or recommendations (`CLAUDE.md` section 4). Four separate checks
stand behind that:

1. **The sanitiser cannot copy.** `tools/sanitizer` rebuilds each kept field from synthetic values.
   A structure it does not know is dropped, not passed through.
2. **The export guard** (`src/guard.ts`) runs inside the page before anything is stored. It collects
   the text that was actually on the page and refuses any part of the report that contains a piece
   of it, a real video id, or a forbidden pattern. A refusal names the rule, never the value.
3. **The final check** on the kit's own page runs every sample through the same fixture check that
   CI uses. The download button stays off if anything fails.
4. **On the way into the repository**, `scripts/sanitize-fixture.ts` sanitises every sample again,
   and CI fails on any fixture or tracked file that matches a forbidden key or pattern.

The kit makes no request to anyone but YouTube, and only from the YouTube tab: the pages it opens
and the length lookups described below. While a run is in progress it keeps the ids of the few
videos it opens in its own storage, so that it can navigate. They are deleted when the run ends,
when it is stopped, and when its tab is closed. They are never written to the report.

## What a run does

One run takes two to five minutes in a tab that stays in front, and a few minutes more when ads
play: the kit waits up to 100 seconds for an ad to end, because it never skips one. The kit opens that tab itself and
mutes it. When the run is over, or is stopped, it closes the tab again, so that nothing goes on
playing there, and brings its own page to the front.

1. Opens the YouTube home page. Reads its page data. Presses the guide button once to see the other
   form of the guide (wide or narrow), and presses it again to put the guide back. Presses "show
   more" on one Shorts shelf and undoes it. Looks up the length of up to 14 Shorts shown on the page
   (21 in a browser that is not signed in): most of them the way the page itself asks when a video
   is opened, a few by reading the video's page. These lookups play nothing and are not part of the
   watch history.
2. Opens the Subscriptions page and reads its shelves.
3. Only if the home page showed no Shorts: makes one search, for the word "cooking", and takes the
   Shorts and videos for the rest of the run from the results. A browser that has never watched
   anything gets a home page without a feed, so a fresh signed-out profile always takes this step.
   The Shorts come from the Shorts shelves of the results, or, when the results have no shelf, from
   the Shorts that are listed among them as ordinary rows. The search is kept in the search history
   like any other. (The lab build always makes it.)
4. Opens one Short as an ordinary watch page. Checks that the `cw_src` marker can be removed from
   the address without upsetting YouTube. Switches looping on and jumps to the last seconds once,
   to see whether the page moves on to another video. That question is about Autoplay being on,
   which is YouTube's default. Signed out, the kit switches Autoplay on for this test if it finds
   it off, and off again after step 7. Signed in, it leaves the switch alone and reports where it
   stood.
5. Clicks one recommended video, goes back, opens a second Short and returns to the home page, all
   without leaving the page, to see what YouTube announces during such navigations and when.
6. Opens a third Short and one ordinary video as full page loads, to time when the page says what
   a video is against when it starts playing. If an ad plays, the kit watches what the player
   reports and waits for the video to take over. It never skips or clicks an ad.
7. Signed out only: lets that third Short play to its end once without looping, to see whether
   YouTube then moves on to another video by itself. If it does, that video is on screen for a
   moment. A signed-in run leaves this out, because the video would be one that nobody chose.
8. Signed out only: if no ad has played by then, opens up to five more ordinary videos, one after
   the other, and stops at the first ad. The ad signals can only be read off a real ad. The videos
   come from the search results and from the recommendations next to the videos already opened.

Up to three Shorts and two ordinary videos (seven in a signed-out run that sees no ad) play for a
few seconds each. They appear in the watch history of the profile like anything else opened in it.
The kit never signs in or out, and never likes, subscribes, comments or shares. It changes no
YouTube setting, with the one exception named in step 4, which applies only where nobody is signed
in.

**A browser that blocks ads cannot make the ad check.** That covers an extension, a browser with a
built-in blocker, and an app that filters every browser on the computer. A blocker leaves a mark in
the page data: the fields that announce an ad are still named but hold nothing, or a script stands
in their place. The kit counts both, stops opening further videos once a script is found there, and
says under "Notes" that no ad played and why. The rest of the run is not affected.

If a page of the run leads away from YouTube, to a sign-in, consent or "unusual traffic" page of
another site, the kit does not touch that page. It gives that step up, says so in the report, and
goes on with the next one. A step that does not finish within four minutes is given up the same
way.

## Running it

```
npm ci
npm run kit:build          # writes dist/capture-kit (owner build) and dist/capture-kit-lab
```

1. Open `chrome://extensions`, switch on "Developer mode", choose "Load unpacked" and pick the
   `dist/capture-kit` folder. The kit's page opens.
2. Read the page, then press "Start capture". Leave the new tab in front until the kit closes it
   and its own page comes back and says it has finished.
3. Read the report on that page. Press "Download report".
4. Remove the kit on `chrome://extensions`.

The owner build asks for three things: storage, alarms (a timer that notices a step that got
stuck), and access to `www.youtube.com`. The lab build also carries the redirect rules from
`rules/shorts-redirect.json` and a log of which rule matched, for the routing checks. It is meant
for a throwaway browser profile.

For a signed-out run, use a browser profile that is not signed in to Google: a new Chrome profile
("Add" in the profile menu, then continue without an account) is the simplest. The kit has to be
loaded into that profile too. Nothing in that profile may block ads while the run is on, or the run
cannot make the ad check (see above).

A signed-in run needs the owner's agreement first (`CLAUDE.md` section 4). Signed-out runs come
first, because most of what the plan needs exists signed out.

## From a report to fixtures

```
npm run sanitize -- --report path/to/report.json --out-dir test/fixtures
npm run check:fixtures
```

Each sample is sanitised again and written only if it passes the fixture check. Keep the report
itself out of the repository, or in `.captures/`, which git ignores.

A report holds more samples than the tests need, and several of them say the same thing. Take the
ones a test will read, by the names the report gives them. `name=page` files a sample under another
page label, for a second sample of a page that already has a fixture:

```
npm run sanitize -- --report path/to/report.json --out-dir test/fixtures \
  --only home.logged-in.initial-data --only search.logged-out.initial-data=search-rows
```

## Testing the kit

```
npm run kit:selftest
```

runs the whole kit in headless Chromium against a local stand-in for YouTube
(`selftest/mock-youtube.ts`). The stand-in's pages are filled with planted "private" values. The
test passes only if the run completes, finds what the stand-in holds, and the report contains none
of the planted values. It makes seven runs: the lab build signed out in a browser without history
(an empty home page, so the run searches), followed by the redirect-rule probe; the owner build
signed in, with Shorts on the home page; the owner build signed out, with Shorts on the home page;
the owner build on a network whose watch pages are redirected to another site, where the run has
to give steps up and carry on; a run that is ended with the "Stop" button; a signed-out run whose
search results list their Shorts as ordinary rows only, in a browser whose Autoplay is off; and a
signed-out run in a browser that blocks ads. Every run also has to keep its tab muted and close it
at the end.

The owner build is driven the way the owner drives it. The test waits for the kit to open its own
page, presses "Start capture", reads the status once the page has come back to the front, presses
"Download report", and checks the downloaded file. `npm run kit:selftest -- --only redirected`
makes one of the seven runs alone.

```
npm run kit:live -- --owner
```

rehearses the owner's signed-out run on live YouTube in the same way, from a throwaway profile. Its
output goes to `.captures/`, which git ignores.

## Files

| Path                                             | What it is                                                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `src/main-world.ts`                              | Page-world script. The only code that touches YouTube's own data. Sanitises in place and answers requests from the isolated script |
| `src/isolated.ts`, `src/phases.ts`, `src/env.ts` | Isolated-world script: the scripted run, step by step                                                                              |
| `src/bench.ts`                                   | The duration lookups, timed (decision D5)                                                                                          |
| `src/guard.ts`                                   | The export guard                                                                                                                   |
| `src/shape.ts`, `src/domtools.ts`                | Shape reports: names and counts, never values                                                                                      |
| `src/background.ts`, `src/panel.ts`, `static/`   | Starting a run and watching over it, the kit's own page, the manifest                                                              |
| `lab/`                                           | Playwright runners for the lab: the live signed-out run and the routing probe                                                      |
| `selftest/`                                      | The stand-in for YouTube and the self-test                                                                                         |
