'use strict';
// robots.txt support (RFC 9309). Orkardch fetches page content only where the site's robots.txt allows it.
// Official APIs (Wikipedia, GDELT, Brave, Internet Archive, RDAP, crt.sh) are used as documented and are not "crawled".

const AGENT = 'orkardch';

function parseRobots(text) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((field === 'allow' || field === 'disallow') && cur) {
      lastWasAgent = false;
      if (value || field === 'allow') cur.rules.push({ allow: field === 'allow', path: value });
    } else lastWasAgent = false;
  }
  return groups;
}

function patternToRegex(pattern) {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/** Longest matching rule wins; on a tie, Allow wins. Returns {allowed, rule}. */
function evaluate(groups, pathAndQuery, agent = AGENT) {
  let chosen = groups.filter((g) => g.agents.some((a) => a !== '*' && agent.includes(a)));
  if (!chosen.length) chosen = groups.filter((g) => g.agents.includes('*'));
  const rules = chosen.flatMap((g) => g.rules);
  let best = null;
  for (const r of rules) {
    if (!r.path) continue;
    if (!patternToRegex(r.path).test(pathAndQuery)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow && !best.allow)) best = r;
  }
  return best ? { allowed: best.allow, rule: `${best.allow ? 'Allow' : 'Disallow'}: ${best.path}` } : { allowed: true, rule: null };
}

/**
 * May Orkardch fetch this URL? Never throws.
 * 2xx: parse. 4xx (no robots.txt): allowed. 5xx / unreachable / rate-limited: treated as NOT allowed (RFC 9309).
 * Offline mode: returns allowed with skipped='offline' so the caller's own offline handling explains it.
 */
async function robotsCheck(ctx, urlStr, { signal } = {}) {
  let u;
  try { u = new URL(urlStr); } catch { return { allowed: false, reason: 'That is not a valid web address.' }; }
  if (ctx.net.offline) return { allowed: true, skipped: 'offline' };
  const robotsUrl = `${u.origin}/robots.txt`;
  const memo = ctx._robots || (ctx._robots = new Map());
  const now = ctx.services.now();
  let hit = memo.get(u.origin);
  if (!hit || now - hit.at > 10 * 60 * 1000) {
    const res = await ctx.net.get(robotsUrl, { maxBytes: 512 * 1024, purpose: 'robots.txt', retries: 0, signal, cacheTtlMs: 24 * 3600 * 1000 });
    let result;
    if (res.ok) result = { kind: 'rules', groups: parseRobots(res.body) };
    else if (res.status >= 400 && res.status < 500 && res.status !== 429) result = { kind: 'none', note: 'The site has no robots.txt, so there are no restrictions.' };
    else result = { kind: 'unreachable', note: `robots.txt could not be retrieved (${(res.error && res.error.message) || 'no answer'}), so Orkardch assumes it must not fetch pages from this site right now.` };
    hit = { at: now, checkedAt: res.retrievedAt || new Date(now).toISOString(), result };
    memo.set(u.origin, hit);
  }
  const base = { robotsUrl, checkedAt: hit.checkedAt };
  if (hit.result.kind === 'unreachable') return { ...base, allowed: false, reason: hit.result.note };
  if (hit.result.kind === 'none') return { ...base, allowed: true, reason: hit.result.note };
  const ev = evaluate(hit.result.groups, `${u.pathname}${u.search}`);
  return ev.allowed ? { ...base, allowed: true, reason: ev.rule ? `robots.txt allows this (${ev.rule}).` : 'robots.txt has no rule against this page.' }
    : { ...base, allowed: false, rule: ev.rule, reason: `robots.txt for ${u.host} does not allow automated access to this page (${ev.rule}).` };
}

module.exports = { parseRobots, evaluate, robotsCheck, AGENT };
