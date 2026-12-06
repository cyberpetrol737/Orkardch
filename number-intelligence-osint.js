'use strict';
// Public web evidence for a phone number: search the open web, open the pages the sites allow, and record exactly where
// and how the number appears. It never builds a profile of a person: people-search and data-broker sites, and personal
// social-network pages, are not used, and names of individuals are never extracted.
const { searchAll } = require('./web-intelligence-providers');
const { robotsCheck } = require('./web-intelligence-robots');
const { mapLimit } = require('./core-concurrency');
const { dedupeKey, urlHost, registrableDomain } = require('./utils-validate');
const { searchVariants } = require('./number-intelligence-parse');

const PEOPLE_SEARCH = ['spokeo.com', 'beenverified.com', 'intelius.com', 'truthfinder.com', 'radaris.com', 'mylife.com', 'peoplefinders.com', 'fastpeoplesearch.com', 'truepeoplesearch.com', 'whitepages.com', '411.com', 'zabasearch.com', 'peekyou.com', 'instantcheckmate.com', 'ussearch.com', 'smartbackgroundchecks.com', 'cyberbackgroundchecks.com', 'nuwber.com', 'thatsthem.com', 'clustrmaps.com', 'anywho.com', 'usphonebook.com', 'spydialer.com', 'peoplesearchnow.com', 'officialusa.com', 'numlookup.com', 'reversephonelookup.com', 'whocalld.com', 'truecaller.com', 'sync.me', 'getcontact.com', 'eyecon-app.com', 'callapp.com'];
const SOCIAL_SITES = ['facebook.com', 'instagram.com', 'linkedin.com', 'twitter.com', 'x.com', 'tiktok.com', 'snapchat.com', 'vk.com', 'telegram.me', 't.me', 'pinterest.com', 'reddit.com'];
const REPORT_SITES = ['800notes.com', 'whocalledme.com', 'shouldianswer.com', 'callercenter.com', 'okcaller.com', 'spamcalls.net', 'scamcallfighters.com', 'reportedcalls.com', 'whocallsme.com'];
const REPORT_WORDS = [['scam', /\bscam(s|mer|mers|med)?\b/i], ['fraud', /\bfraud(ulent)?\b/i], ['phishing', /\bphish(ing)?\b/i], ['impersonation', /\bimpersonat\w*|\bimposter\b/i], ['spam', /\bspam(mer|mers)?\b/i], ['robocall', /\brobo[- ]?call\w*/i], ['telemarketing', /\btelemarket\w*/i], ['harassment', /\bharass\w*|\bthreat(en|ening)\w*/i], ['unwanted calls', /\bunwanted (calls?|callers?)|\bnuisance\b/i], ['do not answer', /\bdo not (answer|pick up)\b|\bdon'?t (answer|pick up)\b/i], ['reported', /\b(reported|complaints?)\b/i], ['blocked', /\bblock(ed|ing)? (this )?(number|caller)\b/i]];
const BUSINESS_WORDS = /\b(contact us|call us|customer (service|support)|our (office|store|clinic|branch)|opening hours|business hours|head ?office|reception|sales|booking|reservations?)\b/i;
const PHONE_KEYWORD = /(tel|phone|call|mobile|cell|whatsapp|contact|ring|dial|number|hotline|t:|m:)\W{0,12}$/i;
const ORG_TYPES = /(Organization|Corporation|LocalBusiness|Store|Restaurant|Hotel|Medical|Hospital|Government|Educational|School|NGO|Museum|Airport|Bank|Pharmacy|Clinic|Dentist|Library|Shop|Service|Company|Agency|Office)/i;

const inList = (host, list) => list.some((d) => host === d || host.endsWith(`.${d}`));
function blockReason(url) {
  const h = String(urlHost(url) || '').toLowerCase();
  if (!h) return 'not a web address';
  if (inList(h, PEOPLE_SEARCH)) return 'people-search or caller-ID data site (they hold private personal data)';
  if (inList(h, SOCIAL_SITES)) return 'social-network page (personal profiles are not used)';
  return null;
}

const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '-', mdash: '-' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => { if (e[0] === '#') { const c = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(c) && c > 8 && c < 0x10ffff ? String.fromCodePoint(c) : ' '; } return ENT[e.toLowerCase()] ?? m; });
function htmlToText(html) {
  const t = String(html).replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|tr|td|h\d|section|article|header|footer|address)>/gi, ' | ').replace(/<[^>]+>/g, ' ');
  return decode(t).replace(/\s+/g, ' ').trim();
}

