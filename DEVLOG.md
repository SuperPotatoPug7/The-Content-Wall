# The Content Wall — Devlog

## V1 (WIP)

### Milestone 0

Spikes and fixtures. One signed-out run on the owner's network is still outstanding: an ad that plays, looping with Autoplay on, and the lookup numbers signed out.

- Toolchain: TypeScript, ESLint, Prettier, Vitest, GitHub Actions.
- Allowlist sanitiser (`tools/sanitizer`) with the fixture check that CI runs (`npm run check:fixtures`).
- Capture kit (`tools/capture-kit`): an unpacked extension that captures and sanitises in the browser, with an export guard, and a self-test against a stand-in for YouTube. Reworked after the owner's first runs (0.2): Shorts taken from ordinary search rows, Autoplay handled for the loop test, a note when ads are blocked.
- First draft of `src/yt/adapters.ts`: selectors, data keys, URL shapes, the ad check.
- Fixtures: 27, all from 2026-12-23. Ten from the lab (logged out), seventeen from the owner's runs (signed in and signed out). Tests run the adapters against them.
- Spike results: `ARCHITECTURE.md` section 7 and Appendices B and C. Settled: home shelves and guide signed in, the navigation payload on watch pages, when the classification arrives, stripping the marker, and the lookup order and limits (D5).

### Milestone 1

### Milestone 2

### Milestone 3

### Milestone 4

### Milestone 5

### Milestone 6

### Milestone 7

## V2
