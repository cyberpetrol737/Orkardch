'use strict';
// Consent-based location sharing: invitations, sessions, expiry, revocation, encrypted storage.
//  * Only the person who OPENS an invitation and explicitly approves it can start sharing.
//  * Tokens are random 256-bit values. Only their SHA-256 hashes are stored, so a copy of the data file cannot be used to log in.
//  * Location points are encrypted at rest with AES-256-GCM (key file owner-only) and deleted after a retention period.
//  * Nothing here is reachable from an ordinary phone-number lookup.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeJsonAtomic, readJsonSafe } = require('./storage-jsonstore');
const { OrkardchError } = require('./core-errors');

const MAX_POINTS = 600;
const MIN_INTERVAL_MS = 2000;
const STALE_MS = 90 * 1000;
const MAX_PENDING = 10;
const MAX_ACTIVE = 5;
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');
const safeEq = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const ENDED = new Set(['stopped', 'expired', 'revoked', 'declined', 'invite-expired']);

class ConsentManager {
  constructor(ctx) {
    this.ctx = ctx;
    const base = ctx.paths.dataDir || path.dirname(ctx.paths.investigationsDir);
    this.dir = path.join(base, 'consent');
    this.file = path.join(this.dir, 'sessions.json');
    this.keyFile = path.join(this.dir, 'consent.key');
    this.pendingTokens = new Map(); // memory only: lets the investigator show a pending link again while Orkardch runs
    this._key = null;
  }
  now() { return this.ctx.services.now(); }
  cfg(k) { return this.ctx.config.get(`numbers.consent.${k}`); }