/** Decide whether a piece of text is the target number. Returns a match quality or null. */
function makeMatcher(n) {
  const { intl, national, nsn } = n.variants.digits;
  const hasTrunk = national !== nsn;
  return (cand) => {
    const plus = /^\s*\+/.test(cand);
    const d = cand.replace(/\D/g, '');
    if (d === intl) return plus ? 'exact' : 'weak';
    if (d === `00${intl}`) return 'exact';
    if (hasTrunk && d === national) return /[\s().\-]/.test(cand) ? 'national-format' : 'weak';
    if (d === nsn) return /[\s().\-]/.test(cand) ? 'national-format' : 'weak';
    return null;
  };
}
const CAND = /(?<![\d+])(\+?\(?\d[\d\s().\u2013\-]{4,22}\d)(?!\d)/g;
const ALLOWED = /[\d\s().\u2013\-]/;
/** Every place the target number appears in the text, even when other numbers sit right beside it. */
function findTargetSpans(text, match) {
  const spans = [];
  const n = text.length;
  let i = 0;
  while (i < n && spans.length < 50) {
    const ch = text[i];
    const prev = i ? text[i - 1] : ' ';
    if (!((/\d/.test(ch) || ch === '+' || ch === '(') && !/[\d+]/.test(prev))) { i++; continue; }
    let k = i + 1;
    while (k < n && k - i < 36 && ALLOWED.test(text[k])) k++;
    let hit = null;
    for (let j = i + 6; j <= k; j++) {
      if (!/\d/.test(text[j - 1]) || /\d/.test(text[j] || ' ')) continue;
      const q = match(text.slice(i, j));
      if (q) { hit = { start: i, end: j, quality: q }; break; }
    }
    if (hit) { spans.push(hit); i = hit.end; } else i++;
  }
  return spans;
}
const maskPlain = (s) => s.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]').replace(CAND, (m) => (m.replace(/\D/g, '').length >= 8 ? '[number]' : m));
/** The text around the number, with e-mail addresses and OTHER phone numbers masked, and the target kept intact. */
function protectMask(text, spans, from, to) {
  let out = ''; let pos = from;
  for (const sp of spans) {
    if (sp.end <= from || sp.start >= to) continue;
    const a = Math.max(sp.start, from); const e = Math.min(sp.end, to);
    if (a > pos) out += maskPlain(text.slice(pos, a));
    out += text.slice(a, e); pos = e;
  }
  if (pos < to) out += maskPlain(text.slice(pos, to));
  return out.replace(/\s*\|\s*/g, ' | ').replace(/^[\s|]+|[\s|]+$/g, '');
}
const snippetContext = (snippet, n) => protectMask(snippet, findTargetSpans(snippet, makeMatcher(n)), 0, snippet.length);

function jsonLdNodes(html) {
  const out = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) && out.length < 40) {
    let j;
    try { j = JSON.parse(m[1].replace(/^\s*<!--|-->\s*$/g, '')); } catch { continue; }
    const walk = (node, parent, depth) => {
      if (!node || typeof node !== 'object' || depth > 6) return;
      if (Array.isArray(node)) { node.forEach((x) => walk(x, parent, depth + 1)); return; }
      const types = [].concat(node['@type'] || (parent && parent.types) || []).map(String);
      const name = typeof node.name === 'string' ? node.name : (parent && parent.name) || null;
      if (node.telephone) out.push({ types, name, phones: [].concat(node.telephone).map(String), url: typeof node.url === 'string' ? node.url : (parent && parent.url) || null, locality: node.address && typeof node.address === 'object' ? node.address.addressLocality || null : null, country: node.address && typeof node.address === 'object' ? (node.address.addressCountry && node.address.addressCountry.name) || node.address.addressCountry || null : null });
      const next = { types, name, url: typeof node.url === 'string' ? node.url : parent && parent.url };
      for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v, next, depth + 1);
    };
    walk(j, null, 0);
  }
  return out;
}

