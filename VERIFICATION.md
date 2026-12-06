# What was verified, and where

Orkardch was built and tested in a **Linux container (Node.js 22) with no internet access**, not on
an Android phone and not with your real TunnelR. This page says exactly what that does and does not
prove, so you know what to confirm on your phone.

## Automated tests (`npm test`): 181 tests, all passing, no internet needed

| Area | What is proven |
|---|---|
| Hashing | known SHA-256/SHA-1/MD5 vectors; empty file; a 160 MB file hashed in a stream with bounded memory; source files never modified; cancel works |
| File forensics | type from contents (renamed files, ZIP/Office/ODF refinement); EXIF (little and big endian, GPS, orientation, dates and time zones); PNG chunks; PDF info, XMP, encryption; Office/ODF properties; truncated, corrupt, junk and decompression-bomb inputs; export withholds GPS, paths and personal details by default |
| Network engine | IP classification (private, loopback, reserved, mapped, IPv6, malformed); DNS found/missing/NXDOMAIN/failed kept distinct; Termux-style resolver failure falling back to DNS-over-HTTPS; RDAP, Team Cymru and certificate-log parsing; local-server TCP/HTTP checks; a live TLS handshake with a self-signed certificate; active checks refused without authorization |
| Offline mode | zero `fetch` calls, zero DNS queries, and no TLS/TCP/HTTP connections in every network-facing module; friendly messages in the UI |
| Network layer | timeouts, bounded retries, per-host rate limiting, cache hit/expiry/clear/bypass, size limits, secret redaction in logs |
| Web intelligence | provider parsers (Wikipedia, GDELT, DuckDuckGo, Brave); bot protection, rate limits and missing keys reported per source; real URLs, publishers and dates retained and labelled; failed pages keep URL and reason; de-duplication; archive captures; comparison; exports |
| Evidence correlator | record validation; evidence immutability; import; guarded delete; archive integrity hash; exact vs structural vs fuzzy links with cautions; contradictions with both sides; repeated claims **not** counted as independent until shown; derived copies; text graph widths |
| Reports | four formats; required sections; sensitive withholding; secret redaction; XSS-safe, self-contained HTML with a blocking CSP |
| TunnelR adapter | not-found handling; discovery by name/package/Git remote; read-only inspection (file snapshot proves nothing changed); `.env` and key files never read; command splitting refuses shell operators; nothing launches without confirmation; foreground exit codes; background start/monitor/stop; immediate failures shown unchanged |
| Mother | every lesson covers the nine teaching points; every prompt in the app has context help (a test scans the source for step ids); every result kind has an explainer; errors explained; TunnelR lesson contains only inspected facts |
| Navigation and robustness | the real program run as a separate process: banner, menu, invalid/empty/hostile input, end of input, Ctrl+C, aliases, `--doctor`, `--offline`, ASCII/narrow screens, damaged settings, closed pipes; launcher install/uninstall from any folder |
| Real terminal | the program inside a pseudo-terminal: colours, raw-mode Ctrl+C, and handing the terminal to a child process (TunnelR fixture) and back |

Measured here: about 95 ms and 56 MB to reach the menu (bare Node.js is 41 MB); 96 MB peak while hashing
a 160 MB file; no module code is loaded until it is opened.

### The dashboard (added in 1.1.0)

| Area | What is proven |
|---|---|
| Server | binds 127.0.0.1 on a dynamic port; key required (wrong key refused); wrong `Host` refused; strict CSP with no `unsafe-inline`; the tile host appears only when tiles are on and online; static whitelist (traversal attempts get 404); JSON-only POSTs; oversized body gets a clear 413 |
| Lifecycle | lock file with owner-only mode; a second launch shares the running dashboard; stale lock after a hard kill is replaced and a new key issued; quitting closes the port and removes the lock; the other tools never start a server (all tested against the **real program**, started as a separate process) |
| Sync | terminal-side changes reach the browser through server-sent events; searches emit an event; investigations are isolated from each other |
| Evidence handling | search, date/website filters, relevance hint; saving twice never duplicates; robots.txt (RFC 9309 matching, 4xx = allowed, 5xx/429 = not fetched, DuckDuckGo skipped when forbidden); page fetch refused without any request being made; retrieval history append-only; saved text de-duplicated |
| Privacy | GPS, local paths and API keys never appear in anything sent to the browser; sensitive points never plotted; people never become entities; location entries need a source and a confirmation |
| Offline | every network action from the dashboard is refused with a clear message and **zero** outside requests |
| Real browser | headless Chromium at 412x915: loads, key stripped from the address, the full research flow (search, highlight, open page, Internet Archive, save), every tab draws, graph links open their evidence, the map plots the sourced point, report downloads, live sync from the terminal, offline banner and disabled search, **no console errors, and the browser only ever contacted the local server** |

## Acceptance checklist

