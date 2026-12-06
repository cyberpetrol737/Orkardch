# Number Intelligence (Orkardch module 9)

Evidence-based phone-number intelligence from **public, legal sources**, plus a **separate, consent-only** way for a person to share their location with you.

> **A phone number alone never reveals where anyone is.** Orkardch does not claim otherwise, anywhere. The only location it ever shows is one the person chose to send, through the workflow below.

## What it does

**Public OSINT (no location involved)**
* **Identification, offline:** country (ITU-T E.164 calling code), international/national formatting, validity against recorded national numbering rules, line type (mobile, fixed, toll-free, premium, VoIP where the plan shows it), region from the area code where one exists, original carrier allocation (Bangladesh and Pakistan mobile prefixes), and portability notes. Every field says what it is based on.
* **Providers and public records:** FTC Do Not Call complaints (US numbers), Wikidata public listings (organisations and places; people excluded), and, with your own keys, Veriphone, AbstractAPI and Twilio Lookup (validity, line type, carrier).
* **Open web:** searches the number in its common written forms, opens the pages **robots.txt allows**, and records exactly where and how the number appears (structured data, `tel:` link, page text), with the short surrounding text. Roles are decided by visible rules: business listing, spam/scam report, or plain mention.
* **Correlation:** duplicates removed; every finding carries its source URL and retrieval time; confidence is rated by evidence quality, not by volume (see "How confidence works").
* **Never:** people-search and data-broker sites, caller-ID databases that harvest contact books, social-network pages, private accounts, leaked data, or names of individuals. A page that attaches the number to a *person* is ignored, not summarised.

**Consent-based location (separate mode)**
* You create an invitation: who is asking, a reason in plain words, and how long (5 minutes up to your limit). You send the link yourself, to a person who has agreed.
* They open it, read who is asking, why, **what is shared** (latitude, longitude, accuracy, time) and **what is not**, and who can see it. Nothing happens until they tap **Share my location** and then allow their browser's own location question.
* While active they see a green **SHARING ACTIVE** banner and a large **Stop** button. It ends by itself on time. If they decline, or the browser refuses permission, **no location is obtained or stored**.
* You see the position on an interactive map with the **accuracy circle**, the last-update time, session status, and whether the reading is **Current** or **Stale**. You can end any session at once; the person's page then tells them it ended.

## Quick start

Terminal: `orkardch`, then **9. Number Intelligence**.
1. **Investigate a phone number** - type it with `+` and the country code (or set a default country in Settings).
2. **Open the dashboard (Numbers tab)** for the full picture: identification, carrier and line, public intelligence, spam and scam, sources and attribution, confidence, export, location sharing.

Dashboard: open it from module **2** or module **9**, then the **Numbers** tab.

## Reaching someone else's phone (consent links)

The consent page is a tiny separate server on `127.0.0.1`. It serves **only** the invitation page and its API: never the dashboard, never investigation data. Browsers refuse to share location from a plain `http` page, so another person's phone needs an **HTTPS** address in front of it:

1. Create an invitation once (the consent page starts and shows its port). For a stable port set one in Settings (for example 8787).
2. Run an HTTPS tunnel to `http://127.0.0.1:PORT`: your own TunnelR, a Cloudflare quick tunnel (`cloudflared tunnel --url http://127.0.0.1:8787`), or any reverse proxy you control.
3. Put the tunnel's address (no path) into **Settings > Public https address**.
4. Create invitations and send the links yourself. Orkardch refuses `http://` addresses and never sends messages.

Without a public address, links open **only on this phone** (useful for testing by sharing your own location). A tunnel provider that terminates TLS can technically see the traffic; for the strictest privacy use a tunnel you control. Keep Orkardch running (`termux-wake-lock` helps on Android): when it stops, sharing stops.

## How accurate is it?

**With the person's permission** the phone reports its own accuracy radius, and Orkardch draws it as a circle:

| Source the phone used | Typical accuracy |
|---|---|
| GPS, outdoors | about 5 to 20 m |
| Wi-Fi positioning (towns and cities) | about 20 to 200 m |
| Mobile-tower positioning only | about 300 m to several km (worse in rural areas) |
| "Approximate location" chosen by the person | a few km, by design |

That number is the **phone's own estimate**, so treat the circle, not the dot, as the real uncertainty. A shared position is only as fresh as the last update; the page must stay open, so Orkardch labels readings **Current** (within 90 seconds) or **Stale**.

**Without permission** a number gives numbering-plan hints only: the **country** (reliable); sometimes a **state or city** from an area code or a landline (where the number was *first issued*, which can be hundreds or thousands of km from where it is used now, especially for mobiles and VoIP); and the *original* carrier. A business listing gives where the *business* is, not where a person is. Nothing here approaches one square kilometre, and Orkardch is built so it cannot. Pinning a device down without consent is possible only through the phone company with legal process, or by covert and illegal techniques, which this project will not do.

## How confidence works

