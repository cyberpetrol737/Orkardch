# What leaves your phone

Orkardch has **no accounts, no telemetry, no analytics and no background services**. It contacts
a network service only when you use a tool that needs one, and only with what that tool needs.
The same list is available in the app: **Settings → What leaves this phone**.

| Tool | Stays on the phone | Sent over the network, and to whom |
|---|---|---|
| Image & File Forensics | everything (files are only read) | nothing |
| Public Web Intelligence | investigations, cache | your search words → Wikipedia (`en.wikipedia.org`), GDELT (`api.gdeltproject.org`), DuckDuckGo (`html.duckduckgo.com`), and Brave (`api.search.brave.com`, only if you added a key, which is sent as that service's token header). Opening a result → that page's own website (and any site it redirects to). Old versions → the page address to `web.archive.org` |
| IP & Network Intelligence | investigations, cache | the IP/domain/AS you typed → `rdap.org` (which forwards to the registry that owns the data), DNS lookups (see below), `crt.sh` for certificate logs, `stat.ripe.net` only if you say yes to a location lookup. Active checks → connect straight to the target after you confirm |
| Evidence Correlator, Reports | everything | nothing |
| TunnelR | pointer in Orkardch's settings, logs of background runs | nothing from Orkardch. What TunnelR itself sends is up to TunnelR |
| Mother | all lessons | nothing. No question, input or result is ever sent to an AI service |

**DNS.** Lookups go to the DNS resolver your phone uses (or servers you set in Settings). Routing
lookups for an IP ask names under `cymru.com` (Team Cymru). If the phone's resolver cannot be reached
(common in Termux), Orkardch asks a DNS-over-HTTPS provider instead: `cloudflare-dns.com` or
`dns.google` (your choice in Settings). Those providers then see the names you look up.

**`orkardch --doctor --online`** sends three small requests: DNS for `example.com`, one HTTPS request
to Wikipedia, and one RDAP lookup for `example.com`.

**Offline mode** (Settings, or `--offline`) stops every request listed above, including DNS,
TLS/TCP checks and HTTP checks. Local tools keep working. Orkardch cannot control another program
you start, such as TunnelR.

## What is stored on the phone

| Data | Location | Notes |
|---|---|---|
| Settings, optional API key | `~/.config/orkardch/config.json` | owner-only (mode 600); key hidden when typed, masked on screen |
| Investigations and saved fingerprints | `~/.local/share/orkardch/` | local only; delete from the menu (needs `DELETE`) |
| Cache of network answers | `~/.local/share/orkardch/cache/` | expires (default 60 minutes), clearable in Settings, can be turned off |
| Log | `~/.local/share/orkardch/logs/orkardch.log` | structured lines; API keys and tokens are redacted; no page contents or investigation data |
| Exports and reports | `~/orkardch-output/` (changeable) | created only when you export; sensitive details withheld unless you say yes |

## Redaction

API keys, bearer tokens, `api_key=`/`password=`/`token=` style values and credentials in URLs are
removed from logs, reports, and TunnelR output that Orkardch displays or saves.

## The local dashboard

* It is a small web server **inside the Orkardch process**. It listens on `127.0.0.1` (this phone only) on a port the system chooses. Other devices on your Wi-Fi cannot reach it.
* Every request needs a random **private key** that exists only in the link printed in your terminal and in that browser tab's memory. Requests whose `Host` is not the local address are refused (this blocks DNS-rebinding tricks from websites).
* The page is delivered with a strict content-security policy: it can talk **only to its own server**, loads no scripts, fonts, images or trackers from the internet, and cannot be framed.
* The dashboard sends nothing to the internet by itself. Searching, opening pages and Archive lookups from the dashboard use the same network client, offline switch, rate limits and cache as the terminal, so **offline mode blocks them too**.
* **Pages are fetched only where robots.txt allows.** If robots.txt forbids a page, or cannot be read, Orkardch does not fetch it. Search-engine and archive *APIs* (Wikipedia, GDELT, Brave, Internet Archive) are used as documented.
* **Map tiles are off by default.** If you switch them on (Settings → W, or the dashboard's Settings tab), the browser requests map tiles from `tile.openstreetmap.org`, which can see the area you are viewing and your IP address. Never used in offline mode.
* The browser never receives API keys, sensitive values (GPS, personal metadata) or local file paths. GPS from photos and IP-address locations are never plotted.
* Extracted page text you save is stored in the investigation file on the phone, like all other evidence.
* The dashboard stops when you quit Orkardch. A lock file in the runtime folder (owner-only) lets a second launch share the running dashboard; stale locks left by a crash are detected and replaced.

## Number Intelligence

* **Public sources only.** It reads what open, legal sources show and allow it to read. It never uses private databases, leaked data, people-search or caller-ID sites, social-network pages or private accounts, and it never names an individual: a page that ties the number to a person is ignored.
* **robots.txt is obeyed.** A page the site forbids is not fetched; only the search engine's snippet may be kept, and it is marked as such.
* **Other people's details are masked.** The short text kept around a number has other phone numbers and e-mail addresses replaced. You can switch the text off entirely (`numbers.storeSnippets`).
* **Keys stay on the phone.** Provider keys are stored in the settings file (owner-only), are write-only in the dashboard, and never appear in findings, reports, logs or caches. Lookups to key-based providers are never cached.
* **Location sharing is consent-only.** Nothing is obtained from a phone number. A person must open your invitation, approve it, and allow their browser's location question; a visible banner and a Stop button stay on their screen; sharing ends by itself; they can stop at once; you can end it at once. If they decline, nothing is collected.
* **What is stored for a shared location:** latitude, longitude, accuracy and time, **encrypted at rest** and deleted after the retention period (default 24 hours; 0 deletes at once). Orkardch stores nothing about the recipient's device, address or identity. Reports never contain coordinates.
* **What is exposed to the internet, if you use a tunnel:** only the invitation page and its consent API, with one-time tokens, rate limiting and a strict content-security policy. The dashboard and your investigations are not reachable that way. A tunnel provider that terminates TLS can see the traffic.
* **Invitations are not sent by Orkardch.** You send the link yourself, to a person who has agreed. The invitation form requires you to confirm that.