/** Find where the number appears in a page, and how. Pure function: no network. */
function extractNumberEvidence(html, n, { pageUrl } = {}) {
  const match = makeMatcher(n);
  const isTarget = (s) => match(s) !== null;
  const title = decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  const siteName = decode((/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']*)["']/i.exec(html) || [])[1] || '').trim().slice(0, 100) || null;
  const matches = [];
  let personNodes = 0;
  const org = (() => {
    for (const node of jsonLdNodes(html)) {
      if (node.types.some((t) => /Person/i.test(t))) { if (node.phones.some(isTarget)) personNodes++; continue; }
      if (!node.phones.some(isTarget) || !node.name) continue;
      if (node.types.length && !node.types.some((t) => ORG_TYPES.test(t))) continue;
      matches.push({ kind: 'structured-data', quality: 'exact' });
      return { name: String(node.name).slice(0, 120), locality: node.locality ? String(node.locality).slice(0, 60) : null, country: node.country ? String(node.country).slice(0, 40) : null, structured: true };
    }
    return null;
  })();
  const tel = /href\s*=\s*["']tel:([^"']+)["']/gi;
  let t;
  let telCount = 0;
  while ((t = tel.exec(html)) && telCount < 20) { telCount++; if (match(decodeURIComponent(t[1].replace(/%(?![0-9a-f]{2})/gi, ''))) === 'exact' || match(t[1]) ) { matches.push({ kind: 'tel-link', quality: 'exact' }); break; } }
  const text = htmlToText(html);
  const contexts = [];
  let fax = 0;
  const spans = findTargetSpans(text, match);
  for (const sp of spans) {
    if (contexts.length >= 3) break;
    const before = text.slice(Math.max(0, sp.start - 30), sp.start);
    if (/\bfax\b/i.test(before)) { fax++; continue; }
    if (sp.quality === 'weak' && !PHONE_KEYWORD.test(before)) continue;
    contexts.push(protectMask(text, spans, Math.max(0, sp.start - 150), Math.min(text.length, sp.end + 150)));
    matches.push({ kind: 'page-text', quality: sp.quality });
  }
  const best = matches.find((m) => m.quality === 'exact') ? 'exact' : matches.find((m) => m.quality === 'national-format') ? 'national-format' : matches.length ? 'weak' : null;
  return { found: matches.length > 0, quality: best, kinds: [...new Set(matches.map((m) => m.kind))], contexts, org, title, siteName, faxOnly: !matches.length && fax > 0, personNodes, textLength: text.length };
}