  key() {
    if (this._key) return this._key;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (fs.existsSync(this.keyFile)) this._key = Buffer.from(fs.readFileSync(this.keyFile, 'utf8').trim(), 'hex');
    if (!this._key || this._key.length !== 32) {
      this._key = crypto.randomBytes(32);
      fs.writeFileSync(this.keyFile, this._key.toString('hex'), { mode: 0o600 });
    }
    return this._key;
  }
  seal(obj, aad) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key(), iv);
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  }
  open(b64, aad) {
    try {
      const raw = Buffer.from(b64, 'base64');
      const d = crypto.createDecipheriv('aes-256-gcm', this.key(), raw.subarray(0, 12));
      d.setAAD(Buffer.from(aad));
      d.setAuthTag(raw.subarray(12, 28));
      return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'));
    } catch { return null; } // tampered or wrong key: never trusted
  }

  load() {
    const r = readJsonSafe(this.file);
    return r.ok && r.value && r.value.sessions ? r.value : { schema: 1, sessions: {} };
  }
  save(data) { fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 }); writeJsonAtomic(this.file, data, { mode: 0o600 }); }
  mutate(fn) { const d = this.load(); const out = fn(d); this.save(d); return out; }

  /** Bring every session up to date: expire what has run out and delete what is past retention. */
  tick() {
    const now = this.now();
    const ended = [];
    this.mutate((d) => {
      for (const s of Object.values(d.sessions)) {
        if (s.status === 'pending' && now >= s.inviteExpiresAt) { this._end(s, 'invite-expired', now); ended.push(s); }
        else if (s.status === 'active' && now >= s.endsAt) { this._end(s, 'expired', now); ended.push(s); }
        if (ENDED.has(s.status) && s.purgeAt && now >= s.purgeAt && s.points.length) { s.points = []; s.purgedAt = now; }
      }
    });
    for (const s of ended) this._audit(s);
    return ended.length;
  }
  _end(s, status, now) {
    s.status = status; s.endedAt = now; s.endReason = status;
    const hours = Number(this.cfg('retentionHours'));
    if (!hours) { s.points = []; s.purgedAt = now; } else s.purgeAt = now + hours * 3600e3;
    this.pendingTokens.delete(s.id);
  }
  _audit(s) {
    if (!s.investigationId) return;
    try {
      this.ctx.store.addFinding(s.investigationId, { type: 'consent_session', value: s.status, subject: s.label, attribute: 'location_sharing_session', statementType: 'observation', source: { module: 'number-intelligence', publisher: 'Orkardch consent workflow', description: 'Record of a consent-based location-sharing session. It contains no coordinates.', retrievedAt: new Date(s.endedAt).toISOString() }, data: { sessionId: s.id, createdAt: new Date(s.createdAt).toISOString(), approvedAt: s.approvedAt ? new Date(s.approvedAt).toISOString() : null, endedAt: new Date(s.endedAt).toISOString(), endReason: s.endReason, durationMinutes: Math.round(s.durationMs / 60000), updates: s.updates, purpose: s.purpose } }, { module: 'number-intelligence' });
    } catch (e) { this.ctx.log.warn('consent.audit', { message: String(e.message).slice(0, 100) }); }
    if (this.ctx._dashboard) this.ctx._dashboard.emit('consent', { id: s.id, status: s.status });
  }
  _emit(s) { if (this.ctx._dashboard) this.ctx._dashboard.emit('consent', { id: s.id, status: s.status }); }

  // ---------------------------------------------------------------- investigator side
  createInvite({ label, purpose, durationMinutes, inviteMinutes, note, investigationId }) {
    this.tick();
    const lab = String(label || '').trim().slice(0, 60);
    const why = String(purpose || '').trim().slice(0, 300);
    if (lab.length < 2) throw new OrkardchError('BAD_LABEL', 'Say who is asking (shown to the person you invite).');
    if (why.length < 8) throw new OrkardchError('BAD_PURPOSE', 'Write the reason for the request in a sentence. The person will read it before deciding.');
    const max = Number(this.cfg('maxDurationMinutes'));
    const dur = Math.round(Number(durationMinutes || this.cfg('defaultDurationMinutes')));
    if (!(dur >= 5 && dur <= max)) throw new OrkardchError('BAD_DURATION', `Sharing time must be between 5 and ${max} minutes.`);
    const inv = Math.round(Number(inviteMinutes || this.cfg('inviteMinutes')));
    if (!(inv >= 5 && inv <= 1440)) throw new OrkardchError('BAD_INVITE', 'An invitation must stay valid between 5 and 1440 minutes.');
    const token = newToken();
    const id = `cs_${crypto.randomBytes(5).toString('hex')}`;
    const now = this.now();
    this.mutate((d) => {
      const all = Object.values(d.sessions);
      if (all.filter((s) => s.status === 'pending').length >= MAX_PENDING) throw new OrkardchError('TOO_MANY', `There are already ${MAX_PENDING} unanswered invitations. Revoke some first.`);
      if (all.filter((s) => s.status === 'active').length >= MAX_ACTIVE) throw new OrkardchError('TOO_MANY', `There are already ${MAX_ACTIVE} active sessions.`);
      d.sessions[id] = { id, label: lab, purpose: why, note: note ? String(note).slice(0, 200) : null, investigationId: investigationId || null, createdAt: now, inviteExpiresAt: now + inv * 60000, durationMs: dur * 60000, status: 'pending', inviteHash: sha256(token), sessionHash: null, approvedAt: null, endsAt: null, endedAt: null, endReason: null, updates: 0, lastUpdateAt: null, lastAccuracy: null, points: [] };
    });
    this.pendingTokens.set(id, token);
    this._emit({ id, status: 'pending' });
    return { id, token, session: this.publicView(this.load().sessions[id]) };
  }
  tokenFor(id) { return this.pendingTokens.get(id) || null; }

  publicView(s) {
    const now = this.now();
    let status = s.status;
    if (status === 'active' && now >= s.endsAt) status = 'expired';
    if (status === 'pending' && now >= s.inviteExpiresAt) status = 'invite-expired';
    const age = s.lastUpdateAt ? now - s.lastUpdateAt : null;
    return { id: s.id, label: s.label, purpose: s.purpose, note: s.note, investigationId: s.investigationId, status, createdAt: s.createdAt, inviteExpiresAt: s.inviteExpiresAt, approvedAt: s.approvedAt, endsAt: s.endsAt, endedAt: s.endedAt, endReason: s.endReason, durationMinutes: Math.round(s.durationMs / 60000), updates: s.updates, lastUpdateAt: s.lastUpdateAt, lastAccuracy: s.lastAccuracy, secondsSinceUpdate: age === null ? null : Math.round(age / 1000), freshness: status !== 'active' ? 'not-active' : age === null ? 'waiting' : age <= STALE_MS ? 'current' : 'stale', pointsKept: s.points.length, purgeAt: s.purgeAt || null };
  }
  list() { this.tick(); return Object.values(this.load().sessions).sort((a, b) => b.createdAt - a.createdAt).map((s) => this.publicView(s)); }
  details(id, { points = 100 } = {}) {
    this.tick();
    const s = this.load().sessions[id];
    if (!s) throw new OrkardchError('NOT_FOUND', 'That sharing session does not exist.');
    const pts = s.points.slice(-Math.min(points, MAX_POINTS)).map((p) => { const v = this.open(p.enc, `${s.id}:${p.at}`); return v ? { at: p.at, lat: v.lat, lon: v.lon, accuracy: v.acc, deviceTime: v.ts } : null; }).filter(Boolean);
    return { ...this.publicView(s), points: pts, tampered: s.points.length - pts.length > 0 && s.points.slice(-Math.min(points, MAX_POINTS)).length !== pts.length };
  }
  revoke(id) {
    const now = this.now();
    let hit = null;
    this.mutate((d) => { const s = d.sessions[id]; if (!s) throw new OrkardchError('NOT_FOUND', 'That sharing session does not exist.'); if (!ENDED.has(s.status)) { this._end(s, 'revoked', now); hit = s; } });
    if (hit) this._audit(hit);
    return this.publicView(this.load().sessions[id]);
  }
  remove(id) { this.mutate((d) => { if (!d.sessions[id]) throw new OrkardchError('NOT_FOUND', 'That sharing session does not exist.'); delete d.sessions[id]; }); this.pendingTokens.delete(id); this._emit({ id, status: 'deleted' }); }

  // ---------------------------------------------------------------- recipient side (reached only through the consent server)
  _byInvite(d, token) { const h = sha256(token); return Object.values(d.sessions).find((s) => safeEq(s.inviteHash, h)) || null; }
  _bySession(d, token) { const h = sha256(token); return Object.values(d.sessions).find((s) => s.sessionHash && safeEq(s.sessionHash, h)) || null; }
  inviteInfo(token) {
    this.tick();
    const s = this._byInvite(this.load(), String(token || ''));
    if (!s) return null;
    const v = this.publicView(s);
    return { status: v.status, label: v.label, purpose: v.purpose, durationMinutes: v.durationMinutes, inviteExpiresAt: v.inviteExpiresAt, now: this.now() };
  }
  approve(token) {
    this.tick();
    const now = this.now();
    const sessionToken = newToken();
    let out = null;
    this.mutate((d) => {
      const s = this._byInvite(d, String(token || ''));
      if (!s) throw new OrkardchError('INVALID', 'This invitation is not valid.');
      if (s.status !== 'pending') throw new OrkardchError('NOT_PENDING', s.status === 'active' ? 'This invitation has already been used.' : 'This invitation is no longer open.');
      s.status = 'active'; s.approvedAt = now; s.endsAt = now + s.durationMs; s.sessionHash = sha256(sessionToken);
      out = { sessionToken, endsAt: s.endsAt, durationMinutes: Math.round(s.durationMs / 60000), id: s.id };
    });
    this.pendingTokens.delete(out.id);
    this._emit({ id: out.id, status: 'active' });
    return out;
  }
  decline(token) {
    const now = this.now();
    let hit = null;
    this.mutate((d) => { const s = this._byInvite(d, String(token || '')); if (s && s.status === 'pending') { this._end(s, 'declined', now); hit = s; } });
    if (hit) this._audit(hit);
    return Boolean(hit);
  }
  submit(sessionToken, p) {
    this.tick();
    const now = this.now();
    // Strict: only real numbers (or numeric text) count. null, empty text and booleans must never turn into 0.
    const num = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN);
    const lat = num(p && p.lat); const lon = num(p && p.lon);
    const acc = p && p.accuracy !== null && p.accuracy !== undefined && p.accuracy !== '' ? num(p.accuracy) : null;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new OrkardchError('BAD_POINT', 'The location was not valid.');
    if (acc !== null && !(Number.isFinite(acc) && acc >= 0 && acc <= 200000)) throw new OrkardchError('BAD_POINT', 'The accuracy was not valid.');
    let out = null;
    this.mutate((d) => {
      const s = this._bySession(d, String(sessionToken || ''));
      if (!s) throw new OrkardchError('INVALID', 'This sharing session is not valid.');
      if (s.status !== 'active') { const e = new OrkardchError('ENDED', 'Sharing has ended.'); e.reason = s.endReason || s.status; throw e; }
      if (s.lastUpdateAt && now - s.lastUpdateAt < MIN_INTERVAL_MS) throw new OrkardchError('TOO_FAST', 'Updates are coming too fast.');
      const point = { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6, acc: acc === null ? null : Math.round(acc), ts: Number.isFinite(Number(p.ts)) ? Number(p.ts) : null };
      s.points.push({ at: now, enc: this.seal(point, `${s.id}:${now}`) });
      if (s.points.length > MAX_POINTS) s.points.splice(0, s.points.length - MAX_POINTS);
      s.updates++; s.lastUpdateAt = now; s.lastAccuracy = point.acc;
      out = { active: true, endsAt: s.endsAt, updates: s.updates, id: s.id };
    });
    this._emit({ id: out.id, status: 'active', update: true });
    return out;
  }
  status(sessionToken) {
    this.tick();
    const s = this._bySession(this.load(), String(sessionToken || ''));
    if (!s) return null;
    return { active: s.status === 'active', reason: s.status === 'active' ? null : (s.endReason || s.status), endsAt: s.endsAt, updates: s.updates };
  }
  stop(sessionToken) {
    const now = this.now();
    let hit = null;
    this.mutate((d) => { const s = this._bySession(d, String(sessionToken || '')); if (!s) throw new OrkardchError('INVALID', 'This sharing session is not valid.'); if (s.status === 'active') { this._end(s, 'stopped', now); hit = s; } });
    if (hit) this._audit(hit);
    return true;
  }
}

module.exports = { ConsentManager, STALE_MS, MIN_INTERVAL_MS, sha256 };
