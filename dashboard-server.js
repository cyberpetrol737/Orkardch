'use strict';
// The local web dashboard server.
//  * binds to 127.0.0.1 only, on a port the operating system picks (never a fixed one)
//  * every data request needs a private per-session key, and the Host header must be the local address
//    (this blocks other apps, other websites and DNS-rebinding tricks)
//  * one dashboard per data folder: a second launch reuses the running one instead of starting another
//  * shuts down cleanly (connections closed, lock file removed), including after interrupted sessions
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeJsonAtomic, readJsonSafe } = require('./storage-jsonstore');

const JS = 'text/javascript; charset=utf-8';
const STATIC = {
  '/': ['dashboard-client.html', 'text/html; charset=utf-8'],
  '/app.css': ['dashboard-client.css', 'text/css; charset=utf-8'],
  '/js/core.js': ['dashboard-client-core.js', JS],
  '/js/views.js': ['dashboard-client-views.js', JS],
  '/js/search.js': ['dashboard-client-search.js', JS],
  '/js/graph.js': ['dashboard-client-graph.js', JS],
  '/js/map.js': ['dashboard-client-map.js', JS],
  '/js/timeline.js': ['dashboard-client-timeline.js', JS],
  '/js/numbers.js': ['dashboard-client-numbers.js', JS],
};
const MAX_BODY = 256 * 1024;

function csp(tiles) {
  return ["default-src 'none'", "script-src 'self'", "style-src 'self'", `img-src 'self' data:${tiles ? ' https://tile.openstreetmap.org' : ''}`, "connect-src 'self'", "font-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; ');
}

function pingServer(port, timeoutMs = 900) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/ping', method: 'GET', headers: { host: `127.0.0.1:${port}` }, timeout: timeoutMs }, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; if (b.length > 2000) res.destroy(); });
      res.on('end', () => { try { resolve(JSON.parse(b).app === 'orkardch'); } catch { resolve(false); } });
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.end();
  });
}