/** Role of a page that carries the number. Transparent keyword and structure rules, no scoring tricks. */
function classifyReference({ url, evidence, snippetOnly }) {
  const host = String(urlHost(url) || '').toLowerCase();
  const reg = registrableDomain(host) || host;
  const near = evidence.contexts.join(' ');
  const signals = [];
  for (const [label, re] of REPORT_WORDS) if (re.test(near) || (evidence.title && re.test(evidence.title))) signals.push(label);
  const reportHost = inList(host, REPORT_SITES) || /(^|\.)tellows\./.test(host);
  if (reportHost) signals.push('known report site');
  const strong = signals.filter((s) => !['reported', 'blocked', 'known report site'].includes(s));
  const isReport = (strong.length >= 1 && (reportHost || signals.length >= 2)) || (reportHost && signals.length >= 1);
  const category = !isReport ? null : strong.some((s) => ['scam', 'fraud', 'phishing', 'impersonation'].includes(s)) ? 'scam/fraud' : strong.some((s) => ['robocall', 'telemarketing', 'spam', 'unwanted calls'].includes(s)) ? 'spam/robocall' : strong.includes('harassment') ? 'harassment' : 'unspecified nuisance';
  const orgLike = evidence.org || (evidence.kinds.includes('tel-link') && (evidence.siteName || BUSINESS_WORDS.test(near)));
  let role = 'mention';
  let cls = 'mention';
  if (isReport) { role = 'report'; cls = 'crowd_reports'; }
  else if (orgLike) {
    role = 'business-listing';
    const label = String((evidence.org && evidence.org.name) || evidence.siteName || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length >= 4);
    const brand = reg.split('.')[0];
    cls = label.some((w) => brand.includes(w) || w.includes(brand)) ? 'first_party' : 'directory';
  }
  return { role, class: cls, category, signals, host, registrable: reg, orgName: evidence.org ? evidence.org.name : (role === 'business-listing' && evidence.siteName ? evidence.siteName : null) };
}

async function fetchEvidence(ctx, url, n, signal) {
  const rb = await robotsCheck(ctx, url, { signal });
  const robots = { allowed: rb.allowed, note: rb.reason || null, checkedAt: rb.checkedAt || null };
  if (!rb.allowed) return { status: 'blocked-by-robots', robots };
  const res = await ctx.net.get(url, { maxBytes: 1500000, purpose: 'public page (phone number evidence)', signal });
  if (!res.ok) return { status: 'failed', robots, httpStatus: res.status || null, error: res.error ? res.error.message : `HTTP ${res.status}` };
  const ct = String((res.headers && res.headers['content-type']) || '');
  if (ct && !/html|text|xml/i.test(ct)) return { status: 'not-a-page', robots, httpStatus: res.status };
  return { status: 'fetched', robots, httpStatus: res.status, retrievedAt: res.retrievedAt, finalUrl: res.finalUrl, evidence: extractNumberEvidence(res.body, n, { pageUrl: res.finalUrl || url }) };
}

/**
 * Search the web for the number and open the allowed pages. Returns data only (no printing, no storing).
 * { searches, references, skipped, limitations, offline }
 */
