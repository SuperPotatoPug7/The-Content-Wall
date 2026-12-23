# The Content Wall — Architecture Plan (v1)

A Chrome extension (Manifest V3) that wraps YouTube so that Shorts are consumed from a **finite, static wall** with a **global context-switch cooldown**, instead of from the infinite vertical feed.

This document turns the rough planning page into a build-ready plan: fixed decisions, precise behavioural rules, component architecture, YouTube integration surface, storage schema, project layout, milestones, and risks.

**Revision 2 (2026-12-22).** This revision folds in the architecture review of the same date and the product decisions made in response to it. Appendix A maps every review finding to the sections it changed. Appendix B lists what was verified, and how.

**Milestone 0 (from 2026-12-23).** The open questions of revision 2 are being answered against live YouTube with the capture kit in `tools/capture-kit`: first by the lab, logged out, then by the owner's runs on a home network, signed in and signed out. §7 and Appendix B carry the results so far, with their dates. Appendix C lists what the results changed in this plan, and what is still open.

---

## 1. Design thesis

The harm model we are building against is not short-form video itself but two presentation mechanics:

| Mechanic | How YouTube Shorts does it | What we do instead |
|---|---|---|
| **Slot-machine scrolling** | Infinite vertical feed, one swipe = new random reward, no end state | A finite wall of thumbnails fixed per page load. No load-more, no refresh. New content only appears when you deliberately navigate to a new page. |
| **Rapid context switching** | Autoplay to the next video, zero-cost swipe, 5s clips chained indefinitely | A global cooldown (30s, adjustable upward only) that starts when a short starts playing. Shorts that are at least as long as the cooldown carry a ✓ and cost nothing extra; shorter ones carry a ⚠ and force a wait. Nothing plays next on its own; the short loops instead. |

Everything in the extension serves one of those two rows. If a feature doesn't, it is out of scope.

**Why the cooldown starts at playback begin (not end):** combined with the ✓/⚠ rule this makes the penalty proportional to *switching speed*, not viewing. A 45s short is fully "paid for" by the time it ends. A 6s short leaves 24s of enforced pause. The user is nudged toward longer, more coherent clips without being punished for watching.

---

## 2. Scope

### v1 (this plan)
- Redirect every `/shorts/<id>` entry point (direct links, shared links, in-app clicks, SPA navigation) to `/watch?v=<id>`.
- Redirect the bare `/shorts` feed root to the homepage.
- Hide the "Shorts" entry in the left guide navigation.
- **Homepage:** replace the native Shorts shelves with one wall, mounted where the first shelf was.
- **Watch page, while a Short is playing:** inject our wall at the top of the right-hand sidebar (fed by the homepage shelf, cached) and keep native long-form recommendations beneath it. A watch page that is playing a long-form video gets no wall (D10).
- **Every watch page:** strip native Shorts shelves from the recommendations.
- **Subscriptions page:** strip the native Shorts shelf (no wall there in v1).
- Wall item treatment: greyed + non-interactable while durations resolve → duration badge + ✓/⚠ → single reorder (✓ first) → the whole wall unlocks, once the global cooldown is clear.
- Global cooldown: persisted, cross-tab, with overlay (timer icon, countdown, splash copy) on every wall. The cooldown is never shorter than 30 seconds.
- Hard enforcement: a Short cannot start playing while another Short's cooldown is running. The rule is checked at play time in every tab, not once per page load, and shows as a full-player interstitial that keeps the video paused until the timer clears.
- Short-form watch pages: the video loops and nothing plays next. YouTube's own Autoplay setting is never touched.
- Options page: cooldown seconds (30 minimum, adjustable upward only) and layout toggles. The core protections (redirect, cooldown gate, loop) have no off switch.
- Chrome Web Store release quality: icons, listing, privacy policy, graceful degradation when YouTube changes.

### v2 (explicitly deferred)
- Treating Shorts grids on channel pages and search results (length badges + lock). These are a minor circumvention path with enough natural friction to defer.
- Firefox/Edge builds.
- Local usage stats (shorts watched per day, time saved).
- **An extension-owned wall (considered in the 2026-12-22 review, not adopted).** The idea: give the wall an identity and a lifetime that the extension controls, with one wall per set period shared by home and watch pages, watched items marked, and an explicit "done" state when the wall is used up. It was judged too restrictive of content for v1 (D24). It stays on record as a fallback: durations would be looked up once per wall instead of once per page load, so if lookup volume or wall churn ever becomes an optimisation problem, this is the first design to revisit.

### Out of scope
- Any dedicated full-page wall at `/shorts`. The homepage shelf *is* the wall.
- Manual "refresh wall" or "load more". Finite means finite.
- Any change to long-form video behaviour beyond stripping embedded Shorts shelves. This includes delaying long-form playback and changing YouTube settings that long-form videos share (D21, D22).
- Mobile / YouTube Music / embedded players on third-party sites.
- Remote config, telemetry, accounts.

---

## 3. Decision log

D1–D17 are the original decisions, amended in place where the review changed them. D18–D26 were added on 2026-12-22.

| # | Decision | Rationale |
|---|---|---|
| D1 | Surfaces in v1: homepage shelf (in place) + the sidebar of short-form watch pages. | Covers the places users encounter Shorts organically, without adding Shorts beside long-form videos (D10). |
| D2 | Cooldown clock starts at the **first `playing` event of the content** of a new short-form video: never on an ad (D20), and only when the gate allows that view to start (D18). | Penalises switching speed, not viewing (see §1). |
| D3 | ✓ iff `lengthSeconds >= cooldownSeconds`. Threshold and cooldown are the same number. | Single mental model: "is this clip long enough to pay for itself?" |
| D4 | Hard enforcement: a short-form video cannot start a view while another video's cooldown is running. The interstitial is how that rule shows on the watch page. | Soft locking only the wall leaves obvious holes (search, channel, pasted links, tabs opened earlier). |
| D5 | Duration source is **layered** behind `DurationService`, in this order: (1) the persistent per-video cache; (2) YouTube's player endpoint, called same-origin from the content script with the page's own client context, four lookups at once; (3) fallback: scrape the watch page HTML for `lengthSeconds`, two at once. | The watch page HTML is the most stable surface but the heaviest. Measured in M0 from a content script (§8.5): the endpoint answered in 0.13 to 0.20 s with about 10,000 characters, and the watch page gave up the length after 0.6 to 0.7 s and about 880,000 characters. The endpoint is four to five times faster and some ninety times lighter, so it leads. With the scrape behind it, a YouTube change to either one costs speed, not function. No API key is hardcoded, and the Data API (a user-facing setup step) stays out. |
| D6 | Short-form watch page: the video loops, so the page never advances to a next video. | Autoplay-next is a context switch we don't control; looping matches the Shorts player and keeps the end-screen from becoming a launchpad. D22 records what the extension will not do to get there. |
| D7 | "Short-form" = YouTube-classified: the player response has `isShortsEligible: true`. Fallback heuristic when that field is missing: vertical (`height > width`) and `lengthSeconds <= 180`. An origin marker (arrived via a `/shorts/` redirect or a wall click) or a cached record is a **provisional** yes: it lets the gate act before the first frame, and the player response then confirms or overturns it. | A 45s horizontal clip from search is not a Short and shouldn't be gated. Provisional answers only exist for videos already believed to be Shorts, so a long-form video is never held (D21), and a mislabelled link cannot make a long-form video loop. |
| D8 | Stack: TypeScript, Vite + CRXJS, vanilla DOM, Vitest. No UI framework. Both `document_start` content scripts are built as standalone IIFE files (`.iife.ts` entries). | Small UI surface; frameworks add bundle size and injection complexity into YouTube's Polymer page. CRXJS's default output wraps content scripts in asynchronous loaders, which breaks `document_start` timing. |
| D9 | Wall is a fixed set per page load. No load-more, no refresh. | Core thesis. |
| D10 | Watch sidebar: on a short-form watch page, wall on top and native long-form recommendations below. No wall on a watch page that is playing a long-form video. Native Shorts shelves are removed from the recommendations of every watch page. | Keeps long-form discovery intact, keeps the extension from adding Shorts beside a long video, and leaves one Shorts surface per page. (Decided 2026-12-22.) |
| D11 | `/shorts` root → homepage. Hide "Shorts" guide button. Strip Shorts shelves from watch recs and Subscriptions. | Removes every path back into the feed. |
| D12 | Chrome Web Store release target, with options page. | Implies defensive selectors, layout toggles, automatic fail-safes for the core protections (D23, §13), privacy policy. |
| D13 | **Replace, don't mutate.** Native shelves are hidden via CSS and our own wall component is rendered from parsed data. | Mutating Polymer-rendered nodes is fragile (re-renders wipe changes). Rendering our own DOM from data is stable and gives one component for both mount points. The same rule excludes rewriting YouTube's links: routing intercepts the click and never edits an `href` (§4.1). |
| D14 | One reorder, after the whole duration queue settles (or a 4s cap), not progressively. The wall unlocks once, after that reorder. | Progressive shuffling is visually noisy and itself slot-machine-like. Unlocking before the reorder invites a click on an item that is about to move. |
| D15 | Items whose duration lookup fails or misses the cap are badged `?`, grouped with ⚠ at the right, and remain clickable once cooldown clears. A result that arrives after the reorder updates that item's badge and nothing else. | Fail open on data, fail closed on cooldown. |
| D16 | After the interstitial countdown completes, playback auto-resumes, in a **visible tab only**. A hidden tab stays paused until it is shown. | The user already made the choice; the delay is the intervention. A hidden tab must not start playing unseen, and waiting tabs must not all resume together (D18). Revisit if it feels like it rewards waiting. |
| D17 | The homepage shelf is cached (default 10 min) and reused for watch-page walls. | Avoids a homepage fetch (about 180 KB on the wire, 1.9 MB to parse) on every short-form watch page; less novelty is a feature, not a bug. |
| D18 | **The cooldown gate is a standing rule, enforced at play time in every tab.** A short-form video whose view has not started may play only when the cooldown is idle, or was started by that same video. Starting a view is a claim on the shared cooldown record, and when two tabs claim at once exactly one wins. | Checking only when a page loads lets every tab that was opened before the cooldown started play freely, which defeats the cooldown with a few middle-clicks. |
| D19 | **Wall clicks and intercepted Shorts-link clicks are full page loads.** The click's origin travels in the URL as `cw_src=wall` or `cw_src=shorts`. | YouTube's router ignores rewritten links and does not handle injected ones (both tested live), so the extension navigates by itself. A full load is simple and deterministic. It is slower than an in-app navigation by a second or two per Short, which suits the product. (Approved 2026-12-22.) |
| D20 | **Ads are not views.** While the player is showing an ad, the extension does not start a view, set the loop, pause, or cover the player. | Otherwise the cooldown would start on a pre-roll, an ad could be looped, and the interstitial would pause an ad. |
| D21 | **A video that is not known to be a Short is never held.** If it turns out to be a Short while another video's cooldown is running, it is blocked as soon as that is known; up to about one second of playback before the block is acceptable. Videos already known to be Shorts are blocked before their first frame. | The extension must not delay long-form playback. A brief leak on the occasional unknown Short is the cheaper error. (Decided 2026-12-22. Measured 2026-12-23: on an in-app navigation the classification arrived 0.3 to 0.4 s after the first `playing`, §7.3.) |
| D22 | **The extension never changes YouTube's Autoplay setting.** Looping alone keeps a Short's page from advancing. If looping ever proves insufficient with Autoplay on, the advance is cancelled on that page only. | The original plan clicked the Autoplay switch as a back-up. Autoplay is a per-device YouTube setting, so the click would also have turned autoplay off for long-form videos, which §2 rules out. Recorded so the click is not reintroduced later. (Decided 2026-12-22.) |
| D23 | **The cooldown has a 30-second floor, and the core protections have no off switch.** The cooldown can be set higher than 30s, never lower. The redirect, the cooldown gate and the loop cannot be disabled from the options page. Layout features keep their toggles. | A self-control tool that can be weakened in one click is not one. If a core protection breaks after a YouTube change, automatic fail-safes apply (§13) and the whole extension can still be disabled in Chrome. (Decided 2026-12-22. The earlier 5-second minimum and per-protection toggles had never been approved.) |
| D24 | **The wall's lifetime stays "per page load".** An extension-owned wall (one wall per period, watched items marked, an explicit "done" state) was considered and not adopted. | Judged too restrictive of content. Kept on record in §2 as the fallback if lookups or wall churn need optimising. (Decided 2026-12-22.) |
| D25 | **Removals hide by default.** The stylesheet hides native Shorts surfaces unconditionally; a layout feature that is switched off lifts its own rule through a class on `<html>`. | CSS that waits for a script to add a class to `<body>` cannot be flash-free: `<body>` does not exist at `document_start`, and settings load asynchronously. |
| D26 | **Milestones are built one at a time, in order.** | Simplicity over throughput (CLAUDE.md §2). |

---

## 4. Behavioural specification

### 4.1 Routing rules

No single mechanism is trusted on its own. A network rule handles full page loads, a click handler handles clicks inside YouTube, and a URL guard catches whatever gets past both.

| Incoming URL / action | Result | Mechanism |
|---|---|---|
| Full page load of `/shorts/<id>`, with or without a query string | Redirect to `/watch?v=<id>&cw_src=shorts`, with the original query appended | `declarativeNetRequest` static rules (§10), one for URLs without a query and one for URLs with a query. Fires before any HTML loads → no flash of the Shorts player |
| Full page load of `/shorts` or `/shorts/` (no id) | Redirect to `youtube.com/` | DNR static rule |
| A `/shorts…` document that loads anyway (rule bypassed by a service worker, an id that is not 11 characters, extra path segments) | `location.replace` to the watch URL when an id can be read, else to `/` | **URL guard** in the content script at `document_start` |
| Click on any Shorts link inside YouTube (plain primary-button click) | Full page load of `/watch?v=<id>&cw_src=shorts`; a link to the `/shorts` root goes to `/` | **Click handler**: capture phase on `window`, registered at `document_start`; `preventDefault()` + `stopImmediatePropagation()` + `location.assign()` |
| Click on a wall item | Full page load of `/watch?v=<id>&cw_src=wall` | Same click handler. Wall items are real anchors with that `href` |
| Modified or middle click on a Shorts link or wall item (new tab or window) | The new tab loads the link's URL | Not intercepted. The DNR rule (Shorts link) or the wall item's own `href` does the work |
| In-app navigation to `/shorts…` that did not come through a click (history, programmatic) | `location.replace` to the watch URL or `/` | URL guard again, run on `yt-navigate-start`, `yt-navigate-finish` and `popstate` |
| `cw_src` marker on `/watch` | Recorded as this document's origin (`shorts` or `wall`), then stripped with `history.replaceState` | Router, at `document_start` |