| # | Criterion | Status |
|---|---|---|
| 1 | `orkardch` launches | verified on Linux (launcher tests, real-process tests). **Confirm on your phone:** `sh install-termux.sh` |
| 2 | Banner and menu appear | verified, including ASCII fallback and 28-column screens |
| 3 | Navigation without memorising commands | verified |
| 4 | Mother explains every module simply | verified (all 7 lessons, every prompt) |
| 5 | Hashing works on real files | verified; output cross-checked against the system `sha256sum` |
| 6 | Metadata for supported formats; missing metadata handled | verified on synthetic files built by the tests. Not tried on your own photos and documents |
| 7 | Web results keep real source URLs | verified against mocked providers. **Live results need your phone:** `orkardch --doctor --online` |
| 8 | IP and DNS results come from real lookups | **not verifiable here** (no internet). The code calls the real resolver and services; parsing and fallbacks are tested with realistic mock answers. Run `orkardch --doctor --online` on your phone |
| 9 | Correlation keeps provenance and finds contradictions | verified |
| 10 | Reports export | verified (JSON, Markdown, text, HTML) |
| 11 | Offline mode prevents unintended external requests | verified for every module |
| 12 | TunnelR integration reflects the actual project | **cannot be verified here:** your TunnelR was not available. The adapter reads the real folder at run time and was tested on a synthetic fixture. See [TUNNELR-ADAPTER.md](TUNNELR-ADAPTER.md) for what remains to be connected |
| 13 | Tests pass | 130/130 |
| 14 | Works without paid API keys | verified (no key is needed anywhere) |
| 15 | README matches the implementation | reviewed against the code at packaging time |

## Not tested at all

Android itself (Termux's Node.js build, Android storage permissions, the Termux font and terminal),
macOS and Windows, real-world files and websites, real RDAP/crt.sh/GDELT/DuckDuckGo/Brave/Wikipedia
responses, and the real TunnelR. None of these should block you, and `orkardch --doctor --online`
checks the network side in about a second. If anything misbehaves, press `?` for Mother, then check
the log at `~/.local/share/orkardch/logs/orkardch.log`.

### Additionally not tested (dashboard)

* **Android, Termux and real Chrome.** The browser test used headless Chromium on Linux. Touch is emulated, not a real finger on a real Galaxy A14.
* **Live providers.** Wikipedia, GDELT, DuckDuckGo, the Internet Archive and robots.txt of real sites were simulated. Their real answers can differ from the mocks.
* **OpenStreetMap tiles.** The tile code path exists but was never exercised against real tiles.
* **Pinch zoom** is not implemented (buttons and drag only), so it must not be assumed to work.
* **Performance on large investigations** (thousands of findings) was not measured; the graph shows the 120 best-connected entities.
* **Screen readers and accessibility** beyond basic labels and keyboard focus were not audited.

### Number Intelligence (added in 1.2.0): 29 tests

| Area | What is proven |
|---|---|
| Parser | E.164, country, validity and line type for numbers from 14 countries and the NANP; national input with trunk prefixes and extensions; ambiguity is explained; bad input is rejected with a plain reason; countries without rules say "cannot be determined offline" |
| Providers | success mapping with attribution; bad key, rate limit (Retry-After), server error, malformed answer and filter-ignored answers each reported on their own with a hint; skipped vs disabled; offline makes no request; keys never appear in results, findings or error text; caller-name lookup is never requested; people are excluded from Wikidata |
| Evidence engine | exact matching with no look-alike or fax matches; adjacent numbers on a page; person data ignored; other contact details masked; roles decided by visible rules; people-search and social sites refused; robots.txt obeyed (the forbidden page is never requested); page limit stated; "no search source answered" is never shown as "nothing found" |
| Correlation | an organisation's own page plus a public record corroborate; official complaints plus a crowd-sourced report corroborate; three crowd-sourced sites count as one origin; different organisations conflict and both stay visible; repeated lookups do not duplicate evidence |
| Consent | full lifecycle with a controlled clock (pending, approved, updates, stopped, declined, revoked, invitation expired, session expired, retention); strict coordinate validation (null, empty text and booleans are rejected, never read as 0); update throttling; tokens stored only as hashes; coordinates encrypted at rest; tampered or wrong-key data is never trusted; limits on open invitations and active sessions |
| Consent server | binds 127.0.0.1; serves only the page and consent API (the dashboard and everything else give 404); strict headers; Host check; explicit approval required; an invitation works once; the invitation token cannot send locations; revocation reaches the recipient (410 with a reason); guessing is throttled; unknown and malformed tokens look identical; https-only public addresses |
| Real browsers (two phone-sized contexts) | recipient reads who is asking, why and what is shared; **nothing is approved and no location exists before consent**; approving shows SHARING ACTIVE; the investigator sees Active, Current, accuracy and the position on a map; stopping works; a used invitation offers no way to share; declining and a refused browser permission both leave no location; the investigator revoking ends the recipient's session; a made-up link says it is not valid; no console errors |

**Not tested (Number Intelligence)**

* **Android, Termux, real Chrome, iOS Safari.** Geolocation was emulated by the browser, not measured on real hardware, so the accuracy figures in NUMBER-INTELLIGENCE.md are typical published ranges, not results from this project.
* **Live providers.** FTC, Wikidata, Veriphone, AbstractAPI, Twilio, DuckDuckGo and Brave answers were mocked.
* **A real HTTPS tunnel** and sharing between two real phones.
* **Background behaviour.** Browsers may pause location updates when the screen locks or the page is hidden.
* Performance with large investigations, and screen-reader use.