async function collectWebEvidence(ctx, n, { signal, onProgress, maxPages } = {}) {
  const limitations = [];
  if (ctx.net.offline) return { offline: true, searches: [], references: [], skipped: { blocked: [], robots: 0, failed: 0, noMatch: 0 }, limitations: ['Offline mode is on, so the open web was not searched.'] };
  const limit = maxPages || ctx.config.get('numbers.maxPages') || 8;
  const variants = searchVariants(n);
  const queries = [...new Set([variants[0], variants[1], variants.find((v, i) => i > 1 && /^[(\d]/.test(v))].filter(Boolean))].slice(0, 3).map((v) => `"${v}"`);
  const searches = [];
  const pool = new Map();
  let step = 0;
  for (const q of queries) {
    const runs = await searchAll(ctx, q, { limit: 10, signal, only: ['duckduckgo', 'brave'] });
    searches.push({ query: q, providers: runs.map((r) => ({ id: r.id, label: r.label, status: r.status, count: (r.results || []).length, error: r.error ? { message: r.error.message, hint: r.error.hint || null } : null, reason: r.reason || null })) });
    for (const r of runs) for (const it of r.results || []) {
      const key = dedupeKey(it.url) || it.url;
      if (!pool.has(key)) pool.set(key, { url: it.url, title: it.title || null, snippet: it.snippet || null, foundBy: new Set(), queries: new Set() });
      pool.get(key).foundBy.add(r.id); pool.get(key).queries.add(q);
    }
    if (onProgress) onProgress({ phase: 'web-search', done: ++step, total: queries.length, text: `Searched ${q}` });
  }
  if (!searches.some((s) => s.providers.some((p) => p.status === 'ok'))) limitations.push('No web search source answered (DuckDuckGo often refuses automated requests; a Brave Search key in Settings gives far better coverage). Public references from the open web may therefore be missing, which does NOT mean none exist.');
  const skipped = { blocked: [], robots: 0, failed: 0, noMatch: 0, notPage: 0 };
  const candidates = [];
  const snippetHas = (it) => it.snippet && [...searchVariants(n), n.variants.digits.nsn].some((v) => it.snippet.replace(/\D/g, '').includes(n.variants.digits.nsn));
  for (const it of pool.values()) {
    const why = blockReason(it.url);
    if (why) { skipped.blocked.push({ host: String(urlHost(it.url)), reason: why }); continue; }
    candidates.push({ ...it, snippetMatch: Boolean(snippetHas(it)) });
  }
  candidates.sort((a, b) => Number(b.snippetMatch) - Number(a.snippetMatch));
  const chosen = candidates.slice(0, limit);
  if (candidates.length > chosen.length) limitations.push(`${candidates.length - chosen.length} more result(s) were not opened because the limit is ${limit} pages (Settings > Number Intelligence).`);
  let done = 0;
  const refs = await mapLimit(chosen, Math.min(3, ctx.config.get('maxParallelRequests') || 2), async (it) => {
    const r = await fetchEvidence(ctx, it.url, n, signal);
    if (onProgress) onProgress({ phase: 'pages', done: ++done, total: chosen.length, text: `Opened ${urlHost(it.url)}` });
    return { it, r };
  });
  const references = [];
  for (const x of refs) {
    if (!x || x.error) { skipped.failed++; continue; }
    const { it, r } = x;
    const base = { url: it.url, host: String(urlHost(it.url)), title: it.title, foundBy: [...it.foundBy], robots: r.robots || null };
    if (r.status === 'blocked-by-robots') { skipped.robots++; if (it.snippetMatch) references.push({ ...base, status: 'snippet-only', retrievedAt: new Date(ctx.services.now()).toISOString(), matchQuality: 'snippet', matchKinds: ['search-snippet'], contexts: [snippetContext(it.snippet, n)], ...classifyReference({ url: it.url, evidence: { contexts: [it.snippet], kinds: [], title: it.title }, snippetOnly: true }), note: 'The site forbids automated access (robots.txt), so only the search engine\'s snippet was available.' }); continue; }
    if (r.status === 'failed') { skipped.failed++; if (it.snippetMatch) references.push({ ...base, status: 'snippet-only', retrievedAt: new Date(ctx.services.now()).toISOString(), matchQuality: 'snippet', matchKinds: ['search-snippet'], contexts: [snippetContext(it.snippet, n)], ...classifyReference({ url: it.url, evidence: { contexts: [it.snippet], kinds: [], title: it.title }, snippetOnly: true }), note: `The page could not be opened (${r.error}). Only the search engine's snippet was available.` }); continue; }
    if (r.status === 'not-a-page') { skipped.notPage++; continue; }
    const ev = r.evidence;
    if (!ev.found) { skipped.noMatch++; continue; }
    references.push({ ...base, status: 'fetched', retrievedAt: r.retrievedAt, httpStatus: r.httpStatus, finalUrl: r.finalUrl, title: ev.title || it.title, siteName: ev.siteName, matchQuality: ev.quality, matchKinds: ev.kinds, contexts: ev.contexts, org: ev.org, ...classifyReference({ url: r.finalUrl || it.url, evidence: ev }) });
  }
  if (skipped.blocked.length) limitations.push(`${skipped.blocked.length} result(s) came from people-search, caller-ID or social-network sites and were deliberately not used.`);
  return { searches, references, skipped, limitations, offline: false };
}

module.exports = { collectWebEvidence, extractNumberEvidence, classifyReference, makeMatcher, htmlToText, blockReason, PEOPLE_SEARCH, SOCIAL_SITES, REPORT_SITES };