Rules for the click handler. The behaviour they rely on was observed on live YouTube (Appendix B):
- It finds the link with `event.composedPath()`, so a click on an image or icon inside the link counts.
- It must **not** require `event.isTrusted`. A click on the non-link part of a Shorts tile is forwarded by YouTube as a synthetic click on the tile's link, and that forwarded click is the one to stop.
- It never edits an `href`. Rewritten links do not change where YouTube navigates, and D13 rules the technique out anyway.
- It navigates with `location.assign` itself, for wall items too, so the outcome does not depend on how YouTube treats a link.

Rules for the marker:
- The Router reads the first `v` and the first `cw_src` in the query and ignores any later duplicates.
- The marker is a hint, not a verdict (D7): it makes the video a provisional Short so the gate can act before the first frame.
- YouTube's server ignores the parameter. It is visible to YouTube like any other part of the URL, and it carries nothing but the word `shorts` or `wall` (§16).
- Stripping it at `document_start` does not disturb YouTube (verified 2026-12-23, signed in). The marker was read and removed 0.22 s into the load, while `history.state` was still null. The address stayed clean once the page had loaded, the document was not reloaded, no navigation followed that nobody had asked for, and going back to that page later showed no marker either.
- The server echoes the address it was asked for into the page's first `yt-navigate-finish` (`detail.response.url`), marker included. That is a copy inside an event, not the address bar, and nothing reads the marker from there.

### 4.2 Cooldown state machine (global, cross-tab)

```
record: { until: epochMs, videoId: string, claimId: string } | null      // chrome.storage.local, one per browser profile

IDLE     := record is null, or now >= record.until
COOLING  := now < record.until

IDLE    ──(a tab claims a view: content of a short-form video fired `playing`)──▶ COOLING(until = now + cooldownSeconds*1000, videoId)
COOLING ──(now >= until)──▶ IDLE
COOLING ──(a different short-form video tries to start a view, in any tab)──▶ COOLING, unchanged. That tab is blocked (4.5)
COOLING ──(the same videoId starts playing in another tab, or after a reload)──▶ COOLING, unchanged. Allowed; the clock is not restarted
```

**The gate (D18).** A short-form video whose view has not started in this tab may play only if the cooldown is IDLE, or `record.videoId` is this video. In every other case it is paused and covered by the interstitial. The rule holds at all times, not just when a page loads.

- A **view** is the first `playing` event of a short-form video's *content* (D20) in a given tab after navigating to it. Loops, replays, seeks, and pause/resume in that tab do not start another view, and a view that has started is never blocked afterwards.
- The gate is re-evaluated on every `play` and `playing` event of the main video, on every change of the cooldown record (`storage.onChanged`), when the video's classification arrives or changes, and on `visibilitychange` and `pageshow` (a restored page may have missed changes).
- **Claiming a view.** When the cooldown is IDLE and the content fires `playing`, the tab writes its own record with a fresh `claimId`, then reads the record back. If another tab's claim for a *different* video is stored instead, this tab lost: it pauses and shows the interstitial with the winner's countdown. The read-back is repeated on any change of the record during the next 300 ms; a claim that is still the stored one after that has started the view for good. Of two tabs that claim in the same instant, exactly one keeps playing: the one whose claim was written last. When the cooldown is already COOLING for this same video, the view starts without a new claim.
- Until the cooldown record has been read from storage (about 10 ms after `document_start` in the lab), a video already known to be a Short is treated as blocked. An unknown video is still never held (D21).
- `cooldownSeconds` comes from Settings and is clamped to a minimum of 30 wherever it is read (D23). `until` is fixed when the view starts, so changing the setting never shortens a cooldown that is already running.
- Stored in `chrome.storage.local` so it survives restarts; every tab subscribes to `storage.onChanged` so a view in tab A locks the wall in tab B within ~50ms.
- Clock skew is irrelevant (single machine). Countdown rendering uses `until - Date.now()` on a 250ms tick, never a local decrementing counter. The record is named `{ until, videoId, claimId }` everywhere: storage, `CooldownStore`, and messages.

### 4.3 Wall item state machine

```
PENDING   grey, no badge. Duration lookup queued.
   │ lookup ok
   ├──▶ RESOLVED_OK     badge "0:45 ✓"   (length >= cooldown)
   ├──▶ RESOLVED_SHORT  badge "0:12 ⚠"   (length <  cooldown)
   │ lookup failed, or still pending when the wall settles
   └──▶ UNKNOWN         badge "?"
```

- The wall **settles** when every item has resolved, or 4 seconds after mounting, whichever comes first. Items already in the cache resolve at once, so a wall whose items are all cached settles immediately.
- At settle there is one stable sort `OK → SHORT → UNKNOWN`, preserving original order within each group. Before that the items stay in shelf order.
- Interactability is per wall, not per item: `wall.settled && cooldown == IDLE`. Nothing is clickable before the reorder, so nothing moves under the pointer. The overlay and the grey-out are driven from the same selector function.
- A badge appears as soon as its item resolves (no reorder yet). This gives the user information progressively without moving things.
- A result that arrives after the wall has settled updates that item's badge from `?` to its real value. It does not reorder the wall or change what is clickable.

### 4.4 Wall cooldown overlay

Rendered over the wall container (not per item) while COOLING:
- Timer icon, `mm:ss` countdown, one-line splash copy explaining *why* (rotating from a small set, e.g. "Short pause between shorts. Your attention will thank you.").
- `pointer-events: none` on items underneath; overlay itself swallows clicks.
- Fades out when IDLE; items un-grey if the wall has also settled.

### 4.5 Watch-page gate and interstitial (hard enforcement)

The interstitial is the visible form of the gate in 4.2. It is mounted whenever the gate says "blocked" and removed whenever the gate says "allowed", whatever caused the change.

**Blocking.** Pause the `<video>`; while blocked, answer every `play` event with another pause (YouTube will try to autoplay); mount a full-player overlay inside `#movie_player` (so fullscreen/theatre modes still cover) with the same timer and copy as 4.4, plus the video's title. A blocked video is also set back to 0:00, so it starts from the beginning once released.

**When the block can land (D21).**
- *Known Short.* If the video is already believed to be a Short when the document starts (a `cw_src` marker, or a cached record for that id), the pause guard is armed before the player exists. Nothing plays.
- *Unknown video.* Playback is never held while the classification is unknown. The classification normally arrives with the page data (4.6 lists the sources) around the time playback starts. If it says "Short" and the gate says "blocked", the block lands then. The target is at most one second of playback before the block; a classification that arrives later than that still blocks when it arrives.
- *Long-form video.* Never paused, covered or delayed, in any state of the cooldown.

**Ads (D20).** The extension leaves the player alone while an ad is showing. The gate is evaluated when the content itself starts.

**Release.** When the cooldown becomes IDLE:
- In a visible tab: unmount the overlay and call `video.play()` (D16). That `playing` event is the view, and the claim in 4.2 starts the next cooldown. If `play()` is refused by the browser, the overlay turns into a play button.
- In a hidden tab: stay paused. The overlay stays up in a "ready" state. When the tab becomes visible, the gate is evaluated again. By then another tab may have started a cooldown, in which case this one keeps waiting.

If the video is short-form and the cooldown is IDLE → no interstitial; the first `playing` of the content claims the view.

### 4.6 Short-form watch-page behaviour

- **Classification sources**, in the order they become available: the origin marker and the cache (provisional, D7); the page's own player data, relayed by the bridge (`ytInitialPlayerResponse` on a full load, the `yt-navigate-finish` payload on an in-app navigation); and, only if the player data has no Shorts flag, the fallback heuristic from D7. The player data is authoritative. If it overturns a provisional "Short", everything short-form is undone: no gate, no loop, no wall.
- **When the player data arrives** (measured 2026-12-23, §7.3). On a full load `ytInitialPlayerResponse` was defined 0.65 to 0.75 s in, which was 0.2 to 0.75 s before the first `playing`. The bridge therefore reads the global as soon as it is defined, and a Short is classified before its first frame even without a marker. It must not wait for the page's first `yt-navigate-finish`: that event came about a second in, once after playback had begun. On an in-app navigation only the finish event carries the data, and it came 0.3 to 0.4 s after the first `playing`, inside the one-second budget of D21.
- `video.loop = true` once the content of a short-form video is identified (re-asserted on `loadeddata` because YouTube swaps sources). With `loop` set the `ended` event never fires, so YouTube never advances to a next video. Verified with Autoplay switched off (2026-12-22 and 2026-12-23): the video wrapped to 0:00, no `ended` event, no navigation. With Autoplay switched on it is still untested (Appendix C).
- The loop is set only on content, never on an ad (D20). Content is recognised by the adapter's ad check together with a duration match: `video.duration` within about a second of the content's `lengthSeconds`.
- **The extension never clicks or changes YouTube's Autoplay switch (D22).** If M0 shows that looping alone does not hold when Autoplay is on, the fix is to cancel that one advance on that page, designed from what the spike finds. The setting itself stays as the user left it.
- When the tab navigates from a Short to anything else, `loop` is set back to `false` and the pause guard and overlay are removed. YouTube reuses the same `<video>` element across in-app navigations (verified 2026-12-23), so a leftover `loop` would change a long-form video. In that run the navigation itself cleared `loop`, on the way to another video and on the way back; the extension resets it all the same and does not rely on that.
- The sidebar wall is mounted only once the video is confirmed short-form, and removed on navigating to a long-form video (D10).
- Long-form watch pages: untouched (except shelf stripping).

### 4.7 Removals (CSS-first)
- Guide "Shorts" entry: hidden. The narrow guide's entry is a link, and the stylesheet finds it by its target. The wide guide's entry is not a link (§7.2), so no stylesheet rule can single it out. The bridge finds it through its data and marks it with an attribute, and the stylesheet hides the marked entry. How the moment before the mark is covered is decision 11 in §17.
- Native Shorts shelves on home, subscriptions, watch sidebar: hidden. Home can carry several Shorts shelves, and more may arrive as the feed loads; all of them are hidden, and the wall mounts where the first one was.
- Each rule is tied to its page by the page's own element: `ytd-browse[page-subtype="home"]`, `ytd-browse[page-subtype="subscriptions"]`, and `#secondary` for the recommendations of a watch page (§7.2). That keeps the layout features independent of each other, and hides nothing on the pages v1 leaves alone (search, channels). The elements of earlier pages stay in the document, not displayed, which does no harm.
- No Shorts shelf was served on Subscriptions or in the recommendations of a watch page during M0 (§7.2), so the rules for those two places cannot rest on a shelf element that somebody has seen. They name the shelf elements known from elsewhere and, as the catch-all, every Shorts tile inside that part of the page. If YouTube wraps such tiles in an element nobody has seen, the tiles are hidden and the wrapper's heading may stay behind. The live checks of M5 and M6 look for exactly that.
- The stylesheet is injected by the manifest at `document_start` and **hides by default** (D25). Every rule has the form `html:not(.cw-off-<feature>) <selector> { display: none !important; }`. With default settings nothing depends on a script, so there is zero flash.
- When a layout feature is switched off, the content script adds that feature's `cw-off-…` class to `<html>` as soon as settings have loaded, and the native element appears. `<html>` exists at `document_start`; `<body>` does not.
- Selectors target structure and link targets, never visible text or labels, so they work in every interface language (§7.2).

---

## 5. System architecture

```
┌──────────────────────────────── Chrome ────────────────────────────────┐
│                                                                        │
│  declarativeNetRequest (static rules, main_frame + xmlhttprequest)     │
│    /shorts/<id>[?q] → /watch?v=<id>&cw_src=shorts[&q] ;  /shorts → /   │
│                                                                        │
│  Background service worker (event-driven housekeeper, no fetching)     │
│    • storage schema + migrations (onInstalled)                         │
│    • prunes the duration cache (onStartup)                             │
│    • redirect fail-safe: updateEnabledRulesets when a loop is reported │
│    • holds no state in memory; Chrome may stop it after 30s idle       │
│                                                                        │
│  youtube.com tab                                                       │
│   ┌─ MAIN world (bridge.main.iife.ts, document_start) ───────────────┐ │
│   │ reads in the page's own world: yt-navigate-start/finish payloads,│ │
│   │ ytInitialData, ytInitialPlayerResponse, ytcfg client context     │ │
│   │ relays a small validated JSON subset via window.postMessage      │ │
│   └──────────────────────────────────────────────────────────────────┘ │
│   ┌─ ISOLATED world (index.iife.ts, document_start) ─────────────────┐ │
│   │ Router ─ decides page kind (home / watch / subs / other)         │ │
│   │ ├ ShortsGuard (URL guard + click capture + nav-start backstop)   │ │
│   │ ├ Remover (cw-off-* classes on <html> from layout settings)      │ │
│   │ ├ HomeController  → mounts <Wall> where the first shelf was      │ │
│   │ ├ WatchController → classify, gate + interstitial, loop,         │ │
│   │ │                   <Wall> atop #secondary on short-form pages   │ │
│   │ ├ CooldownStore (claims on chrome.storage.local)                 │ │
│   │ ├ DurationService / ShelfService (same-origin requests + cache)  │ │
│   │ └ Wall component (render(data,state) → DOM; pure, testable)      │ │
│   └──────────────────────────────────────────────────────────────────┘ │
│                                                                        │
│  Options page (options.html/.ts) — cooldown seconds (≥30), layout      │
│  toggles, compatibility panel, fail-safe notice                        │
└────────────────────────────────────────────────────────────────────────┘
```

