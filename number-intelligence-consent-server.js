'use strict';
// The consent server: a SEPARATE, minimal web server whose only job is to let a person who received an invitation
// read it, approve or decline it, and (if they approve) send their own location. It serves nothing else:
// no dashboard, no investigation data, no API for the investigator. It listens on 127.0.0.1 only; to reach another
// person's phone you put your own HTTPS tunnel in front of it (see NUMBER-INTELLIGENCE.md).
const http = require('http');
const fs = require('fs');
const path = require('path');

const FILES = { '/share.js': ['number-intelligence-share.js', 'text/javascript; charset=utf-8'], '/share.css': ['number-intelligence-share.css', 'text/css; charset=utf-8'] };
const PAGE = 'number-intelligence-share.html';
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function readJson(req, max = 2048) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = []; let big = false;
    req.on('data', (c) => { if (big) return; size += c.length; if (size > max) { big = true; reject(Object.assign(new Error('too large'), { status: 413 })); } else chunks.push(c); });
    req.on('end', () => { if (big) return; try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('bad json'), { status: 400 })); } });
    req.on('error', reject);
  });
}

class ConsentServer {
  constructor(ctx, manager) { this.ctx = ctx; this.mgr = manager; this.server = null; this.port = null; this.hits = new Map(); this.timer = null; this.cache = new Map(); }
  get running() { return Boolean(this.server && this.server.listening); }