Each association (a number's organisation, a reported activity, a carrier) gets one of five levels, computed fresh from the saved evidence:

* **Observed** - Orkardch saw or computed it directly (for example the country calling code).
* **Corroborated** - two or more independent **kinds** of source agree (the organisation's own site, a public registry such as Wikidata, an official complaints database, a commercial provider, offline numbering data).
* **Single source** - one source, or several of the same kind. Many crowd-sourced report sites count as **one**, because they copy each other.
* **Conflicting** - sources disagree (for example two organisations for one number). Both sides are shown; Orkardch never picks one.
* **Unknown**.

A report is an allegation by whoever made it, and **caller ID can be spoofed**, so a report may describe someone else using the number. Absence of results is never proof of absence.

## Providers and configuration

Nothing is hard-coded. Every provider is optional, fails on its own, and is attributed in the results and reports. Keys are stored on the phone, are write-only in the dashboard, and never appear in logs, reports, findings or caches.

| Source | Key | Adds | Notes |
|---|---|---|---|
| Offline numbering data | none | country, validity, line type, area region, original carrier (BD, PK) | rules for about 50 countries; others are length-only and say so |
| FTC Do Not Call complaints | optional api.data.gov key (`apiKeys.ftc`; blank uses the shared DEMO_KEY, which is rate limited) | official complaint count, dates, topics | US numbers only |
| Wikidata | none | organisations and places that publish this number | people excluded |
| Veriphone | `apiKeys.veriphone` | validity, line type, carrier, region | commercial |
| AbstractAPI Phone Validation | `apiKeys.abstract` | the same | commercial |
| Twilio Lookup | `apiKeys.twilio` as `AccountSID:AuthToken` | line type, carrier | billed per lookup; caller-name lookup is never requested |
| DuckDuckGo (HTML) | none | web search | best effort; often refuses automated requests |
| Brave Search | `apiKeys.brave` (existing setting) | much better web coverage | recommended |

Settings live in the terminal (**9 > 4**), the dashboard (**Numbers > Number Intelligence settings**), and in `config.json` under `numbers.*`: `defaultRegion`, `maxPages`, `storeSnippets`, `providers.*`, and `consent.{enabled, port, publicBaseUrl, defaultDurationMinutes, maxDurationMinutes, inviteMinutes, retentionHours}`.

## Consent security properties

* Invitation and session tokens are 256-bit random values; only **SHA-256 hashes** are stored. An invitation works **once**; after approval a separate session token is required to send locations.
* Location points are **encrypted at rest** (AES-256-GCM, owner-only key file) and bound to their session; tampered points are discarded. They are deleted after the retention period (default 24 h; 0 deletes the moment sharing ends).
* Invitations expire (default 30 minutes); sessions expire (default 60, at most your limit); you can revoke at any moment; the recipient can stop at any moment.
* The consent server accepts only the invitation page and five JSON endpoints, checks the `Host`, applies a strict content-security policy, rate-limits guessing, and answers unknown, malformed and expired tokens identically.
* Limits: 10 unanswered invitations and 5 active sessions at a time.
* Reports contain session status and times, **never coordinates**.

## Architecture

```
terminal (number-intelligence-index)        browser (dashboard-client-numbers)
        |                                            |
        +---- number-intelligence-lookup (orchestrator) ----+
                |         |            |            |
             -parse   -providers    -osint      -correlate -> findings in the open investigation
           (offline)  (APIs/records) (web)      (independence, confidence)

 consent:  number-intelligence-consent (store, crypto, lifecycle)
           number-intelligence-consent-server (separate 127.0.0.1 server) + -share.html/.js/.css (recipient page)
 glue:     number-intelligence-api (dashboard routes, registered through a hook) / -runtime
```

Reused rather than rebuilt: the investigation store and finding model, the network client (offline gate, rate limits, retries), `robots.txt` handling, the evidence analyzer, the report writers, the dashboard server and its tab system, Mother's help, and Settings. Existing behaviour is unchanged.

**About "God's Eye":** the brief mentions an existing extension of that name. It is not part of this project, so Number Intelligence follows Orkardch's own conventions: a registry entry (`cli-registry.js`), a route-registration hook (`dashboard-api.js`), a tab registration (`dashboard-client-core.js`) and the shared evidence model. If God's Eye lives elsewhere, those three are the integration points.

## New files

* `dashboard-client-numbers.js`
* `number-intelligence-api.js`
* `number-intelligence-consent-server.js`
* `number-intelligence-consent.js`
* `number-intelligence-correlate.js`
* `number-intelligence-data.js`
* `number-intelligence-index.js`
* `number-intelligence-lookup.js`
* `number-intelligence-osint.js`
* `number-intelligence-parse.js`
* `number-intelligence-providers.js`
* `number-intelligence-runtime.js`
* `number-intelligence-share.css`
* `number-intelligence-share.html`
* `number-intelligence-share.js`
* `tests-consent.test.js`
* `tests-numbers-browser.test.js`
* `tests-numbers.test.js`

## Modified files

* `cli-main.js`
* `cli-registry.js`
* `core-config.js`
* `dashboard-api.js`
* `dashboard-client-core.js`
* `dashboard-client-map.js`
* `dashboard-client.css`
* `dashboard-server.js`
* `dashboard-views.js`
* `evidence-correlator-analysis.js`
* `mother-index.js`
* `package.json`
* `tests-cli.test.js`
* `tests-launcher.test.js`

Also updated: `README.md`, `PRIVACY.md`, `ARCHITECTURE.md`, `VERIFICATION.md`, `GITHUB-UPLOAD.md`. New: this guide.

## Known limitations

* **Not run on Android, Termux, real Chrome or iOS Safari.** The browser tests used headless Chromium on Linux with emulated geolocation.
* **Live provider answers were not tested.** FTC, Wikidata, Veriphone, AbstractAPI and Twilio mappings follow their documentation and were verified only against mocked responses. The FTC and Wikidata lookups include guards that refuse an answer that does not match the number asked about.
* A real HTTPS tunnel was not tested. The HTTPS rules, Host checks and URL building were.
* Browser sharing works **only while the recipient's page is open**; phones may pause it when the screen locks.
* Numbering rules are approximations for about 50 countries, area-code regions cover the NANP only, carrier hints cover Bangladesh and Pakistan only, and all are *original* allocations.
* DuckDuckGo often refuses automated requests; without a Brave key, web coverage can be thin, and the result says so.
* No SMS or message sending, and no basemap is bundled (OpenStreetMap tiles are optional and off by default).
* Performance with thousands of findings was not measured.