### Why two content-script worlds
YouTube is a single-page app. Full-page `ytInitialData` is only present on the first load; every later navigation delivers its data via the `yt-navigate-finish` CustomEvent's `detail.response`.

An ISOLATED-world listener does receive these events, and Chromium copies `detail` across worlds whenever it can be structured-cloned. Today's payloads can be: the `yt-navigate-finish` detail was readable from the isolated world, at about 431 KB. But the copy silently becomes `null` as soon as the payload contains a function, a DOM node or a promise, which YouTube is free to add at any time, and copying a large payload costs time on every access (62 ms for 4 MB in a test). Page globals such as `ytInitialPlayerResponse` and `ytcfg` are never visible to the isolated world at all.

So a MAIN-world script (`world: "MAIN"`, Chrome 111+) reads everything in the page's own world and relays a small JSON subset. This gives us:
- on **home**: the Shorts shelf items with no extra fetch;
- on **watch**: `videoDetails.lengthSeconds`, `isShortsEligible`, and format dimensions → short-form classification without a scrape;
- everywhere: the page's own client context, which the player endpoint needs (D5);
- everywhere: which entry of the wide guide is the Shorts entry. Only its data says so (§7.2), and an element's data is out of the isolated world's reach.

The MAIN-world script has no access to extension APIs and only ever *sends* data. The isolated side validates everything it receives (ids by pattern, numbers by range) and treats it as untrusted, because any page script can post a message that looks like the bridge's. Being built as a standalone IIFE (D8), the bridge can share the pure extractor functions in `src/yt/adapters.ts` instead of duplicating them.

### Why requests are made from the content script, and what the worker does
Every request the extension makes to YouTube is issued from the isolated-world content script. There it is same-origin: it carries `Origin: https://www.youtube.com`, the page's cookies and a normal `Referer`, exactly like the page's own requests, and that is the configuration the measurements in Appendix B were taken in. The same `POST` from the extension's service worker carries `Origin: chrome-extension://<id>` and `Sec-Fetch-Site: none` (tested). Whether YouTube accepts that was not tested, and this design does not depend on it.

Every request the extension sends is made with redirects not followed (`redirect: 'manual'`), and a redirect counts as a failed lookup. The redirect rules also apply to requests made from the page (§7.4), so a followed redirect that led to a `/shorts` URL would be sent back to `/watch` by the extension's own rule. If YouTube ever bounced Shorts off `/watch`, such a request would loop, and Chrome does not cap that loop for `fetch` the way it does for a navigation (lab: more than a thousand requests in two seconds; §13).

Caches live in `chrome.storage.local`, which content scripts read and write directly. Duration records are one storage key per video, so two tabs writing at once cannot overwrite each other, and a cached wall renders without waking the worker.

That leaves the background worker as a housekeeper: schema migrations on install and update, pruning the duration cache on browser start, and the redirect fail-safe (§13), which needs an extension-context API. It keeps nothing in memory between events, because Chrome stops an idle worker after 30 seconds and its globals are lost. Timeouts and retries for lookups belong to the content script that asked.

---

## 6. Modules

| Module | File(s) | Responsibility | Depends on |
|---|---|---|---|
| **Manifest & DNR rules** | `manifest.json`, `rules/shorts-redirect.json` | Permissions, worlds, static redirects | — |
| **Bridge** | `src/content/bridge.main.iife.ts` | Read nav payloads and page globals in the MAIN world; relay a small JSON subset; mark the wide guide's Shorts entry for the stylesheet (§4.7) | Adapters (pure extractors) |
| **Router** | `src/content/router.ts` | Normalise URL + nav events into `PageContext {kind, videoId, origin}`; read and strip `cw_src`; emits `pagechange` | Bridge |
| **ShortsGuard** | `src/content/guard.ts` | URL guard (`document_start`, nav events, `popstate`); capture-phase click handler for Shorts links and wall items; the redirect fail-safe's checks: bounce counter and probe (§13) | Router |
| **Remover** | `src/content/remover.ts`, `src/styles/remove.css` | Hide-by-default stylesheet; set `cw-off-*` classes on `<html>` for layout features that are switched off; release the wide guide's unmarked entries once the bridge has looked at them, or after a time limit (§17, decision 11) | Settings, Bridge |
| **CooldownStore** | `src/shared/cooldown.ts` | Read `{until, videoId, claimId}`, `subscribe()`, `claimView(videoId)` (write, read back, confirm), `remaining()` | Storage |
| **Gate** | `src/shared/gate.ts` | Pure decision: `(shortForm, adShowing, viewStarted, record, videoId, now) → allow / block / ignore` | — |
| **Settings** | `src/shared/settings.ts` | Typed access to options + layout flags, defaults, `subscribe()`; clamps `cooldownSeconds` to ≥ 30 on every read and write | Storage |
| **ShelfService** | `src/content/services/shelf.ts` | `getShelf(): ShelfItem[]` — from the cache, else same-origin fetch of the home HTML → parse → cache | Parsers, Storage |
| **DurationService** | `src/content/services/duration.ts`, `sources/playerEndpoint.ts`, `sources/watchHtml.ts` | `resolve(ids)` → per-item results: cache → player endpoint → watch-HTML fallback; queue, concurrency, timeouts, retries, circuit breaker | Parsers, Storage, Bridge (client context) |
| **Parsers** | `src/shared/parse/initialData.ts`, `playerResponse.ts` | Pure functions: HTML → `ytInitialData` JSON; find Shorts shelves; `shortsLockupViewModel` → `ShelfItem`; player response → `{lengthSeconds, isShortsEligible, vertical}` | — |
| **Wall** | `src/content/wall/wall.ts`, `wall.css` | `mount(container)`, `render({items, states, settled, cooldown})` → DOM. Pure given inputs. | CooldownStore |
| **HomeController** | `src/content/pages/home.ts` | On home: items from the bridge payload, find the first native shelf slot, mount Wall, run duration lookups | Wall, services |
| **WatchController** | `src/content/pages/watch.ts` | Classify short-form; wire media events to the Gate; loop; mount Wall atop `#secondary` on short-form pages; undo all of it on leaving | Wall, Gate, CooldownStore, services |
| **Interstitial** | `src/content/interstitial.ts` | Player overlay with countdown, ready state and play-button fallback; pause guard | CooldownStore |
| **Background** | `src/background/index.ts` | Migrations, cache pruning, redirect fail-safe. No fetching, no in-memory state | Storage |
| **Options UI** | `src/options/*` | Form bound to Settings; compatibility panel; fail-safe notice | Settings |
| **Messaging** | `src/shared/messages.ts` | Typed request/response envelope with a single `send<T>()` helper. Few messages remain (e.g. `REDIRECT_LOOP`) | — |
| **Test harness** | `test/harness/*` | Mock `www.youtube.com` + headless Chromium with the unpacked build (§12) | — |

Dependency rule: `shared/` has no DOM and no `chrome.*` except storage/runtime; `background/` has no DOM and makes no network requests; `content/` is the only place that touches YouTube's DOM or talks to YouTube; YouTube selectors and JSON paths live **only** in `src/yt/adapters.ts` (see §7).

M1 writes these interfaces down as TypeScript types before later milestones build on them: the message types, the storage schema (§9), the `CooldownStore` API, and the adapter interface. They can still change, but only deliberately, in a milestone's own pull request.

---

## 7. YouTube integration surface

All YouTube-specific knowledge is isolated in one adapter file so breakage is localised and testable against fixtures.

Status key: **verified** = checked against live YouTube, with the date. **changed** = checked, and the plan had it wrong. **spike** = must be confirmed in Milestone 0. Checks dated 2026-10-11 come from revision 1; checks dated 2026-12-22 were all made **logged out**.

Checks dated 2026-12-23 were made by the capture kit (`tools/capture-kit`), in three settings. Only sanitised reports left those browsers.

- **Lab:** logged out, in a browser profile that had never opened YouTube, with an English interface (one run in German), from a data-centre network. Media hosts cannot be reached from there, so no video plays.
- **Owner, signed out:** the kit's owner build in Chrome on a home network, in a new profile.
- **Owner, signed in:** the same build, in a profile that is signed in to YouTube.

Three things about these settings shape the results:

- **A browser without watch history gets a home page without a feed.** The page asks the visitor to search, and carries no video and no Shorts shelf. The two shelves seen on 2026-12-22 came from a logged-out browser that had already watched something. So the unauthenticated home page serves a Shorts shelf only once the browser has some history, and the kit takes its Shorts from one search when the home page has none. The owner's new profile got the same empty home page.
- **On the lab's network a watch page was at first answered with a redirect to a bot check on another site,** and an in-app navigation to a watch page started but never finished. Later the same day watch pages loaded there, without playing. Every result that needs a watch page that plays comes from the owner's runs.
- **No ad played in any run, and the signed-out owner run found no Short to work with.** The row on ads is therefore still a **spike**, and so are the loop with Autoplay switched on and the lookup numbers for a signed-out browser on a home network. One more signed-out run settles the three (Appendix C). Nothing has been checked in a non-English interface on a watch page.

