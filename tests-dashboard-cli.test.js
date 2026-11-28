'use strict';
// Real-process tests: the actual `orkardch` program, started like a user would, with a throw-away HOME.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const BIN = path.join(__dirname, 'orkardch.js');
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'orkardch-e2e-'));

function start(home) {
  const child = spawn(process.execPath, [BIN], { cwd: os.tmpdir(), env: { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', NO_COLOR: '1', TERM: 'xterm', COLUMNS: '80' } });
  const p = { child, out: '', exited: new Promise((r) => child.on('exit', (code, sig) => r({ code, sig }))) };
  child.stdout.on('data', (d) => { p.out += d; });
  child.stderr.on('data', (d) => { p.out += d; });
  p.wait = async (re, ms = 15000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const m = re.exec(p.out); if (m) return m; await new Promise((r) => setTimeout(r, 50)); }
    throw new Error(`Timed out waiting for ${re}. Output so far:\n${p.out.slice(-1500)}`);
  };
  return p;
}
function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { const r = findFile(full, name); if (r) return r; } else if (e.name === name) return full;
  }
  return null;
}
const get = (port, p, key) => new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port, path: p, headers: { host: `127.0.0.1:${port}`, ...(key ? { 'x-orkardch-key': key } : {}) } }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
  req.on('error', (e) => resolve({ error: e.code }));
  req.end();
});
const parse = (out) => { const m = /(http:\/\/127\.0\.0\.1:(\d+))\/#k=([\w-]+)/.exec(out); return m && { port: Number(m[2]), key: m[3] }; };

test('entering Public Web Intelligence starts the dashboard; quitting stops it and removes the lock', async () => {
  const home = tmpHome();
  const a = start(home);
  try {
    a.child.stdin.write('2\n');
    await a.wait(/Investigation workspace ready\./);
    const order = ['Starting Public Web Intelligence...', 'Initializing local dashboard...', 'Server running at http://127.0.0.1:', 'Investigation workspace ready.'].map((s) => a.out.indexOf(s));
    assert.ok(order.every((i) => i >= 0) && order.every((v, i) => i === 0 || v > order[i - 1]), 'the startup messages appear in order');
    const { port, key } = parse(a.out);
    assert.ok(port > 1024);
    assert.equal((await get(port, '/api/ping')).status, 200);
    assert.equal((await get(port, '/api/state')).status, 401, 'the key is required');
    const st = await get(port, '/api/state', key);
    assert.equal(st.status, 200);
    assert.equal(JSON.parse(st.body).session.offline, false);
    const lock = findFile(home, 'dashboard.json');
    assert.ok(lock && JSON.parse(fs.readFileSync(lock, 'utf8')).port === port, 'lock file records the port');
    a.child.stdin.write('0\n0\n');
    const ex = await a.exited;
    assert.equal(ex.code, 0, a.out.slice(-600));
    assert.equal((await get(port, '/api/ping')).error, 'ECONNREFUSED', 'the port is closed after quitting');
    assert.equal(fs.existsSync(lock), false, 'the lock file is removed');
  } finally { a.child.kill('SIGKILL'); fs.rmSync(home, { recursive: true, force: true }); }
});

test('a second launch shares the running dashboard, and quitting it does not stop the first', async () => {
  const home = tmpHome();
  const a = start(home);
  const b = start(home);
  try {
    a.child.stdin.write('2\n');
    await a.wait(/Investigation workspace ready\./);
    const first = parse(a.out);
    b.child.stdin.write('2\n');
    await b.wait(/already running at http:\/\/127\.0\.0\.1:\d+/);
    assert.equal(parse(b.out).port, first.port, 'same dashboard, no second server');
    b.child.stdin.write('0\n0\n');
    assert.equal((await b.exited).code, 0);
    assert.equal((await get(first.port, '/api/state', first.key)).status, 200, 'the first session is unaffected');
    a.child.stdin.write('0\n0\n');
    assert.equal((await a.exited).code, 0);
    assert.equal((await get(first.port, '/api/ping')).error, 'ECONNREFUSED');
  } finally { a.child.kill('SIGKILL'); b.child.kill('SIGKILL'); fs.rmSync(home, { recursive: true, force: true }); }
});

test('after a hard kill leaves a stale lock, the next launch recovers and starts a fresh dashboard', async () => {
  const home = tmpHome();
  const a = start(home);
  let b;
  try {
    a.child.stdin.write('2\n');
    await a.wait(/Investigation workspace ready\./);
    const first = parse(a.out);
    a.child.kill('SIGKILL');
    await a.exited;
    const lock = findFile(home, 'dashboard.json');
    assert.ok(lock, 'the kill left the lock behind');
    b = start(home);
    b.child.stdin.write('2\n');
    await b.wait(/Server running at http:\/\/127\.0\.0\.1:\d+/);
    assert.doesNotMatch(b.out, /already running/);
    const second = parse(b.out);
    assert.equal((await get(second.port, '/api/state', second.key)).status, 200);
    assert.notEqual(second.key, first.key, 'a new private key is generated');
    b.child.stdin.write('0\n0\n');
    assert.equal((await b.exited).code, 0);
  } finally { a.child.kill('SIGKILL'); if (b) b.child.kill('SIGKILL'); fs.rmSync(home, { recursive: true, force: true }); }
});

test('the other tools still work and never start a server', async () => {
  const home = tmpHome();
  const a = start(home);
  try {
    a.child.stdin.write('0\n');
    const ex = await a.exited;
    assert.equal(ex.code, 0);
    assert.doesNotMatch(a.out, /Server running|local dashboard/i);
    assert.equal(findFile(home, 'dashboard.json'), null);
  } finally { a.child.kill('SIGKILL'); fs.rmSync(home, { recursive: true, force: true }); }
});