function listenProblem(err) {
  const m = {
    EACCES: 'Android or the system did not allow Orkardch to open a local network port.',
    EADDRNOTAVAIL: 'The local address 127.0.0.1 is not available on this device.',
    EMFILE: 'Too many files are open, so a local port could not be created. Close some apps and try again.',
    ENFILE: 'Too many files are open, so a local port could not be created.',
  };
  return { code: err.code || 'LISTEN_FAILED', message: m[err.code] || `The dashboard server could not start (${err.message}).` };
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooBig = false;
    const chunks = [];
    req.on('data', (c) => {
      if (tooBig) return;
      size += c.length;
      if (size > max) { tooBig = true; chunks.length = 0; reject(Object.assign(new Error('That request is too large.'), { status: 413 })); } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

class Dashboard {
  constructor(ctx) {
    this.ctx = ctx;
    this.server = null;
    this.port = null;
    this.token = null;
    this.startedAt = null;
    this.reused = null;
    this.clients = new Set();
    this.watch = null;
    this.rev = '';
    this._files = new Map();
    this._exit = null;
  }

  get running() { return Boolean(this.server && this.server.listening); }
  lockPath() { return path.join(this.ctx.paths.runtimeDir, 'dashboard.json'); }
  address() { return `http://127.0.0.1:${this.reused ? this.reused.port : this.port}`; }
  url() { return `${this.address()}/#k=${this.reused ? this.reused.token : this.token}`; }
  info(extra = {}) { return { ok: true, address: this.address(), url: this.url(), port: this.reused ? this.reused.port : this.port, reused: Boolean(this.reused), ...extra }; }

  /** Start the dashboard, or reuse one that is already running for this data folder. Never throws. */
  async start() {
    if (this.running) return this.info({ already: true });
    if (this.reused) { if (await pingServer(this.reused.port)) return this.info({ already: true }); this.reused = null; }
    const lock = readJsonSafe(this.lockPath());
    if (lock.ok && lock.value && lock.value.port && await pingServer(lock.value.port)) {
      this.reused = { port: lock.value.port, token: lock.value.token, pid: lock.value.pid };
      return this.info({ pid: lock.value.pid });
    }
    try { fs.unlinkSync(this.lockPath()); } catch { /* no stale lock */ }
    return this._listen();
  }

  _listen() {
    return new Promise((resolve) => {
      const token = crypto.randomBytes(24).toString('base64url');
      const server = http.createServer((req, res) => {
        this._handle(req, res).catch((e) => {
          this.ctx.log.error('dashboard.request', { message: e.message });
          if (!res.headersSent) {
            if (e.status === 413) { res.setHeader('Connection', 'close'); res.once('finish', () => req.destroy()); }
            this._json(res, e.status || 500, { error: { code: e.status === 413 ? 'TOO_LARGE' : 'SERVER_ERROR', message: e.status ? e.message : 'Something went wrong inside the dashboard server.' } });
          }
          else res.end();
        });
      });
      server.requestTimeout = 60000;
      server.headersTimeout = 15000;
      let settled = false;
      const onError = (err) => { if (settled) return; settled = true; resolve({ ok: false, error: listenProblem(err) }); };
      server.once('error', onError);
      server.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
        if (settled) return;
        settled = true;
        server.removeListener('error', onError);
        server.on('error', (e) => this.ctx.log.error('dashboard.server', { message: e.message }));
        server.unref();
        this.server = server;
        this.port = server.address().port;
        this.token = token;
        this.startedAt = new Date(this.ctx.services.now()).toISOString();
        try { writeJsonAtomic(this.lockPath(), { pid: process.pid, port: this.port, token, startedAt: this.startedAt, version: this.ctx.version }, { mode: 0o600 }); } catch (e) { this.ctx.log.warn('dashboard.lock', { message: e.message }); }
        this.watch = setInterval(() => this._tick(), 1500);
        this.watch.unref();
        this._tick();
        this._exit = () => this._unlinkLock();
        process.once('exit', this._exit);
        this.ctx.log.info('dashboard.start', { port: this.port });
        resolve(this.info());
      });
    });
  }

  _unlinkLock() {
    try {
      const lock = readJsonSafe(this.lockPath());
      if (lock.ok && lock.value && lock.value.port === this.port && lock.value.token === this.token) fs.unlinkSync(this.lockPath());
    } catch { /* ignore */ }
  }

  /** Stop our own server cleanly. If we only reused another session's dashboard, we just let go of it. */
  async stop() {
    if (this.watch) { clearInterval(this.watch); this.watch = null; }
    for (const c of this.clients) { try { c.end(); } catch { /* ignore */ } }
    this.clients.clear();
    const s = this.server;
    this.server = null;
    if (s) {
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 1500);
        t.unref();
        s.close(() => { clearTimeout(t); resolve(); });
        if (s.closeAllConnections) s.closeAllConnections();
      });
      this._unlinkLock();
      if (this._exit) { process.removeListener('exit', this._exit); this._exit = null; }
      this.ctx.log.info('dashboard.stop', { port: this.port });
    }
    this.port = null;
    this.token = null;
    this.reused = null;
    this.rev = '';
    return { ok: true };
  }

  /** Server-sent event to every open browser tab. */
  emit(type, payload = {}) {
    if (!this.clients.size) return;
    const msg = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const c of this.clients) { try { c.write(msg); } catch { this.clients.delete(c); } }
  }

  /** Notice changes made by the terminal (or another Orkardch session) and tell the browser. */
  _tick() {
    const { ctx } = this;
    try {
      ctx.state.load();
      const id = ctx.state.get('activeInvestigationId') || '';
      let rev = `${id}`;
      try { rev += `:${fs.statSync(path.join(ctx.paths.investigationsDir, `${id}.json`)).mtimeMs}`; } catch { /* none yet */ }
      try { rev += `:${fs.statSync(ctx.paths.investigationsDir).mtimeMs}`; } catch { /* none yet */ }
      rev += `:${ctx.config.get('offline')}`;
      if (rev !== this.rev) { const first = this.rev === ''; this.rev = rev; if (!first) this.emit('change', { rev }); }
    } catch { /* the watcher must never crash the app */ }
  }

  _headers(type, extra = {}) {
    return {
      'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': csp(Boolean(this.ctx.config.get('dashboard.mapTiles')) && !this.ctx.net.offline), ...extra,
    };
  }

  _json(res, status, obj) {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(status, this._headers('application/json; charset=utf-8', { 'Content-Length': body.length }));
    res.end(body);
  }

  _file(name) {
    if (!this._files.has(name)) this._files.set(name, fs.readFileSync(path.join(__dirname, name)));
    return this._files.get(name);
  }

  _authOk(key) {
    const tok = this.token || (this.reused && this.reused.token);
    if (!key || !tok) return false;
    const a = Buffer.from(String(key));
    const b = Buffer.from(tok);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async _handle(req, res) {
    const host = String(req.headers.host || '');
    const m = /^(127\.0\.0\.1|localhost|\[::1\]):(\d+)$/.exec(host);
    if (!m || Number(m[2]) !== this.port) return this._json(res, 421, { error: { code: 'BAD_HOST', message: 'Open the dashboard at the local address Orkardch printed in the terminal.' } });
    const u = new URL(req.url, `http://${host}`);
    const p = u.pathname;
    if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'HEAD') return this._json(res, 405, { error: { code: 'METHOD', message: 'Method not allowed.' } });
    if (req.method !== 'POST' && STATIC[p]) {
      const [file, type] = STATIC[p];
      let data;
      try { data = this._file(file); } catch { return this._json(res, 500, { error: { code: 'MISSING_FILES', message: `A dashboard file (${file}) is missing. Reinstall Orkardch.` } }); }
      res.writeHead(200, this._headers(type, { 'Content-Length': data.length }));
      return res.end(req.method === 'HEAD' ? undefined : data);
    }
    if (!p.startsWith('/api/')) return this._json(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
    if (p === '/api/ping') return this._json(res, 200, { app: 'orkardch', version: this.ctx.version, ok: true });
    if (!this._authOk(req.headers['x-orkardch-key'] || u.searchParams.get('k'))) {
      return this._json(res, 401, { error: { code: 'UNAUTHORIZED', message: 'This dashboard needs the private key that is part of the link Orkardch printed. Open that full address (including the part after #k=).' } });
    }
    if (p === '/api/events') return this._sse(req, res);
    let body = null;
    if (req.method === 'POST') {
      if (!/^application\/json/i.test(req.headers['content-type'] || '')) return this._json(res, 415, { error: { code: 'CONTENT_TYPE', message: 'Send JSON.' } });
      const text = await readBody(req, MAX_BODY);
      try { body = text ? JSON.parse(text) : {}; } catch { return this._json(res, 400, { error: { code: 'BAD_JSON', message: 'The request was not valid JSON.' } }); }
    }
    const { handleApi } = require('./dashboard-api');
    const r = await handleApi(this, { method: req.method, path: p, query: Object.fromEntries(u.searchParams), body });
    if (r.raw !== undefined) {
      const buf = Buffer.from(r.raw);
      res.writeHead(r.status || 200, this._headers(r.type || 'application/octet-stream', { 'Content-Length': buf.length, ...(r.headers || {}) }));
      return res.end(buf);
    }
    return this._json(res, r.status || 200, r.json);
  }

  _sse(req, res) {
    res.writeHead(200, this._headers('text/event-stream', { 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' }));
    res.write(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ rev: this.rev })}\n\n`);
    this.clients.add(res);
    const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 25000);
    hb.unref();
    req.on('close', () => { clearInterval(hb); this.clients.delete(res); });
  }
}

/** Open an address in the phone's or computer's browser. Returns {ok, via}. Never throws. */
async function openInBrowser(ctx, url) {
  const { commandExists } = require('./tunnelr-adapter');
  const cp = ctx.services.childProcess;
  const termux = ctx.termux || Boolean(ctx.env.TERMUX_VERSION);
  const candidates = termux ? [['termux-open-url', [url]], ['am', ['start', '-a', 'android.intent.action.VIEW', '-d', url]]]
    : process.platform === 'darwin' ? [['open', [url]]] : [['xdg-open', [url]]];
  for (const [cmd, args] of candidates) {
    if (!commandExists(cmd, ctx.env)) continue;
    try {
      const child = cp.spawn(cmd, args, { stdio: 'ignore', detached: true });
      child.on('error', () => {});
      child.unref();
      return { ok: true, via: cmd };
    } catch { /* try the next one */ }
  }
  return { ok: false };
}

/** Print the dashboard address in the terminal, and offer to open it. */
async function announce(ctx, info, { module: title = 'Public Web Intelligence' } = {}) {
  const ui = ctx.ui;
  ui.print(`Starting ${title}...`);
  ui.print('Initializing local dashboard...');
  if (!info.ok) {
    ui.warn(`The local dashboard could not start: ${info.error.message}`);
    ui.note('The terminal tools still work normally. Try again from the Dashboard menu item.');
    ctx.session.setError({ code: info.error.code, message: info.error.message });
    return false;
  }
  ui.print(info.reused ? `Dashboard already running at ${info.address}  (shared with another Orkardch session)` : `Server running at ${info.address}`);
  ui.print('Investigation workspace ready.');
  ui.note('Open this full address in Chrome (long-press to copy; it contains your private session key and only works on this phone):');
  ui.print(`  ${info.url}`);
  const mode = ctx.config.get('dashboard.autoOpen');
  const tty = Boolean(ctx.prompter && ctx.prompter.input && ctx.prompter.input.isTTY);
  if (mode === 'on' || (mode === 'ask' && tty && await ctx.ask.confirm('Open it in the browser now?', { def: true, step: 'web.dashboard.open' }))) {
    const r = await openInBrowser(ctx, info.url);
    ui.note(r.ok ? `Asked the system to open it (${r.via}).` : 'Could not open a browser automatically. Copy the address above into Chrome.');
  }
  return true;
}

module.exports = { Dashboard, openInBrowser, announce, pingServer, STATIC, csp };