### 7.1 Data (JSON) paths
| What | Path | Status |
|---|---|---|
| Shorts item model | `shortsLockupViewModel` | verified 2026-10-11 (search page: 25 items), 2026-12-22 (home: 18 items) and 2026-12-23 (search page, logged out: 15 items, fixture `search.logged-out.initial-data`; home, signed in: 18 items, fixture `home.logged-in.initial-data`) |
| Item video id | `.onTap.innertubeCommand.reelWatchEndpoint.videoId` | verified 2026-12-22 and 2026-12-23 (15 of 15 on the search page, 18 of 18 on the signed-in home page) |
| Item title / views | `.overlayMetadata.primaryText.content`, `.secondaryText.content` | title: verified 2026-10-11 and 2026-12-23 (every item). Views: **changed** 2026-12-23. No item had a `secondaryText`, on the search page (15 items) or on the signed-in home page (18 items). On the search page the view count is inside `accessibilityText`; on the home page that text has another form. The wall shows a view count only where the field exists (`viewsText` is optional, §9) |
| Item thumbnails | `.thumbnailViewModel.thumbnailViewModel.image.sources[]` | verified 2026-10-11 and 2026-12-23 (every item). Portrait, except that one source of 35 on the signed-in home page was square: the wall crops its pictures and does not assume 9:16 |
| Item accessibility text (title of last resort) | `.accessibilityText` | verified 2026-12-22 and 2026-12-23 (every item). Its wording differs between pages and between languages, so nothing parses it |
| Item duration | not present anywhere in the item | verified 2026-12-22. 2026-12-23: search items carry `inlinePlayerData.maxPlaybackLengthSec`, but it is one and the same number on every item and shorter than the real length of all 14 items it was compared with. It is a setting for the hover preview, not a duration. The items of the signed-in home page have no key that looks like a duration at all |
| Shelf container (search) | `gridShelfViewModel.contents[]` | verified 2026-10-11 and 2026-12-23: three shelves of five, under `twoColumnSearchResultsRenderer.primaryContents.sectionListRenderer.contents[].itemSectionRenderer.contents[]`. The shelf has no icon, so only its items say that it is a Shorts shelf |
| Shorts among ordinary search results | `videoRenderer` whose `navigationEndpoint` holds a `reelWatchEndpoint` | verified 2026-12-23: a result row can be a Short (between 4 of 20 and 16 of 16 rows in the lab's runs). In the page it is a `ytd-video-renderer` whose links go to `/shorts/<id>`. In the owner's signed-out run the same search had no Shorts shelf at all, and 18 of its 20 rows were Shorts (fixtures `search-rows.logged-out.initial-data` and `search-rows-results.logged-out.dom`) |
| Shelf container (home) | `richSectionRenderer.content.richShelfRenderer` with `contents[].richItemRenderer.content.shortsLockupViewModel` | verified 2026-12-22 logged out (two shelves, 9 items each) and 2026-12-23 signed in (again two shelves of nine, each an entry of `richGridRenderer.contents[]` among the ordinary videos; fixture `home.logged-in.initial-data`). Not present at all without watch history (2026-12-23). An in-app return to the home page brings the shelves in the navigation payload (fixture `inapp-home-nav-finish.logged-in.nav-detail`) |
| Shelf identity | `richShelfRenderer.icon.iconType == "YOUTUBE_SHORTS_BRAND_24"` (not the title text, which is translated) | verified 2026-12-22 and 2026-12-23 (signed in, both shelves) |
| Shelf continuation items (the "show more" set) | inside the same `richShelfRenderer.contents`, beyond the visible row | verified 2026-12-23 (signed in). All nine items of a shelf are in `contents` when the page loads. The page renders the first five, the shelf element carries `is-truncated`, and nothing is requested for the rest. The wall takes all nine from the data. (On the search page the "show more" and "show less" buttons of a shelf sit in a hidden block while all five items are shown) |
| Watch sidebar Shorts shelf | expected `reelShelfRenderer` or a `shelfRenderer` wrapping `shortsLockupViewModel` | **changed** 2026-12-23: not served. The recommendations of every watch page in the runs (four signed in and one signed out on the owner's network, two more that loaded in the lab) held no Shorts item under any key; on the owner's network they were `lockupViewModel` videos and nothing else (fixtures `*-nav-finish.*.nav-detail`). The parser needs no path for such a shelf: it finds `shortsLockupViewModel` by key wherever it is, and `reelShelfRenderer` stays on its list of containers. What is hidden in the page is in §7.2 |
| Duration | `ytInitialPlayerResponse.videoDetails.lengthSeconds` (string) | verified 2026-12-22; first appears about 65% into a 1.26–1.36 MB page. Verified 2026-12-23 on playing watch pages, signed in and out, and in the navigation payloads. In the page source it appeared after 0.87 to 0.89 M characters: 59% into a page of 1.5 M |
| Shorts flag | `ytInitialPlayerResponse.microformat.playerMicroformatRenderer.isShortsEligible` | verified 2026-12-22 (`true` on four Shorts) and 2026-12-23: `true` on every Short that was opened and in every endpoint answer, `false` on every ordinary video (signed in and out). In the page source it follows the length by about 9,000 characters |
| Orientation | `streamingData.formats[0].width/height` (360×640 on a Short), else the same in `adaptiveFormats` | verified 2026-12-22. **changed** 2026-12-23 for a browser that is not signed in: the player data lists no combined format there (`formats` is absent, on the owner's network and in the lab alike), only `adaptiveFormats`. Signed in, one combined format was listed. The adapter reads the first sized entry of either list (fixtures `watch-*.player-response`) |
| A Short served on `/watch` | `GET /watch?v=<shortId>` → 200, no redirect, regular watch layout; canonical link points to `/shorts/<id>` | verified 2026-12-22, also with `&cw_src=…` and share parameters appended. Verified 2026-12-23 signed in, playing: a full load with the marker, a full load without it and an in-app navigation all gave the regular watch layout |
| Player endpoint | `POST /youtubei/v1/player?prettyPrint=false`, body `{context, videoId}` → `videoDetails.lengthSeconds`, `…isShortsEligible` | verified 2026-12-22 from the page context (one sample, no API key sent). Verified 2026-12-23 from a content script's isolated world. Logged out in the lab, on 15 Shorts: status 200 every time, 8 to 14 KB, length and Shorts flag on 14; one answer said `LOGIN_REQUIRED` and had neither field. Signed in on the owner's network, on 10 Shorts: status 200, 9 to 11.5 KB, length and Shorts flag on all ten. `playabilityStatus.status` said `UNPLAYABLE` on every answer that carried the two fields, in both settings, so the status of an answer says nothing about the video and only the two fields are read (§8.5) |
| Client context for the endpoint | `ytcfg.get('INNERTUBE_CONTEXT')` (MAIN world) | verified 2026-12-22 and 2026-12-23, logged out and signed in (keys `clickTracking`, `client`, `request`, `user`). It holds identifiers of the visitor and the device, so it is passed to the request and never stored or logged |
| Guide entry data | the `data` property of `ytd-guide-entry-renderer` and `ytd-mini-guide-entry-renderer` (MAIN world): `icon.iconType`, and `navigationEndpoint` or `serviceEndpoint` | verified 2026-12-23, logged out and signed in. The Shorts entry has `icon.iconType == "TAB_SHORTS_CAIRO"` and a `serviceEndpoint` with a `reelWatchEndpoint` and `commandMetadata.webCommandMetadata.url == "/shorts/"`, in both guides. Ordinary entries have a `navigationEndpoint`. The adapter accepts `TAB_SHORTS` with or without a suffix, because the icon names are those of the current redesign |
| Nav start payload | `yt-navigate-start` → `detail.pageType`, `detail.url`, `detail.endpoint` (`reelWatchEndpoint.videoId` for a Short) | verified 2026-12-22. Verified 2026-12-23 for navigations to a watch page and to home, logged out and signed in: `detail` is `{endpoint, pageType, url, reload, noProgressBar}`, with `endpoint.watchEndpoint.videoId` or `endpoint.browseEndpoint.browseId` (fixtures `inapp-*-nav-start`). It can be cloned |
| Nav finish payload | `yt-navigate-finish` → `detail.pageType`, `detail.endpoint`, `detail.response.playerResponse`, `detail.response.response` | verified 2026-12-22 on a navigation to a Shorts page. Verified 2026-12-23 on navigations to home and back to the search page: `detail` is `{endpoint, fromHistory, navigationDoneMs, pageType, response}`, the page data is at `detail.response.response`, and the whole detail can be cloned (0.5 ms at 16 KB). Verified 2026-12-23 on `/watch`, signed in (three full loads, three in-app navigations) and signed out (one full load): the same `detail`, with `response` = `{endpoint, page, playerResponse, response, rootVe, url}`. `playerResponse` is the whole player data of the target video (length, Shorts flag, formats, status `OK`), and `response.response` holds the recommendations. A full load fires the event once as well, about a second in. The detail is 0.7 to 1.2 M characters and was cloned in 7 to 11 ms (fixtures `*-nav-finish.*.nav-detail`) |
| Ad state | candidates: an ad class on the player root, the player's own state, a mismatch between `video.duration` and `lengthSeconds` | **spike** (one more signed-out run on the owner's network; no ad played in any run so far). What the lab saw on 2026-12-23, where an ad was due and its media could not load: the player root carried `ad-showing` and `ad-interrupting` from its first moment until the ad was given up about 28 s later; while they were set, the element's duration was not the content's, and it matched the content's length once they were gone; the player's own ad state (`getAdState()`) stayed at −1 throughout, so it is no signal. The player data of that video listed its ads (`adPlacements`, `playerAds`, `adSlots`), and the data of the Shorts opened there listed none. Whether `playing` fires during an ad, and how the classes change when a real ad ends or is skipped, is what the run has to show |

Parser strategy: never walk fixed paths. Use a generic deep-search (`findAll(obj, key)`) for `shortsLockupViewModel`, then `richShelfRenderer`/`gridShelfViewModel`/`reelShelfRenderer` as *containers* to attribute items to a shelf. Fixed paths break; key-search survives reshuffles.

Scrape note (fallback source only): the duration string sits past the halfway mark of the HTML. Stopping at the match saved about 40% of the characters read and almost none of the time (2026-12-23: 0.79 s to the match, 0.84 s to the end of the page). Implement it anyway (cheap). The Shorts flag comes a little later in the page than the length, so the scrape reads on for it, for a bounded stretch. Durations never change, so cache them indefinitely (capped at 5,000 ids).

### 7.2 DOM selectors
| Target | Candidate selector | Status |
|---|---|---|
| Page element, by kind of page | `ytd-browse[page-subtype="home"]`, `ytd-browse[page-subtype="subscriptions"]`; the search page is `ytd-search[page-subtype="search"]` | verified 2026-12-23 (lab, logged out). Each kind of page has an element of its own under `ytd-page-manager`. After an in-app navigation the earlier page's element stays in the document, not displayed, beside the new one, and going back shows it again. A stylesheet rule can therefore be tied to one kind of page without a script |
| Home Shorts shelf (mount slot, and hide rule) | `ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])`, fallback `ytd-rich-shelf-renderer[is-shorts]` | verified 2026-12-22 (matches each of the two shelves). 2026-12-23: a home page without a feed has the grid `ytd-rich-grid-renderer`, empty, and no shelf (fixture `home-grid.logged-out.dom`). Verified 2026-12-23 signed in: two shelves, each in a `ytd-rich-section-renderer` of its own that is an entry of the grid's `#contents`, beside the video items (fixture `home-grid.logged-in.dom`). After an in-app return to the home page both shelves were displayed again |
| Shorts tile and its link | `ytm-shorts-lockup-view-model a.reel-item-endpoint[href^="/shorts/"]` | verified 2026-12-22, 2026-12-23 on the search page (15 of 15 tiles) and 2026-12-23 signed in on the home page (10 of 10 rendered tiles). A tile is `ytm-shorts-lockup-view-model-v2 > ytm-shorts-lockup-view-model` and has two links to its Short: this one on the picture, and one on the title. A home shelf renders five tiles of its nine items, so the tiles are never the complete list |
| Search Shorts shelf (a v2 surface, kept for the fixtures) | `grid-shelf-view-model` | verified 2026-12-23: three shelves, every tile inside one (fixture `search-results.logged-out.dom`) |
| Subscriptions Shorts shelf | inside `ytd-browse[page-subtype="subscriptions"]`: the home shelf's selectors, `ytd-reel-shelf-renderer`, and every Shorts tile | **changed** 2026-12-23. Signed in, the page held no Short at all: none in half a megabyte of page data and no link to one in the page. Nor was it built like the home page: it had no rich grid, and its data was a list of `shelfRenderer` sections. "The same as the home shelf" is therefore unconfirmed and cannot be the whole rule (§4.7). Logged out the page has no grid and no shelf |
| Watch sidebar container | `#secondary #secondary-inner`; the recommendations are `ytd-watch-next-secondary-results-renderer`, in `#related` | verified 2026-12-22 (elements present). 2026-12-23: all three elements are in every document, on the home and search pages too, before any watch page was opened. They are an empty layout that YouTube keeps ready. Verified 2026-12-23 on playing watch pages, signed in and out: the recommendations are `yt-lockup-view-model` rows inside the results element (fixture `watch-short-page.logged-in.dom`). Other panels can sit in `#secondary-inner` above `#related` (fixture `watch-long-cold-page.logged-out.dom`), so "before the recommendations" and "at the top of the sidebar" are two places (§17.12) |
| Watch sidebar Shorts shelf | `ytd-reel-shelf-renderer`, and inside `#secondary` every Shorts tile and every `yt-lockup-view-model:has(a[href^="/shorts/"])` | **changed** 2026-12-23: not served on any watch page of the runs, so no shelf element could be confirmed. No sidebar held a `ytd-reel-shelf-renderer`, a Shorts tile or a link to a Short. The hide rule therefore does not depend on a shelf element: it names the one YouTube has used, and hides every Shorts item in the sidebar by the tile and the row that are verified elsewhere (`SELECTORS.watchSidebarShorts`, §4.7) |
| Guide "Shorts" entry (collapsed guide) | `ytd-mini-guide-entry-renderer:has(a[href^="/shorts"])` | verified 2026-12-22 and 2026-12-23, logged out and signed in: the entry's anchor is `a#endpoint[href="/shorts/"]` (fixtures `guide-mini.*.dom`). The label-based selector from revision 1 matched nothing |
| Guide "Shorts" entry (expanded guide) | `ytd-guide-entry-renderer:has(a[href^="/shorts"])` | **changed** 2026-12-23, logged out and signed in. The selector matches nothing: the entry's anchor has no `href` at all. Neither has the anchor of the "more" entry, so "an entry whose anchor is not a link" does not single it out either. The entry is found through its data (§7.1, `isGuideShortsEntry` in `adapters.ts`), which only the MAIN world can read (fixtures `guide-expanded.*.dom`) |
| Which guide is shown | n/a | 2026-12-23, lab, window 1600 px wide: the wide guide is shown and the narrow guide's entries are not in the page at all. One press of the guide button swaps them (16 entries and none, then none on screen and 4). Signed in the same swap, and a second press put the guide back. On the watch pages of the signed-in run no guide entry was in the page |
| Player root / video | `#movie_player`, `#movie_player video.html5-main-video` | verified 2026-12-22. 2026-12-23: both are in every document, like the sidebar container, so their presence does not say that the page is a watch page. The page kind comes from the URL and the navigation events only. Verified 2026-12-23 on playing watch pages, signed in and out (fixtures `watch-*-page.*.dom`); the `<video>` element stays the same one across in-app navigations |
| Any Shorts link | `a[href^="/shorts"], a[href*="youtube.com/shorts"]` | verified 2026-12-22 for the relative form (tiles and guide), 2026-12-23 on the search page (62 links: tiles and ordinary result rows) and 2026-12-23 signed in on the home page (20 links: two on each rendered tile) |

Selectors never match on visible text, `title` or `aria-label`, because those are translated. YouTube's Autoplay switch is deliberately absent from this table (D22).

Every selector lives in `adapters.ts` with a `probe()` that returns which selectors currently match; the options page shows a "Compatibility" panel from it so users can report breakage precisely.

### 7.3 Events
- `yt-navigate-start`, `yt-navigate-finish` (document-level CustomEvents; the SPA lifecycle). A full load fires `yt-navigate-finish` once as well, about a second in (0.97 to 1.05 s on 2026-12-23), with the same payload as an in-app navigation.
- **A page that YouTube brings back from its own store of visited pages sends no `yt-navigate-start`** (verified 2026-12-23, going back from a watch address to the search page). The order was `yt-page-data-fetched`, `yt-page-data-updated`, `yt-navigate-finish`, the last one with `fromHistory: true`. Nothing may wait for a start event before it acts on a finish event, and the URL guard listens to `popstate` as well (§6).
- **Going back to a watch page is an ordinary navigation** (verified 2026-12-23, signed in): `yt-navigate-start`, then the full sequence below, with `fromHistory: false` and fresh player data for the video. So `fromHistory` does not mean "the Back button", and a Short reached by going back is classified like any other.
- **Order on an in-app navigation to a watch page** (2026-12-23, signed in, three navigations; times after `yt-navigate-start`): `yt-player-updated` at about 0.15 s, with no data; `play` and `loadstart` at about 0.17 s; `loadedmetadata` and then the first `playing` at 0.19 to 0.36 s; `yt-page-data-fetched` and `yt-navigate-finish` at 0.57 to 0.69 s; `yt-page-data-updated` right after. The classification in the finish event therefore follows the first `playing` by 0.30 to 0.40 s.
- `yt-page-data-fetched` carries the same data as the finish event under `detail.pageData`, the player data included on a watch navigation. It comes 40 to 50 ms before `yt-navigate-finish` on a navigation to a browse or search page, and at most 1 ms before it on a navigation to a watch page (verified 2026-12-23). It gives no head start where one is wanted, so the bridge classifies from the finish event.
- Nothing earlier carries the classification on an in-app navigation. The player's own data (`getVideoData()`) lagged further: it still described the previous video until after the finish event. The element's metadata (portrait or not, and its duration) is known at `loadedmetadata`, a few tens of milliseconds before `playing` at most.
- `yt-page-data-updated` as a secondary "DOM is settled" signal for mounting. Its detail is `{pageType}`.
- `<video>`: `play`, `playing`, `loadedmetadata`, `loadeddata`, `ended` (should never fire while looping). Media events do not bubble; they are captured on `document`.
- `document`: `visibilitychange`; `window`: `pageshow`, `popstate`, `click` (capture).

### 7.4 YouTube's own service worker
YouTube registers a service worker (`/sw.js`). A network redirect rule for `main_frame` does not apply when a site's worker answers the navigation with its own `fetch()` (Chrome reports that request as `xmlhttprequest`) or with a generated page. Read on 2026-12-22, YouTube's worker answers `/shorts` navigations with the navigation-preload response when there is one, which the rule does cover, and otherwise with its own `fetch(event.request)`. This is why the rules list both resource types and why the URL guard exists (§4.1). It is a reading of the script; the path was not exercised with the extension installed.

Exercised on 2026-12-23 with the rules of §10 loaded in a lab extension on live YouTube: in a fresh profile the worker is registered by the first page and controls every later page load. A navigation to `/shorts/<id>` matched rule 1 (reported as `main_frame`) both before and after the worker had taken control, and rule 3 when it had a query, and the request went on to the watch address. On that network YouTube then answered with its bot check, so the watch page behind the redirect could not be looked at. With the rules switched off the same address loaded the Shorts player. What the redirect leads to, a watch address with the marker, was loaded directly in the owner's signed-in run and played as a regular watch page (§7.1).

---

## 8. Key data flows

### 8.1 Homepage load (full)
1. DNR: nothing to do. The manifest's stylesheet hides native Shorts shelves + guide entry by default (no flash).
2. Bridge (MAIN) and content (ISOLATED) start at `document_start`. ShortsGuard registers its click handler and URL guard. Settings load; Remover adds `cw-off-*` classes for any layout feature that is off. Router → `{kind:'home'}`.
3. When `ytInitialData` exists, the bridge extracts the Shorts items from every Shorts shelf in it and relays them. If nothing arrives within a short timeout, HomeController falls back to parsing the inline `<script>` text.
4. **Wall contents:** all Shorts items in the page's initial data, across shelves, de-duplicated, in page order, capped at 24. Shelves that arrive later as the feed loads are hidden by the stylesheet and ignored. The list is also written to the shelf cache for watch pages.
5. If the initial data has no Shorts shelf, no wall is mounted and nothing else changes. This is the normal case in a browser without watch history, whose home page has no feed at all (verified 2026-12-23).
6. Waits for the first native shelf slot to exist (MutationObserver, 5s timeout → fallback: mount at top of `ytd-rich-grid-renderer`). Mounts Wall with all items `PENDING`; reads CooldownStore → overlay if COOLING.
7. `DurationService.resolve(ids)` (8.5). Badges appear as results land. At settle (all resolved, or 4s): one reorder, then the wall unlocks if the cooldown is IDLE.
8. Subscribes to cooldown changes → overlay on/off, wall interactability.

An in-app navigation to home runs the same flow from step 3, with the shelf data taken from the `yt-navigate-finish` payload. Verified 2026-12-23, signed in: the payload held two Shorts shelves of nine, like the full load before it.

### 8.2 Wall click → short-form watch page (full page load)
1. The wall item is an anchor to `/watch?v=<id>&cw_src=wall`. ShortsGuard's click handler calls `location.assign` with it.
2. New document, `document_start`: Router reads `cw_src` → `origin:'wall'`, a provisional Short, and strips the marker. CooldownStore reads the record. If the gate says blocked, the pause guard is armed now, before the player exists.
3. The bridge relays the player summary from `ytInitialPlayerResponse`, as soon as that global is defined and without waiting for a navigation event (§4.6). WatchController confirms or overturns the classification (D7).
4. Gate (4.2): allowed → the first `playing` of the content claims the view and starts the cooldown; blocked → interstitial (4.5).
5. Set `video.loop = true` on the content; re-assert on `loadeddata`.
6. Mount Wall atop `#secondary-inner` with `ShelfService.getShelf()` (cache hit most of the time). Duration flow as 8.1 steps 7–8.
7. The stylesheet hides any native Shorts shelf in the recommendations.

A Short reached through the DNR redirect or an intercepted Shorts link follows the same flow with `origin:'shorts'`.

### 8.3 In-app navigation to a watch page (any video)
1. `yt-navigate-start` → URL guard. A `/shorts` target is replaced before it renders. A page that YouTube brings back from its own store of visited pages sends no start event (§7.3): for those the guard acts on `popstate`, and everything else on the finish event alone.
2. `yt-navigate-finish` → the bridge relays `{videoId, player summary}` → Router → `{kind:'watch', videoId, origin:null}`. Going back to a watch page arrives the same way, as an ordinary navigation with fresh player data (§7.3).
3. WatchController resets per-video state: `viewStarted = false`; if the new video is not short-form, `loop = false`, pause guard and overlay removed, sidebar wall unmounted.
4. Playback is not held (D21). When the classification says short-form: gate, loop and wall as in 8.2 steps 4–7. If the gate says blocked, the block lands at that moment, which was 0.3 to 0.4 s after the first `playing` when measured (§7.3).

### 8.4 Cross-tab cooldown
Tab A claims a view → `storage.local.set({cooldown:{until, videoId, claimId}})` → `storage.onChanged` in tabs B, C → their CooldownStore emits → walls overlay instantly, and any Short in B or C whose view has not started is blocked the moment it tries to play. Expiry is time-based in each tab; no message needed. Only a visible tab resumes by itself (D16).

### 8.5 Duration lookup (content script)
```
resolve(ids)
  → read cache keys d:<id> from chrome.storage.local      → emit cached results immediately
  → queue the misses; per item, first source that answers wins:
      1. player endpoint   POST /youtubei/v1/player {context, videoId}   4 at once, 2s timeout
      2. watch HTML        GET /watch?v=<id>, streamed; regex /"lengthSeconds":"(\d+)"/ on a
                           rolling window; abort on match               2 at once, 8s timeout
  → write d:<id> = { s: seconds|null, short: boolean, t: now } ; emit the result
  → the wall settles when the queue drains or 4s after mount (4.3); later results are badge-only
```
- `context` is the page's own client context, relayed by the bridge. The extension never reads cookies, builds authentication headers, or stores an API key.
- Requests never follow redirects (§5); a redirect counts as a failed lookup.
- Circuit breaker: after four endpoint lookups in a row that fail (non-200, no length, a redirect, a timeout) the endpoint is skipped for the rest of the session and the fallback carries the load.
- Failures are cached as `s: null` for one day, then retried.

**Order and limits, by M0's numbers** (D5). Measured 2026-12-23 from a content script, signed in, on a home network, on Shorts from the home page:

| | Player endpoint | Watch page HTML |
|---|---|---|
| One at a time | 129 to 147 ms (4 lookups, 0.56 s in all) | not run |
| Several at once | 152 to 199 ms at four at once (6 lookups, 0.35 s in all) | the length after 606 to 730 ms at two at once (3 lookups, 1.3 s in all) |
| Characters read | 9,000 to 11,500 | 870,000 to 890,000 before the length; 1.5 M for the whole page |
| Answers with a length | 10 of 10 | 3 of 3 |

- **The endpoint is first:** four to five times faster, some ninety times lighter. Four at once: eight at once was no faster per lookup in the lab (about 150 ms either way), and four keeps the burst small. At that rate a wall of 24 uncached items is through in about a second.
- **Endpoint timeout 2 s** (the starting value was 4 s): seven to ten times the slowest answers seen (199 ms on the home network, 275 ms in the lab). An item that runs into it still has time for the watch page before the wall settles.
- **The watch page stays the fallback, two at once, 8 s timeout.** It is meant for single misses. If it has to carry a whole wall because the endpoint is down, about half of 24 badges are in by the 4 s settle and the rest fill in place (D15); a result that comes after the settle is still cached for good.
- **The settle cap stays at 4 s** (§17.9): about four times what a full wall should need through the endpoint.
- Logged out in the lab, on a data-centre network, the endpoint took about 100 ms one at a time and about 150 ms at four or at eight at once, in runs of 10 to 15 lookups. A watch-page lookup was at first redirected to the bot check there, which the lookup reports as an opaque redirect and counts as failed, as designed. Later the same day three of five watch-page lookups found the length, after 0.56 to 0.61 s, and two reached the end of the page (1.3 M characters) without one, while the endpoint answered for all 14 videos. The fallback can miss where the endpoint does not.
- **Still to come:** the same numbers for a browser that is not signed in, on a home network (Appendix C).

**An answer without a length.** One of the lab's first 15 answers had status 200 and neither field. It also said `LOGIN_REQUIRED`, but that status cannot be the test: every answer that did carry the fields said `UNPLAYABLE`, logged out and signed in. So the fields alone decide. An answer without a length is a miss for that one video: the item goes on to the watch page, gets the `?` badge if that has no length either (D15), and counts as one failure towards the circuit breaker, which only a run of four in a row opens.

### 8.6 Cold load of a Shorts URL
```
navigation to https://www.youtube.com/shorts/<id>?si=…
  layer 1  DNR rule redirects the request                → /watch?v=<id>&cw_src=shorts&si=…     (no Shorts HTML is fetched)
  layer 2  if a /shorts document loads anyway            → URL guard: location.replace(...)     (document_start)
  layer 3  if the watch URL bounces back to /shorts      → fail-safe suspends layers 1–2        (§13)
```

---

## 9. Storage schema (`chrome.storage.local`)

```ts
interface Storage {
  schemaVersion: 1;
  settings: {
    cooldownSeconds: number;         // default 30; floor 30, clamped on every read and write (D23); max 600
    features: {                      // layout only. Redirect, cooldown gate and loop have no switch (D23)
      hideGuideEntry: boolean;       // default true
      homeWall: boolean;             // default true
      watchWall: boolean;            // default true; short-form watch pages only (D10)
      stripSubscriptionsShelf: boolean; // default true
      stripWatchShelves: boolean;    // default true
    };
  };
  cooldown: { until: number; videoId: string; claimId: string } | null;
  shelfCache: { fetchedAt: number; items: ShelfItem[] } | null;   // TTL 10 min; an empty result never replaces a fresh non-empty one
  redirectSuspended: { since: number; reason: string } | null;    // set by the redirect fail-safe (§13)
  // plus one key per video, written by content scripts:
  //   "d:<videoId>": DurationRecord
  // plus the redirect fail-safe's bookkeeping (last probe time, bounce counter), defined in M6
}

interface DurationRecord {
  s: number | null;                  // seconds; null = lookup failed (expires after 1 day)
  short: boolean;                    // YouTube classified it as a Short
  t: number;                         // written at (epoch ms); the worker prunes oldest-first above 5,000 records
}

interface ShelfItem {
  videoId: string;
  title: string;
  viewsText?: string;                // absent on every item seen in M0, home and search (§7.1)
  thumbnail: { url: string; width: number; height: number }[];   // mostly portrait, not always (§7.1)
}
```

- A layout feature that is switched off restores YouTube's own element and nothing more: `homeWall: false` shows the native Shorts shelves on home again instead of the wall. A Short opened from a native shelf still goes through the redirect and the cooldown gate.
- Content scripts write `cooldown` (claims), `shelfCache`, `d:<id>` records and the fail-safe's bookkeeping directly. Only the options page writes `settings`. Only the worker writes `schemaVersion` and `redirectSuspended`.
- Nothing lives in `chrome.storage.session`. Per-tab transient state (this document's origin, `viewStarted`) lives in content-script memory; the click origin itself travels in the URL (D19).

---

## 10. Manifest (MV3) and permissions

```jsonc
{
  "manifest_version": 3,
  "name": "The Content Wall",
  "permissions": ["storage", "declarativeNetRequestWithHostAccess"],
  "host_permissions": ["https://www.youtube.com/*"],
  "background": { "service_worker": "src/background/index.ts", "type": "module" },
  "declarative_net_request": { "rule_resources": [{ "id": "shorts", "enabled": true, "path": "rules/shorts-redirect.json" }] },
  "content_scripts": [
    { "matches": ["https://www.youtube.com/*"], "js": ["src/content/bridge.main.iife.ts"], "world": "MAIN", "run_at": "document_start" },
    { "matches": ["https://www.youtube.com/*"], "js": ["src/content/index.iife.ts"], "css": ["src/styles/remove.css"], "run_at": "document_start" }
  ],
  "options_ui": { "page": "src/options/options.html", "open_in_tab": true },
  "minimum_chrome_version": "111"
}
```

Paths are source paths; CRXJS rewrites them in the build.

- **`declarativeNetRequestWithHostAccess`** instead of `declarativeNetRequest`: redirect rules need the host permission either way, and this variant adds no install warning of its own. Links clicked on other sites are still redirected (tested: link, new tab and `window.open` from a site the extension has no permission for).
- **`.iife.ts` entry names** make CRXJS emit each content script as one standalone file that runs at `document_start`. With ordinary names it emits a loader that imports the real code asynchronously, and lists the code chunks as web-accessible to youtube.com (verified by build; CRXJS prints a warning about it).
- Deliberately **not** requested: `tabs`, `webNavigation`, `scripting`, `<all_urls>`. Store review is far smoother with two permissions and one host.
- The rules match `www.youtube.com` only. Links to the bare `youtube.com` domain rely on YouTube's own redirect to `www`, after which the rules apply. Verified 2026-12-23: `https://youtube.com/shorts/<id>` is answered with a 301 to the same path on `www`, where rule 1 matched; `https://m.youtube.com/shorts/<id>` with a 302 to `www` with an `app` parameter added, where rule 3 matched and kept the parameter.

DNR rules (regex), exactly as tested:
```jsonc
[
  { "id": 1, "priority": 2, "action": { "type": "redirect", "redirect": { "regexSubstitution": "https://www.youtube.com/watch?v=\\1&cw_src=shorts" } },
    "condition": { "regexFilter": "^https://www\\.youtube\\.com/shorts/([A-Za-z0-9_-]{11})/?$", "resourceTypes": ["main_frame", "xmlhttprequest"] } },
  { "id": 3, "priority": 2, "action": { "type": "redirect", "redirect": { "regexSubstitution": "https://www.youtube.com/watch?v=\\1&cw_src=shorts&\\2" } },
    "condition": { "regexFilter": "^https://www\\.youtube\\.com/shorts/([A-Za-z0-9_-]{11})/?\\?(.*)$", "resourceTypes": ["main_frame", "xmlhttprequest"] } },
  { "id": 2, "priority": 1, "action": { "type": "redirect", "redirect": { "url": "https://www.youtube.com/" } },
    "condition": { "regexFilter": "^https://www\\.youtube\\.com/shorts/?(\\?.*)?$", "resourceTypes": ["main_frame", "xmlhttprequest"] } }
]
```

- Rule 1 handles a Shorts URL without a query; rule 3 handles one with a query and re-emits it after the marker. `regexSubstitution` replaces only the matched part of a URL, so a single rule that stops matching at the id turns `/shorts/<id>?si=abc` into `…&cw_src=shorts?si=abc` and corrupts the marker on every shared link.
- `xmlhttprequest` is listed because a service worker's pass-through `fetch()` of a navigation is reported under that type (§7.4).
- URLs these rules do not match (`/shorts/<id>/extra`, ids that are not 11 characters) are handled by the URL guard.
- The ruleset is always enabled. There is no user switch for it (D23); only the redirect fail-safe can suspend it (§13).

---

## 11. Project layout

```
the-content-wall/
├── manifest.json
├── package.json            # vite, @crxjs/vite-plugin, typescript, vitest, @types/chrome, jsdom, playwright
├── vite.config.ts
├── tsconfig.json
├── .gitignore              # node_modules, dist, .captures/ (raw captures never enter git)
├── .github/workflows/ci.yml
├── rules/
│   └── shorts-redirect.json
├── public/icons/           # 16/32/48/128 png
├── scripts/
│   ├── sanitize-fixture.ts # command line of the sanitiser: raw capture or kit report → fixtures (CLAUDE.md §4)
│   ├── check-fixtures.ts   # CI gate: fails on forbidden keys or patterns in test/fixtures and in tracked files
│   └── build-capture-kit.ts
├── tools/                  # development tools (M0). Nothing in here ships with the extension
│   ├── sanitizer/          # the allowlist sanitiser, synthetic values, DOM skeletons, the fixture check
│   └── capture-kit/        # unpacked extension that captures and sanitises in the browser; its self-test
│                           # with a stand-in for YouTube; the lab's Playwright runners (README.md there)
├── src/
│   ├── background/
│   │   └── index.ts        # migrations, cache pruning, redirect fail-safe. No fetching
│   ├── content/
│   │   ├── bridge.main.iife.ts  # MAIN world relay (standalone IIFE)
│   │   ├── index.iife.ts   # ISOLATED world boot: guard → Router → controllers (standalone IIFE)
│   │   ├── router.ts
│   │   ├── guard.ts        # URL guard, click capture, nav-start backstop, fail-safe checks
│   │   ├── remover.ts
│   │   ├── interstitial.ts
│   │   ├── pages/home.ts
│   │   ├── pages/watch.ts
│   │   ├── services/shelf.ts
│   │   ├── services/duration.ts
│   │   ├── services/sources/playerEndpoint.ts, watchHtml.ts
│   │   └── wall/wall.ts, wall.css
│   ├── options/            # options.html, options.ts, options.css
│   ├── shared/
│   │   ├── settings.ts
│   │   ├── cooldown.ts
│   │   ├── gate.ts         # pure gate decision
│   │   ├── messages.ts
│   │   ├── storage.ts      # typed get/set + schema migration
│   │   └── parse/initialData.ts, playerResponse.ts, findAll.ts
│   ├── yt/
│   │   └── adapters.ts     # ALL selectors + JSON container keys + ad check + probe() (first draft: M0)
│   └── styles/remove.css   # html:not(.cw-off-guide) ytd-mini-guide-entry-renderer:has(a[href^="/shorts"]) { display:none !important }
├── test/
│   ├── fixtures/           # sanitised ytInitialData / playerResponse / nav payload JSON, DOM skeletons
│   ├── fixtures.test.ts    # the adapters against the fixtures
│   ├── helpers/            # made-up raw samples with planted "private" values; fixture loading
│   ├── harness/            # mock www.youtube.com server + Playwright runner + specs
│   ├── parse.test.ts
│   ├── cooldown.test.ts    # state machine, claims, floor
│   ├── gate.test.ts        # allow / block / ignore table
│   ├── wall.test.ts        # jsdom render + state transitions + ordering + settle
│   └── duration.test.ts    # layered sources, concurrency, abort, cache, circuit breaker
├── docs/
│   ├── PRIVACY.md
│   └── STORE_LISTING.md
└── ARCHITECTURE.md (this file)
```

---

## 12. Build, test, QA

- **Dev loop:** `vite` with CRXJS → `dist/` loaded unpacked; HMR for the options page. Changes to the two IIFE content scripts are picked up by a rebuild and an extension reload.
- **Unit (Vitest + jsdom):** parsers against fixtures; cooldown state machine and claims with fake timers; the gate's decision table; the 30-second clamp; wall render, settle and ordering; duration sources with mocked `fetch` (order, concurrency, timeout, abort, cache hit path, circuit breaker); router URL classification and marker handling.
- **Harness (from M1): the extension running in a real browser, without YouTube.** Headless Chromium loads the unpacked build while a local HTTPS server stands in for `www.youtube.com` (the browser is pointed at it with a host-resolver rule). Agent environments cannot reach youtube.com, so this is what lets an agent test objective behaviour on its own, and it runs unchanged in CI. The mock serves pages built from the sanitised fixtures: a home page with Shorts shelves whose tiles forward clicks the way YouTube's do, a watch page with a player that plays a generated silent clip so real media events fire, the two navigation events with fixture payloads, a stub of the player endpoint, and a switchable service worker. A throwaway version of this harness produced the lab results in Appendix B; M1 builds the maintained one. M0 already has a stand-in of this kind for the capture kit's self-test (`tools/capture-kit/selftest`): home, search and watch pages with both guide layouts, the navigation events, a player that plays a generated clip, the player endpoint, and a watch page that redirects to another site. M1's harness starts from it.
- **What the harness must cover, by milestone:**
  - M1: every URL shape in §4.1 and §10 (query strings, share links, bare domain, trailing path, short ids); cross-site link, new tab and `window.open`; all five service-worker behaviours; the URL guard; click interception on link, thumbnail, non-link area and guide entry; hide-by-default with and without `cw-off-*` classes.
  - M2: several Shorts opened in tabs while idle cannot skip the cooldown; two tabs claiming at once leave exactly one playing; only the visible tab resumes; a Short classified late is paused within the D21 budget; a long-form video is never paused or looped, including right after a Short in the same tab; nothing happens during a mock ad; a stored cooldown below 30 behaves as 30.
  - M3–M5: wall states, settle and single reorder, late results badge-only, overlay across tabs; duration sources in order with the fallback taking over; sidebar wall present on short-form watch pages and absent on long-form ones.
  - M6: a bounce of either shape (HTTP redirect, page script) trips the redirect fail-safe and nothing loops; opening or reloading the same link repeatedly does not trip it.
- **Live checks on real YouTube.** The harness proves the extension's own logic; it cannot prove that YouTube still behaves like the fixtures. Each milestone therefore ends with a short written checklist to run in a real browser session on YouTube. An agent's environment does not have one, so these are run by the project owner, or by an agent through a browser session the owner makes available.
- **Who decides what** (CLAUDE.md §1):
  - *Agents, on objective measures:* everything the unit tests and harness cover.
  - *Owner, on live YouTube:* the per-milestone live checklist, and in M0 the captures that need a signed-in account or an account that receives ads.
  - *Owner, on taste:* how the cooldown and interstitial feel, auto-resume (D16), overlay and interstitial copy, badge and wall design, wall size, options page wording.
  - *Owner, outside the repository:* Chrome Web Store developer account, listing, and submission (M7).
- **Fixtures and sanitisation.** The repository is public. The rules are in CLAUDE.md §4 and are strict: raw captures are never committed; fixtures are produced only by the allowlist sanitiser in `scripts/`, with every kept value replaced by synthetic data; CI fails if a fixture contains a forbidden key or pattern. Captures are taken logged out wherever the data exists logged out.
- **Lint/format:** eslint (typescript-eslint), prettier.
- **CI:** GitHub Actions on every push and pull request. From M0: typecheck, lint, formatting, unit tests, the fixture check, and the capture kit's self-test in headless Chromium. From M1: also `vite build` and the harness. Every milestone's pull request to main carries green checks.
- **Definition of done for a milestone:** acceptance criteria in §14 met; CI green; DEVLOG.md entry written; live checklist handed to the owner; pull request to main opened for review. Nothing merges to main without the owner's approval.

---

## 13. Resilience strategy (Store-grade)

1. **Fail-safe defaults.** If a parser or selector fails, the native page is left alone *except* that CSS removals stay in place. Never leave the user with a broken YouTube: the worst case is "shorts shelf is hidden and no wall appeared".
2. **Layout toggles, and no switch for the core.** Every layout feature is a flag in Settings, so a user can disable a broken layout module without uninstalling. The redirect, the cooldown gate and the loop have no user-facing switch (D23); they rely on the fail-safes below, and on Chrome's own extension switch as the last resort.
3. **Redirect fail-safe.** The one failure that would break every Shorts link is YouTube ceasing to serve Shorts on `/watch` and sending them back to `/shorts`, which the extension would redirect again. It can take two shapes, and each needs its own check. Both were reproduced in the lab with a prototype (Appendix B).
   - *YouTube bounces with an HTTP redirect.* Chrome gives up after 20 requests and shows its "too many redirects" error. No content script runs on that error page, so nothing can be counted there. This shape is caught by a **probe** sent from an ordinary YouTube page: one request for the watch page of a Short the extension already knows and one for an ordinary video from the same page, both with redirects not followed. A redirect for the Short next to a normal answer for the other video means Shorts are no longer served on `/watch`. Starting cadence: the first YouTube page after the browser starts, then at most once an hour.
   - *YouTube bounces from page script.* Every hop loads a watch document, so ShortsGuard counts arrivals through the redirect whose referrer is the watch page of the same video, and trips after a few in a row.
   - *When either check trips,* the worker disables the ruleset with `updateEnabledRulesets`, the URL guard and click handler stand down, `redirectSuspended` is recorded, and the options page says so. Shorts then open in YouTube's own player; nothing loops. The guard reads that one stored flag before it acts, which took 7 to 10 ms in the lab; a `/shorts` document is kept hidden meanwhile.
   - *Ordinary use must not trip it,* because the redirect has no off switch (D23). Opening the same Shorts link repeatedly, or reloading it, carries no such referrer and does not change what the probe sees.
   - *A suspension is not permanent.* The worker switches the rules back on at the next browser start and after an extension update, and the checks run again.
   - Thresholds, cadence and the exact signals are settled in M6 against the harness.
4. **Fail open on classification.** A video that cannot be classified is treated as long-form: never gated, never looped (D21).
5. **Adapter probe.** `adapters.probe()` runs on every page and logs which selectors matched (debug mode only). The options page's Compatibility panel surfaces it for bug reports.
6. **Key-search parsing, not path parsing** (see §7.1).
7. **Mount timeouts.** Every "wait for element" has a timeout and a fallback mount point or a no-op.
8. **Idempotent controllers.** Navigations can fire twice; every mount checks for an existing `[data-cw-root]` and reuses it.
9. **Version-pinned fixtures.** Fixture snapshots carry a capture date; a failing parser test tells you *when* YouTube changed.
10. **Two duration sources.** Either one can fail without the wall losing its badges (D5).

---

## 14. Milestones

Each milestone ends in a loadable, demoable extension. **Milestones are built one at a time, in order** (D26): the next one starts after the previous one's pull request has been reviewed and merged.

| # | Milestone | Deliverable | Acceptance |
|---|---|---|---|
| **M0** | Spike & fixtures (≈1–2 days) | Capture kit that sanitises in the browser; captures logged out first, then the logged-in and ad-profile captures by the owner; sanitiser + CI check; sanitised fixtures; `adapters.ts` first draft. Spikes: ad-state signals; duration benchmark (endpoint vs HTML, logged in and out, from a content script); loop with Autoplay on; time between first `playing` and classification, cold and in-app; `yt-navigate-finish` shape on `/watch`; logged-in shelves and expanded guide; stripping the `cw_src` marker at `document_start` without disturbing YouTube's own navigation; YouTube's redirect from the bare domain to `www` | All **spike** rows in §7 resolved to verified/changed; D5's order and limits fixed by numbers; no raw capture in the repository |
| **M1** | Skeleton, routing, harness, CI | Vite/CRXJS project with IIFE content scripts, manifest, DNR rules, bridge, router, ShortsGuard, hide-by-default CSS, options page scaffold; mock-YouTube harness; GitHub Actions; interfaces written down as types (§6) | In the harness: `/shorts/<id>` never renders the Shorts player in any URL shape or service-worker mode, cold or in-app; `/shorts` → home; guide entry and shelves hidden with no flash. CI green on the pull request |
| **M2** | Cooldown core + watch page | CooldownStore with claims, Gate, classification, ad check, loop, interstitial | Opening a Short starts a 30s cooldown; a second Short within it is blocked and auto-resumes in the visible tab only; Shorts opened in other tabs beforehand are blocked too; a late-classified Short is blocked within about a second; long-form is never paused, delayed or looped; the cooldown cannot be set or stored below 30s |
| **M3** | Wall on home | Parsers, Wall component, HomeController, overlay | Home shows one wall where the first shelf was, greyed, with overlay during cooldown; every native Shorts shelf hidden; clicking an item → full load of the watch page with `cw_src=wall` |
| **M4** | Duration pipeline | DurationService with both sources, cache, badges, settle-and-reorder | Badges appear within about two seconds on a normal connection; ✓ first after settle; the wall unlocks once, after the reorder; with the endpoint failing, the fallback still fills the badges; cache makes a reload instant |
| **M5** | Wall on watch sidebar | ShelfService cache, mount atop `#secondary`, strip native sidebar shelves | Sidebar wall present on short-form watch pages and absent on long-form ones; recommendations intact beneath; wall removed when the tab moves on to a long-form video |
| **M6** | Hardening | Cross-tab tests, idempotency, probe panel, layout toggles, redirect fail-safe (probe and bounce counter), perf pass (no layout thrash, <50ms per nav), a11y (focus order, `aria-disabled`, reduced-motion) | Live checklist green on two profiles (one that receives ads); unit coverage on shared/ ≥ 80%; a simulated bounce of either shape trips the fail-safe and nothing loops; reopening or reloading a link does not trip it |
| **M7** | Store release | Icons, listing copy, screenshots, privacy policy, version 1.0.0 | Package and listing ready; submitted to the Chrome Web Store by the owner |

Rough total: 3–4 weeks part-time.

---

## 15. Risks and mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| **YouTube stops serving Shorts on `/watch`** (redirects them back to `/shorts`) | Low | Fatal to the approach; without a guard, every Shorts link ends in a redirect error or a loop | The redirect fail-safe suspends the redirect automatically and tells the user (§13); the extension's own requests never follow redirects (§5). The design would then need a new home for Shorts |
| YouTube renames renderers / selectors | High (every few months) | Wall or removals break | Adapter isolation, key-search parsing, layout toggles, fixture tests that pinpoint the change |
| YouTube's service worker starts answering `/shorts` navigations itself | Low–Medium | The network redirect is bypassed with no error | Rules cover `xmlhttprequest` as well as `main_frame`; URL guard at `document_start` (§4.1, §7.4) |
| YouTube changes how a tile click navigates, so click interception misses it | Medium | The Shorts player flashes before the guard replaces it | URL guard on `yt-navigate-start` is the backstop; the DNR rule still covers every full load |
| Ads: the ad check misreads the player | Medium | Cooldown starts on an ad, or an ad is looped or paused | Two independent signals (adapter ad check + duration match) before any player action. M0 saw both signals on an ad that could not load (§7.1); a playing ad is still to be seen (Appendix C). M6 live check on a profile that receives ads (D20) |
| Player endpoint changes, is rate-limited, or refuses the request | Medium | Lookups slow down | Fallback to the watch-HTML scrape; circuit breaker; cache (D5) |
| Duration lookups are slow on a poor connection | Medium | `?` badges at settle | 4s settle cap with late results filling badges in place; permanent cache; the fallback costs about 130 KB on the wire per Short, and its real cost is reading some 0.9 M characters to reach the length (§8.5) |
| YouTube rate-limits or serves consent/bot pages to rapid fetches | Low–Medium | Durations resolve to `?` | Treat as UNKNOWN (fail open), back off exponentially, cache negatives for 1 day |
| `yt-navigate-finish` detail shape differs from expectation | Low (verified on `/watch` 2026-12-23, signed in and out) | Classification falls back to heuristics | Fixtures pin the shape; heuristic fallback (vertical + ≤180s) plus origin marker; the bridge reads it in the page's world, so cloneability does not matter |
| Classification arrives late on an in-app navigation | Low–Medium | A Short plays for more than a second before the block | Measured 2026-12-23: 0.3 to 0.4 s after the first `playing`, on three navigations on a fast connection (§7.3). Known Shorts are blocked before the first frame; the element's own metadata is available at `loadedmetadata` as a fallback signal |
| Looping alone does not stop the advance when Autoplay is on | Unknown (untested) | A Short's page advances to another video | With Autoplay off the loop held (2026-12-22, 2026-12-23). Autoplay is switched on by default in a browser that is not signed in (lab, 2026-12-23), so the case that is still open is the default one (Appendix C). Page-local cancel of the advance; never the Autoplay setting (D22) |
| A Shorts shelf appears on Subscriptions or beside a video in markup nobody has seen | Medium | The shelf's tiles are hidden and its heading stays, or the shelf shows | Rules tied to the page plus a catch-all on the verified tile (§4.7); the parser finds Shorts items by key; live checks in M5 and M6 |
| MAIN-world script conflicts with YouTube's own JS | Low | Page errors | Script only adds listeners and reads globals; no globals of its own besides a namespaced relay |
| Interstitial fights YouTube's autoplay and causes stutter | Medium | Jank | Pause-guard on `play` events, overlay hides the video frame, resume only after cooldown |
| Store review rejects MAIN-world or DNR usage | Low | Delay | Minimal permissions, clear single-purpose description, privacy policy states no data leaves the device |
| User circumvents via channel pages / search (v2 gap) | Expected | Reduced efficacy, not breakage | Documented as v2; clicks there are still intercepted and the gate still catches the *watch* regardless of entry point |
| Private data from a capture reaches the public repository | Low | Cannot be undone | Sanitise in the browser, allowlist sanitiser, CI check, rules in CLAUDE.md §4 |

---

## 16. Chrome Web Store checklist (M7)
- [ ] Single-purpose description matches behaviour exactly (routing, wall, cooldown).
- [ ] Privacy policy: no data collected or transmitted; all storage local; requests go only to youtube.com, from the page, with the user's own session. It also states that the extension adds a marker parameter (`cw_src=shorts` or `cw_src=wall`) to YouTube watch URLs it opens, which YouTube can see and which carries no personal data.
- [ ] Permissions justification text for `storage`, `declarativeNetRequestWithHostAccess`, host permission.
- [ ] Icons 16/32/48/128, 1280×800 screenshots (home wall, interstitial, options), taken on a logged-out or test profile.
- [ ] Semantic versioning; CHANGELOG.
- [ ] Options page reachable from extension menu; layout features toggleable; the listing says plainly that the redirect, cooldown and loop cannot be switched off and that the cooldown cannot go below 30 seconds.
- [ ] Reduced-motion and keyboard navigation verified.

---

## 17. Remaining small decisions (defaults chosen, change if you disagree)
1. **Splash copy set** for the overlay/interstitial: 4–6 short lines, rotating. Draft in M3.
2. **Badge format:** `m:ss` + icon; colour-blind safe (icon shape carries meaning, not just colour).
3. **Interstitial auto-resume** (D16) vs requiring a click. Default auto-resume in the visible tab; flip after dogfooding if it feels like a reward.
4. **Shelf cache TTL** 10 min (D17). Could be "until the next homepage visit" instead.
5. **Debug mode** flag in options that logs probe results and cooldown transitions to the console.
6. **Wall contents on home:** every Short in the page's initial data across shelves, de-duplicated, capped at 24. The alternative is the first shelf only (9 items in the logged-out test). To be judged by eye in M3.
7. **Cooldown upper limit:** 600 seconds, unchanged from revision 1. The floor is fixed at 30 (D23); the ceiling is only a sanity limit.
8. **Layout toggle semantics:** switching a layout feature off brings back YouTube's own element (§9). The alternative is "off means nothing is shown there".
9. **Settle cap** 4 seconds (D14). Confirmed by the M0 benchmark: at the measured rate a wall of 24 uncached items needs about a second through the endpoint, so the cap only cuts in when lookups fail or the connection is slow (§8.5).
10. **A Short blocked after a brief play restarts from 0:00** when released (4.5), rather than resuming from where it was paused.
11. **The wide guide's Shorts entry before the bridge has marked it** (new in M0, §4.7). The entry cannot be told from the "more" entry by a stylesheet rule: both have an anchor that is not a link. Default: the stylesheet hides every entry of the wide guide whose anchor is not a link, and the Remover releases the ones the bridge did not mark as Shorts. Shorts never flashes; the "more" entry appears a moment late. If the bridge reports nothing within two seconds, all of them are released, so a YouTube change can cost the hiding of the Shorts entry but never a guide entry. The alternative is to hide nothing until the mark is set, which lets the Shorts entry show for a moment on every page load with the wide guide. To be built in M1 and judged by eye.
12. **Where the sidebar wall sits when other panels stand above the recommendations** (new in M0, §7.2). Default: the top of `#secondary-inner`, above every panel (§8.2). The alternative is directly above the recommendations. To be judged by eye in M5.

---

## Appendix A. Review of 2026-12-22: findings and where they landed

| Finding | Outcome | Sections |
|---|---|---|
| H1 Cooldown enforced once per page load | Standing gate at play time, claims, visible-tab resume | D4, D16, D18, §4.2, §4.5, §8.4 |
| H2 Link rewriting and router-handled wall links do not work | Click interception is primary; full page loads; origin in the URL; link rewriting dropped | D13, D19, §4.1, §8.2 |
| H3 Ads not modelled | Ads are not views; ad check before any player action; M0 spike | D2, D20, §4.5, §4.6, §7.1, §15 |
| M1 Redirect rule corrupts URLs with a query | Two rules, query re-emitted | §10 |
| M2 Single-layer cold-load redirect | `xmlhttprequest` type added; URL guard at `document_start`. The proposed user toggle for the redirect was dropped by D23; `updateEnabledRulesets` serves the redirect fail-safe instead. Because the rules now cover requests as well as navigations, the extension's own requests never follow redirects | §4.1, §5, §7.4, §8.6, §10, §13 |
| M3 Duration lookup heavy and blocking | Layered sources, 4s settle cap, benchmark in M0 | D5, D14, §4.3, §8.5 |
| M4 Hiding depended on `<body>` classes | Hide by default, opt-out classes on `<html>` | D25, §4.7 |
| M5 Default build loads content scripts asynchronously | `.iife.ts` entries | D8, §10, §11 |
| M6 Clicking the Autoplay switch | Removed, with the reason on record | D6, D22, §4.6, §7.2 |
| M7 Playback before the interstitial decision | Unknown videos are never held; block within about a second; known Shorts blocked before the first frame | D7, D21, §4.5 |
| P1 Wall has no end state the extension controls | Not adopted; recorded as a fallback | D24, §2 (v2) |
| P2 Sidebar wall beside every video | Wall only on short-form watch pages | D1, D10, §2, §4.6, M5 |
| P3 Protections weakened in one click | 30-second floor; no off switch for the core protections | D23, §9, §13, §16 |
| L1 Label-based selectors | Selectors by link target and structure | §4.7, §7.2 |
| L2 Several Shorts shelves on home | One wall from all initial shelves; all native shelves hidden; no-shelf case defined | §4.7, §8.1, §17.6 |
| L3 Worker assumed long-lived | Worker holds no state and does no fetching | §5, §6, §9 |
| L4 Two names for the cooldown record | `{ until, videoId, claimId }` everywhere | §4.2, §6, §9 |
| L5 Unlock before reorder; late results undefined | Unlock once after the reorder; late results badge-only | D14, D15, §4.3 |
| L6 Wrong reason for the bridge | Reason corrected; bridge kept | §5 |
| L7 Install warning from `declarativeNetRequest` | `declarativeNetRequestWithHostAccess` | §10, §16 |
| L8 Missing fatal risk; outdated premise | Risk and redirect fail-safe added; premise corrected; logged-out captures first | §7, §13, §15, M0 |
| Process: testing assumed a human at every step | Mock-YouTube harness and CI from M1; human steps named | §12, §14 |
| Process: parallel milestones | Milestones are sequential | D26, §14 |
| Process: public repository | Strict sanitisation rules | §12, CLAUDE.md §4 |

Three things in this revision go beyond the letter of the review and are called out for that reason: the origin marker is provisional and the player data can overturn it (D7); requests to YouTube moved from the background worker to the content script, with caches read straight from storage (§5); and the redirect has an automatic fail-safe in place of a user toggle (§13).

## Appendix B. What was verified, and how

Rows marked Lab, Live, Build or "Read from the live script" are from 2026-12-22. "Lab" = Chromium 159 (headless) with an unpacked test extension and a local stand-in for youtube.com. "Live" = real YouTube in a logged-out browser, no extension installed. "Build" = a minimal project built with CRXJS 3.0.0 and Vite 8.4.5.

Rows marked "Kit" are from 2026-12-23: the capture kit (`tools/capture-kit`) on real YouTube in Chromium 159 (headless), logged out, in a profile that had never opened YouTube, from a data-centre network, seven runs. "Kit 0.2.0" is one more such run that evening with the reworked kit, in which watch pages loaded but could not play. "Probe" is a separate logged-out look at the same pages from the same place, reading element and attribute names only.

Rows marked "Owner" are from 2026-12-23 as well: the kit's owner build (0.1.0) in Chrome on the owner's network, one run signed in and one run signed out in a new profile.

Only sanitised reports left those browsers. The fixtures in `test/fixtures` were built from one of the lab's reports and from the owner's two.

| Claim | Method | Result |
|---|---|---|
| The rules in §10 redirect every Shorts URL shape and keep the query | Lab | Pass: plain, with query, share link, `http://`; bare domain and `m.` host once redirected to `www` (the stand-in imitated YouTube's redirect) |
| Same, for links clicked on another site, new tabs and `window.open`, with `declarativeNetRequestWithHostAccess` | Lab | Pass |
| Revision 1's single rule on a URL with a query | Lab | Fails: `…&cw_src=shorts?si=…` |
| Redirect when a service worker controls the site | Lab, five worker types | Redirected: no handler, non-responding handler, navigation preload, pass-through fetch (needs `xmlhttprequest`). Not redirected by the rules: generated response |
| URL guard at `document_start` | Lab | Catches the generated-response case, `/shorts/<id>/extra` and non-11-character ids |
| `CustomEvent.detail` in the isolated world | Lab | Readable when cloneable; `null` with a function, DOM node or promise inside; 62 ms per access at 4 MB |
| `document.body` at `document_start` | Lab | `null`; `document.documentElement` exists |
| Request headers: content script vs extension worker | Lab | `POST` from a content script: `Origin` youtube.com, same-origin, cookies. From the worker: `Origin` `chrome-extension://…`, `Sec-Fetch-Site: none`, cookies |
| YouTube bouncing a Short from `/watch` back to `/shorts` with an HTTP redirect (the fatal risk in §15) | Lab | A navigation stops after 20 requests with Chrome's redirect error, and no content script runs on that page. A `fetch` that follows redirects does not stop: over 1,000 requests in two seconds, until aborted. With `redirect: 'manual'` it is one request, reported as an opaque redirect |
| Redirect fail-safe prototype (§13) | Lab | The probe told a bounced Short from an ordinary video; a bounce from page script was counted by referrer and stopped after five hops; `updateEnabledRulesets` switched the rules off and back on; opening one link four times and reloading it four times did not trip it; the routing cases above still pass with a guard that reads the stored flag first (7 to 10 ms at `document_start`) |
| CRXJS output for `document_start` content scripts | Build | Async loaders and web-accessible chunks by default; standalone files with `.iife.ts` |
| A Short opened at `/watch?v=<id>` | Live, four Shorts | 200, not redirected, regular watch page, `isShortsEligible: true`; also with `cw_src` and share parameters appended |
| Rewriting a Shorts tile's links changes where a click goes | Live | No: YouTube still opened `/shorts/<id>` in-app |
| A plain injected link to `/watch` is handled in-app | Live | No: full page load |
| A capture-phase click handler stops YouTube's navigation | Live | Yes, for a tile's title, its thumbnail, its non-link area (forwarded as a synthetic click) and the guide entry: no navigation event fired |
| `loop = true` on a Short's watch page | Live | Wraps to 0 with no `ended` event and no navigation. Autoplay was off |
| Home shelf data and selectors | Live | Two Shorts shelves in the initial data, 9 items each; `[is-shorts]` selector matches both; no duration in item data |
| Duration sources | Live | Watch HTML: 1.26–1.36 MB parsed, about 130 KB on the wire, 0.6–0.9 s. Player endpoint: 46 KB parsed, 12 KB on the wire, 0.16 s (one sample) |
| How YouTube's worker answers `/shorts` navigations | Read from the live script | Navigation-preload response when present, else its own fetch |
| YouTube's own redirect from the bare and the `m.` domain to `www` | Kit, with the rules of §10 loaded | `youtube.com/shorts/<id>`: 301 to the same path on `www`, then rule 1. `m.youtube.com/shorts/<id>`: 302 to `www` with an `app` parameter, then rule 3, parameter kept |
| The rules of §10 on live YouTube, with YouTube's worker in control | Kit, with the rules of §10 loaded | Rule 1 matched `/shorts/<id>` and rule 3 `/shorts/<id>?…`, as `main_frame`, before and after the worker controlled the page. `/shorts` went to the home page by rule 2. `/shorts/<id>/extra` matched no rule and YouTube answered 404. Rules off: the Shorts player loaded. The watch page behind the redirect could not be looked at (see the row on watch pages) |
| Home page of a browser without watch history | Kit | No feed: about 16 KB of page data, no video, no Shorts shelf, an empty `ytd-rich-grid-renderer` and a prompt to search |
| Search page: Shorts shelves and items | Kit | 15 items in three `gridShelfViewModel` shelves; id, title, thumbnails and accessibility text on all 15, a view-count field on none; in the page three `grid-shelf-view-model` elements with five tiles each, every tile matched by the tile selector. Ordinary result rows can be Shorts too |
| A duration inside a Shorts item | Kit, compared with 14 looked-up lengths | No. The one field whose name suggests it, `inlinePlayerData.maxPlaybackLengthSec`, is the same on all 15 items and shorter than every real length |
| Guide, wide and narrow | Kit, window 1600 px wide | Wide guide shown by default, 16 entries, the narrow one not in the page until the guide button is pressed (then 4 entries). The wide Shorts entry is not a link; nor is the "more" entry. Both Shorts entries are recognised by their data. The button pressed twice left the guide as it was |
| The watch layout outside watch pages | Kit | `#movie_player`, its video element, `#secondary #secondary-inner` and the sidebar results element exist on the home, search and subscriptions pages |
| Navigation events | Kit | Start and finish details as in §7.1, both cloneable. Going back in history: `yt-page-data-fetched`, `yt-page-data-updated`, `yt-navigate-finish` with `fromHistory: true`, and no `yt-navigate-start` |
| Player endpoint from a content script (isolated world) | Kit, 10 to 15 Shorts per run | Status 200 on all, 8 to 14 KB, length and Shorts flag on all but one. About 100 ms one at a time, about 150 ms at four or eight at once |
| Watch pages from a data-centre network | Kit | A full load of a watch page is answered with a 302 to a bot check on another site; an in-app navigation to a watch page starts and never finishes; a watch-page lookup from the content script is an opaque redirect. The kit does not touch the bot check: it gives the step up and goes on. No watch page played in the lab |
| A non-English interface | Kit, one run with the browser set to German | Same data keys, same selector matches, same guide icons, both Shorts entries found. The item's accessibility text has another form, which nothing relies on |
| The kit's export guard on live data | Kit | One false alarm in the second run: an ordinary word on the page that is also the tail of one of YouTube's field names. Fixed by counting a page string only where it stands alone. No refusal in the five runs since |

| Home page, signed in | Owner, signed in | Two Shorts shelves of nine in the page data, both with the Shorts icon, among ordinary videos. Id, title, thumbnails and accessibility text on all 18 items, a view count on none, no duration. In the page two `ytd-rich-shelf-renderer[is-shorts]`, each in its section, five tiles rendered per shelf and none hidden; the other four are in the data already |
| Guide, signed in | Owner, signed in | As logged out: the wide guide first, its Shorts entry not a link and recognised by its data; the narrow guide after one press, its Shorts entry a link; a second press put the guide back |
| Subscriptions page, signed in | Owner, signed in | No Short in the page data and no link to one in the page. A list of `shelfRenderer` sections, no rich grid |
| Player endpoint against the watch page, from a content script | Owner, signed in | Endpoint: 10 of 10 answered with length and Shorts flag; 129–147 ms one at a time, 152–199 ms at four at once; 9,000–11,500 characters. Watch page: 3 of 3; the length after 606–730 ms and about 880,000 characters; one page read to its end, 1.5 M characters in 0.84 s |
| A Short on `/watch`, playing | Owner, signed in | Played in the regular watch layout on a full load with the marker, a full load without it and an in-app navigation; `isShortsEligible: true` each time; canonical link `/shorts/<id>` |
| Stripping the marker at `document_start` | Owner, signed in | Read and stripped 0.22 s into the load, `history.state` still null. No marker in the address afterwards, no reload, no navigation that nobody had asked for, and none after going back to the page |
| `loop = true` on a Short's watch page | Owner, signed in, Autoplay switched off | The video wrapped to 0:00 after 2.7 s; no `ended` event, no navigation, the address unchanged, `loop` still set six seconds on. With Autoplay switched on: not tested yet |
| First `playing` against the classification | Owner | Full loads: `ytInitialPlayerResponse` defined 0.65–0.75 s in; first `playing` at 0.86–1.5 s signed in and at 5.1 s signed out; the page's first `yt-navigate-finish` at 0.97–1.05 s. In-app, signed in, three navigations: `playing` 0.19–0.36 s after `yt-navigate-start`, `yt-navigate-finish` with the player data at 0.57–0.69 s, so 0.30–0.40 s after `playing` |
| Navigation events on `/watch` | Owner | Finish detail as in §7.1, cloneable in 7–11 ms at 0.7–1.2 M characters. Going back to a watch page: the full sequence with `yt-navigate-start`, and `fromHistory: false`. `yt-page-data-fetched` carries the same player data at most 1 ms earlier. The `<video>` element is the same before and after, and its `loop` was cleared by the navigation |
| Recommendations of a watch page | Owner (five pages), Kit 0.2.0 (two) | No Shorts shelf, tile or link in any sidebar, in the data or in the page |
| A search without a Shorts shelf | Owner, signed out | The search that gave the lab three shelves gave a new profile on a home network none: 18 of its 20 rows were Shorts listed as ordinary results. Kit 0.1.0 takes its Shorts from shelves only, so that run left its Shorts steps out; 0.2.0 takes them from such rows too |
| An ad that is due and cannot load | Kit 0.2.0 | The player data lists the ads. `ad-showing` and `ad-interrupting` on the player root for about 28 s; the element's duration differs from the content's until they clear; `getAdState()` stays at −1. No ad played in any run of 2026-12-23 |
| Autoplay's default | Kit 0.2.0 | Switched on, in a logged-out browser that had never opened YouTube |
| Page element by kind of page | Probe | `ytd-browse[page-subtype="home"]`, `ytd-browse[page-subtype="subscriptions"]`, `ytd-search[page-subtype="search"]`. After an in-app move the earlier page's element stays in the document, not displayed; going back shows it again |
| The kit in the owner's hands | Owner | Two reports, of 29 and 9 samples, with no refusal by the export guard. Both passed the final check again with the repository's own tools before anything was imported |

Not verified on 2026-12-22: anything on a logged-in account (home, subscriptions, sidebar shelves, the endpoint), ads, loop with Autoplay on, non-English interfaces, the expanded guide, the timing between first `playing` and classification, YouTube's own redirect from the bare and `m.` domains to `www`, stripping the marker at `document_start`, and the extension itself on live YouTube. These are M0's job. The Kit, Probe and Owner rows above settle all of them but four: a playing ad, the loop with Autoplay on, a Shorts shelf on Subscriptions or beside a video (none was served), and a non-English interface on watch pages. The extension itself does not exist before M1. Appendix C says what is still open and what a further run can settle.

## Appendix C. Milestone 0: what the results changed, and what is still open

Status of 2026-12-23, after the lab's runs and the owner's first two runs (signed in, and signed out in a new profile).

### What changed in this plan

| Finding | What it changes | Sections |
|---|---|---|
| The wide guide's Shorts entry is not a link, and neither is the "more" entry (logged out and signed in) | The entry is found through its data in the MAIN world and marked for the stylesheet. Hiding it is no longer a pure stylesheet rule; how the moment before the mark is covered is an open small decision | §4.7, §5, §6, §7.1, §7.2, §17.11 |
| A browser without watch history gets a home page without a feed | "No Shorts shelf in the initial data" is a normal case, not an error. The capture kit takes its Shorts from one search when the home page has none | §7, §8.1 |
| The player, its video element and the sidebar container exist in every document | Their presence never says "this is a watch page". The page kind comes from the URL and the navigation events | §7.2 |
| A page that YouTube brings back from its own store sends no `yt-navigate-start`; going back to a watch page is an ordinary navigation with `fromHistory: false` | Nothing waits for a start event before acting on a finish event; the URL guard also listens to `popstate`; `fromHistory` is not read as "the Back button" | §7.3, §8.3 |
| The player endpoint answers a content script's request, signed in and out; every answer says `UNPLAYABLE` and still carries the two fields; one answer in the lab had neither | The endpoint stays the first source (D5). Only the fields are read. An answer without a length is a miss for that video and one failure towards the circuit breaker | §7.1, §8.5 |
| The lookup numbers | D5's order stands. The endpoint's timeout goes from 4 s to 2 s; four at once, and two at once for the fallback, stand; the settle cap of 4 s stands | D5, §8.5, §17.9 |
| On a full load the player data is in the page 0.2 to 0.75 s before the first `playing`, and the page's first navigation event comes later than that | On a full load the bridge classifies from `ytInitialPlayerResponse` the moment it is defined, not from the event | §4.6, §8.2 |
| On an in-app navigation the classification follows the first `playing` by 0.3 to 0.4 s, and nothing earlier carries it | D21's budget of one second holds as designed | D21, §4.6, §7.3 |
| Stripping the marker at `document_start` disturbs nothing; the server echoes the marker into the first navigation event | The Router's marker handling stands as designed. Nothing reads the marker from the event | §4.1 |
| A home shelf holds nine items in its data and renders five | The wall is filled from the data, never from the rendered tiles | §7.1, §7.2 |
| No Shorts item carries a view count, on the home page or the search page; a thumbnail can be square | The wall shows a view count only where the field exists, and crops its pictures | §7.1, §9 |
| A browser that is not signed in gets player data without a combined format | Orientation is read from either list of formats | §7.1 |
| No Shorts shelf was served on Subscriptions or beside a video; the Subscriptions page was not built like the home page | Their hide rules cannot rest on a shelf element that was seen: rules tied to the page, plus a catch-all on the verified tile | §4.7, §7.2, §15 |
| Each kind of browse page has a page element of its own, and earlier ones stay in the document | Hide rules are tied to a page by that element, with no script | §4.7, §7.2 |
| Other panels can stand above the recommendations in the sidebar | Where the sidebar wall sits is a small decision for M5 | §7.2, §17.12 |
| Search results list Shorts both in shelves and as ordinary rows, sometimes as rows only | Nothing in v1, where search is not a wall surface. Recorded for v2: the tile selector alone does not find every Short on that page. The kit (0.2.0) takes its Shorts from rows when there is no shelf | §7.1, §7.2 |
| A field named like a duration exists in search items, and is not one | "Item duration: not present" stands | §7.1 |

### What the adapters and the tools already do about it

- `isGuideShortsEntry(data)` in `src/yt/adapters.ts` recognises the Shorts entry of either guide by its icon or its endpoint.
- `summarizeNavigation` returns `fromHistory` and the target address next to the page type, the video id, the player summary and the page data.
- `summarizePlayerResponse` reads the orientation from either list of formats, and `isShortForm` applies D7.
- `KEYS.shelfContainers` covers the search shelf (`gridShelfViewModel`), and `SELECTORS.searchShelf` its element.
- `SELECTORS.homePage` and `SELECTORS.subscriptionsPage` name the page elements, and `SELECTORS.watchSidebarShorts` is the catch-all for Shorts items in the recommendations.
- `test/fixtures.test.ts` pins all of the above to the 27 fixtures: ten from the lab, twelve from the owner's signed-in run, five from the owner's signed-out run.
- The capture kit, from 0.2.0: takes its Shorts from ordinary result rows when a search has no shelf; in a browser that is not signed in, switches Autoplay on for the loop test if it is off, and back afterwards; looks for an ad on up to five more videos; and says in the report when a page's ad fields were emptied or replaced, which is what a browser that blocks ads produces.

### Still open, and which run settles it

One more run with the capture kit (0.2.0 or later) settles all three: signed out, in a profile where nothing blocks ads, on the owner's network.

| Open | Section | Why the first two runs could not settle it |
|---|---|---|
| Ad state on an ad that plays: whether `playing` fires during it, and how the ad classes and the element's duration change when it ends | §7.1, D20, §15 | No ad played in either run. The lab saw an ad that was due and could not load, which shows the signals and not the handover |
| Loop with Autoplay on, with the no-loop control | §4.6, D22, §15 | Signed in, the loop was tested with Autoplay off, and the control is only run signed out. The signed-out run found no Short to test with |
| Lookup numbers for a browser that is not signed in, on a home network | §8.5 | The same: no Short in the signed-out run |

Closed without the element having been seen, because no run can make YouTube serve it: a Shorts shelf on Subscriptions, and one in the recommendations of a watch page. Their rows in §7 are **changed**, with rules that do not need the missing element, and the live checklists of M5 and M6 look for both.

Not covered, by design: a non-English interface on watch pages (the kit changes no language setting), and the extension itself on live YouTube, which does not exist before M1.