  reachability() {
    const local = `http://127.0.0.1:${this.port}`;
    const pub = String(this.ctx.config.get('numbers.consent.publicBaseUrl') || '').trim();
    if (!pub) return { kind: 'this-device-only', base: local, note: 'No public address is set, so this link only opens on THIS phone. To invite someone else, run an HTTPS tunnel to this port and put its address in Settings > Number Intelligence.' };
    let u;
    try { u = new URL(pub); } catch { return { kind: 'invalid', base: null, note: 'The public address in Settings is not a valid web address.' }; }
    const loop = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !loop) return { kind: 'insecure', base: null, note: 'The public address must start with https://. Browsers refuse to share location on plain http pages, and plain http would expose the link.' };
    if (u.pathname !== '/' || u.search || u.hash) return { kind: 'invalid', base: null, note: 'Use only the address (for example https://name.example), with no path.' };
    return { kind: loop ? 'this-device-only' : 'public-https', base: u.origin, host: u.host.toLowerCase(), note: loop ? 'Local test address.' : 'Reachable through your tunnel. Only the invitation page and its API are exposed, nothing else.' };
  }
  info() { return { ok: true, port: this.port, local: `http://127.0.0.1:${this.port}`, reach: this.reachability() }; }
  inviteUrl(token) { const r = this.reachability(); return r.base ? `${r.base}/s/${token}` : null; }

  async start() {
    if (this.running) return this.info();
    const want = Number(this.ctx.config.get('numbers.consent.port')) || 0;
    return new Promise((resolve) => {
      const server = http.createServer((req, res) => { this._handle(req, res).catch((e) => { this.ctx.log.warn('consent.server', { message: String(e && e.message).slice(0, 100) }); if (!res.headersSent) this._send(res, e && e.status ? e.status : 500, { error: { code: 'ERROR', message: 'Something went wrong.' } }); else res.end(); }); });
      server.requestTimeout = 15000; server.headersTimeout = 8000; server.keepAliveTimeout = 4000;
      let settled = false;
      server.once('error', (e) => { if (settled) return; settled = true; resolve({ ok: false, error: { code: e.code || 'LISTEN', message: e.code === 'EADDRINUSE' ? `Port ${want} is already in use. Choose another in Settings > Number Intelligence, or set it to 0.` : `The consent page could not start (${e.message}).` } }); });
      server.listen({ port: want, host: '127.0.0.1', exclusive: true }, () => {
        if (settled) return;
        settled = true; server.removeAllListeners('error'); server.on('error', () => {});
        server.unref(); this.server = server; this.port = server.address().port;
        this.timer = setInterval(() => { try { this.mgr.tick(); } catch { /* keep serving */ } }, 30000); this.timer.unref();
        this.ctx.log.info('consent.start', { port: this.port });
        resolve(this.info());
      });
    });
  }
  async stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    const s = this.server; this.server = null;
    if (s) await new Promise((r) => { const t = setTimeout(r, 1500); t.unref(); s.close(() => { clearTimeout(t); r(); }); if (s.closeAllConnections) s.closeAllConnections(); });
    this.port = null;
    return { ok: true };
  }

  _headers(type, extra = {}) {
    return { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin', ...extra };
  }
  _send(res, status, obj, extra) { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, this._headers('application/json; charset=utf-8', { 'Content-Length': b.length, ...(extra || {}) })); res.end(b); }
  _file(name) { if (!this.cache.has(name)) this.cache.set(name, fs.readFileSync(path.join(__dirname, name))); return this.cache.get(name); }

  /** Small in-memory limiter. Returns false when the caller has used up its allowance. */
  _allow(key, max, windowMs) {
    const now = Date.now();
    let h = this.hits.get(key);
    if (!h || now > h.reset) { h = { n: 0, reset: now + windowMs }; this.hits.set(key, h); if (this.hits.size > 5000) for (const [k, v] of this.hits) if (now > v.reset) this.hits.delete(k); }
    h.n++;
    return h.n <= max;
  }

  async _handle(req, res) {
    const host = String(req.headers.host || '').toLowerCase();
    const r = this.reachability();
    const okHost = host === `127.0.0.1:${this.port}` || host === `localhost:${this.port}` || host === `[::1]:${this.port}` || (r.host && host === r.host);
    if (!okHost) return this._send(res, 421, { error: { code: 'HOST', message: 'Not found.' } });
    const ip = req.socket.remoteAddress || 'x';
    if (!this._allow(`all:${ip}`, 240, 60000)) return this._send(res, 429, { error: { code: 'SLOW_DOWN', message: 'Too many requests. Please wait a moment.' } }, { 'Retry-After': '30' });
    const p = (req.url || '').split('?')[0];
    if (req.method === 'GET' && /^\/s\/[A-Za-z0-9_-]{16,80}$/.test(p)) { const b = this._file(PAGE); res.writeHead(200, this._headers('text/html; charset=utf-8', { 'Content-Length': b.length })); return res.end(b); }
    if (req.method === 'GET' && FILES[p]) { const [f, t] = FILES[p]; const b = this._file(f); res.writeHead(200, this._headers(t, { 'Content-Length': b.length })); return res.end(b); }
    if (req.method !== 'POST') return this._send(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) return this._send(res, 415, { error: { code: 'TYPE', message: 'Send JSON.' } });
    const body = await readJson(req).catch((e) => { this._send(res, e.status || 400, { error: { code: 'BAD', message: 'The request could not be read.' } }); return null; });
    if (body === null) return undefined;
    const bearer = /^Bearer ([A-Za-z0-9_-]{20,80})$/.exec(req.headers.authorization || '');
    const bad = (key) => { if (!this._allow(`bad:${ip}`, 25, 600000)) return this._send(res, 429, { error: { code: 'SLOW_DOWN', message: 'Too many invalid attempts. Please wait.' } }, { 'Retry-After': '600' }); return this._send(res, 404, { error: { code: 'INVALID', message: key === 'session' ? 'This sharing session is not valid.' : 'This invitation is not valid.' } }); };
    const tok = typeof body.token === 'string' && /^[A-Za-z0-9_-]{16,80}$/.test(body.token) ? body.token : null;
    switch (p) {
      case '/api/invite/info': { if (!tok) return bad('invite'); const i = this.mgr.inviteInfo(tok); return i ? this._send(res, 200, i) : bad('invite'); }
      case '/api/invite/approve': {
        if (!tok) return bad('invite');
        if (body.confirm !== true) return this._send(res, 400, { error: { code: 'CONFIRM', message: 'Approval must be explicit.' } });
        if (!this._allow(`approve:${ip}`, 12, 60000)) return this._send(res, 429, { error: { code: 'SLOW_DOWN', message: 'Please wait a moment.' } }, { 'Retry-After': '30' });
        try { return this._send(res, 200, this.mgr.approve(tok)); } catch (e) { return e.code === 'INVALID' ? bad('invite') : this._send(res, 409, { error: { code: e.code || 'ERROR', message: e.message } }); }
      }
      case '/api/invite/decline': if (!tok) return bad('invite'); this.mgr.decline(tok); return this._send(res, 200, { ok: true });
      case '/api/session/location': {
        if (!bearer) return bad('session');
        if (!this._allow(`loc:${bearer[1].slice(0, 12)}`, 120, 60000)) return this._send(res, 429, { error: { code: 'SLOW_DOWN', message: 'Too many updates.' } }, { 'Retry-After': '5' });
        try { return this._send(res, 200, this.mgr.submit(bearer[1], body)); } catch (e) {
          if (e.code === 'INVALID') return bad('session');
          if (e.code === 'ENDED') return this._send(res, 410, { active: false, reason: e.reason || 'ended', error: { code: 'ENDED', message: 'Sharing has ended.' } });
          if (e.code === 'TOO_FAST') return this._send(res, 429, { error: { code: 'TOO_FAST', message: 'Too fast.' } }, { 'Retry-After': '2' });
          return this._send(res, 400, { error: { code: e.code || 'BAD', message: e.message } });
        }
      }
      case '/api/session/status': { if (!bearer) return bad('session'); const s = this.mgr.status(bearer[1]); return s ? this._send(res, 200, s) : bad('session'); }
      case '/api/session/stop': { if (!bearer) return bad('session'); try { this.mgr.stop(bearer[1]); return this._send(res, 200, { ok: true }); } catch { return bad('session'); } }
      default: return this._send(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
    }
  }
}

module.exports = { ConsentServer, CSP };
