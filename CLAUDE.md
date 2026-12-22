# Simple Development Rules

- [me] refers to Anders, the prompter, and [you] refers to you, Claude. I will maintain a high-level direction and coordination for the program, but it is up to you to implement the code.

## 1. Safety & Collaboration

- Only interact with the github repo associated with this project
- When working on a new feature, always implement it on a new Git branch
- You may merge to main only upon review and approval
- When human user-testing is valuable for a feature, loop me in for testing and refinement; use your discresion to separate the hard-testable features from taste-based or soft-testable features, and test on your own where objective measures are reliable
- Do not hesitate to ask if you require additional permissions or for me to set up a local testing environment

## 2. Organization

- Ideally, we will merge to main after each milestone
- For simplicity, work on one milestone at a time, in order; do not run different milestones in parallel
- You may make as many commits and sub-branches as you desire as long as they stay organized and do not touch main
- Maintain a high-level bare-bones DEVLOG.md of the features implemented in each milestone

## 3. Agential Resource Managment

- Run all coding threads on max compute with the strongest model. For other tasks, use your judgement.

## 4. Data Sanitization

This repository is public. Treat everything captured from YouTube or from a browser session as private until it has been sanitized.

- Never commit raw captures: page HTML, `ytInitialData`, player responses, event payloads, network logs or HAR files, console output, or screenshots taken from a real session. Keep raw captures outside the repository folder, or in a git-ignored folder that is never pushed, and delete them once the fixture exists
- Capture logged out whenever the data exists logged out. Capture from a logged-in session only when a task cannot be done otherwise, and only after [me] has agreed to that capture
- Build fixtures with the allowlist sanitizer, never by deleting fields by hand: a fixture keeps only the keys that a parser or test reads, and everything else is dropped
- Replace every value that is kept with synthetic data: video ids, channel ids and handles, titles, channel names, view counts, thumbnail and other URLs, and all free text. A synthetic id keeps the real shape (11 characters for a video id) but must not be a real id
- Nothing taken from a capture or a browser session that identifies a person, an account, a device or a session may appear in any file, commit message, pull request, issue, log or DEVLOG entry. That covers names, emails, avatars, account and channel ids, cookies, auth and session tokens, API keys, `visitorData` and other client or device identifiers, tracking parameters, signed or expiring URLs, IP addresses, location, and anything that reflects an account's history, subscriptions or recommendations
- Do not add personal details of [me] or of anyone else (email address, location, account details) to any file, commit message or pull request
- Screenshots and recordings must come from a logged-out or dedicated test profile and show no personal recommendations, history or account details
- Give every fixture a header with its capture date, whether it was captured logged in or logged out, and the sanitizer version
- CI must fail when a fixture contains a forbidden key or pattern. Fix a failure in the sanitizer or the fixture, never by weakening the check
- If private data is ever committed or pushed, stop and tell [me] at once. Treat the data as exposed, and do not rewrite history without approval
