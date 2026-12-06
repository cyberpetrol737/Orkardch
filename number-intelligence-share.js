(function () {
  'use strict';
  var app = document.getElementById('app');
  var m = /^\/s\/([A-Za-z0-9_-]{16,80})$/.exec(location.pathname);
  var token = m && m[1];
  var session = null, watchId = null, hb = null, clock = null, lastSent = 0, updates = 0, lastAcc = null, lastAt = null, skew = 0, ended = false;

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function clear() { while (app.firstChild) app.removeChild(app.firstChild); }
  function hhmm(ms) { var d = new Date(ms); return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
  function api(path, body, bearer) {
    var headers = { 'content-type': 'application/json' };
    if (bearer) headers.authorization = 'Bearer ' + bearer;
    return fetch(path, { method: 'POST', headers: headers, body: JSON.stringify(body || {}), cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, json: j }; }); });
  }
  function message(title, text, warn) {
    clear();
    app.appendChild(el('h1', '', title));
    app.appendChild(el('div', 'box' + (warn ? ' warn' : ''), text));
  }

  function consent(info) {
    clear();
    app.appendChild(el('h1', '', 'Someone is asking to see your location'));
    var box = el('div', 'box');
    var p = el('p'); p.appendChild(el('span', 'who', info.label)); p.appendChild(document.createTextNode(' asks you to share your location for ' + info.durationMinutes + ' minutes.'));
    box.appendChild(p);
    box.appendChild(el('p', 'small', 'Their reason, in their words:'));
    box.appendChild(el('div', 'why', info.purpose));
    app.appendChild(box);

    app.appendChild(el('h2', '', 'What is shared'));
    var ul = el('ul'); ['Your device\u2019s latitude and longitude', 'How accurate the reading is', 'The time of each update'].forEach(function (t) { ul.appendChild(el('li', '', t)); }); app.appendChild(ul);
    app.appendChild(el('p', 'small', 'Not shared: your name, phone number, contacts, photos, messages or anything else on your phone.'));
    app.appendChild(el('h2', '', 'Who can see it'));
    app.appendChild(el('p', '', 'Only the person who sent you this link, in their Orkardch app. It is sent over an encrypted connection and deleted after a short time.'));
    app.appendChild(el('h2', '', 'You stay in control'));
    var ul2 = el('ul');
    ['Nothing is shared until you tap \u201cShare my location\u201d and then allow your browser\u2019s location question.', 'A green banner shows while sharing is active, with a big Stop button.', 'It only works while this page stays open, and it ends by itself after ' + info.durationMinutes + ' minutes.'].forEach(function (t) { ul2.appendChild(el('li', '', t)); });
    app.appendChild(ul2);
    app.appendChild(el('div', 'box warn', 'If you were not expecting this, or you do not know this person, close this page. Nothing has been shared.'));
    var yes = el('button', 'primary', 'Share my location'); var no = el('button', '', 'No thanks');
    yes.onclick = function () { yes.disabled = true; no.disabled = true; start(info); };
    no.onclick = function () { api('/api/invite/decline', { token: token }).then(function () { message('Nothing was shared', 'You chose not to share. No location was obtained or sent. You can close this page.'); }); };
    app.appendChild(yes); app.appendChild(no);
  }

  function start(info) {
    if (!window.isSecureContext || !navigator.geolocation) { message('This page cannot share your location', 'Your browser only allows location sharing on secure (https) pages. Ask the sender for a secure link. Nothing has been shared.', true); return; }
    app.appendChild(el('p', 'small', 'Waiting for your browser to ask for permission...'));
    navigator.geolocation.getCurrentPosition(function (pos) {
      api('/api/invite/approve', { token: token, confirm: true }).then(function (r) {
        if (r.status !== 200) { message('Could not start sharing', (r.json && r.json.error && r.json.error.message) || 'This invitation can no longer be used.', true); return; }
        session = { token: r.json.sessionToken, endsAt: r.json.endsAt, minutes: r.json.durationMinutes };
        live(info);
        send(pos, true);
        watchId = navigator.geolocation.watchPosition(function (p) { send(p, false); }, function () { /* keep waiting for the next fix */ }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
        hb = setInterval(heartbeat, 10000);
      });
    }, function () {
      api('/api/invite/decline', { token: token }).then(function () { message('No location was shared', 'Your browser did not give permission (or you chose not to). No location was obtained or sent. You can close this page.'); });
    }, { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 });
  }

  var ui = {};
  function live(info) {
    clear();
    var box = el('div', 'live'); box.setAttribute('role', 'status');
    var head = el('p'); head.appendChild(el('span', 'dot')); head.appendChild(el('b', 'tag', 'SHARING ACTIVE')); box.appendChild(head);
    box.appendChild(el('p', '', 'Your location is being sent to ' + info.label + '.'));
    var dl = el('dl', 'kv');
    function row(k, id) { dl.appendChild(el('dt', '', k)); var dd = el('dd', '', '-'); dl.appendChild(dd); ui[id] = dd; }
    row('Started', 'started'); row('Ends', 'ends'); row('Time left', 'left'); row('Last update', 'last'); row('Accuracy', 'acc'); row('Updates sent', 'n');
    box.appendChild(dl); app.appendChild(box);
    ui.started.textContent = hhmm(session.endsAt - session.minutes * 60000 + skew);
    ui.ends.textContent = hhmm(session.endsAt + skew);
    var stop = el('button', 'stop', 'Stop sharing now'); stop.onclick = function () { stop.disabled = true; finish('stopped', true); };
    app.appendChild(stop);
    app.appendChild(el('p', 'small', 'Keep this page open. If you close it or lock your phone, updates may pause. You can stop at any time.'));
    clock = setInterval(tick, 1000); tick();
  }
  function tick() {
    if (!session || ended) return;
    var left = session.endsAt - (Date.now() + skew);
    if (left <= 0) { finish('expired', false); return; }
    ui.left.textContent = Math.floor(left / 60000) + ' min ' + String(Math.floor(left / 1000) % 60).padStart(2, '0') + ' s';
    ui.last.textContent = lastAt ? Math.max(0, Math.round((Date.now() - lastAt) / 1000)) + ' s ago' : 'waiting for a location fix';
    ui.acc.textContent = lastAcc === null ? 'not reported' : '\u00b1 ' + lastAcc + ' m';
    ui.n.textContent = String(updates);
  }
  function send(pos, force) {
    if (ended || !session) return;
    var now = Date.now();
    if (!force && now - lastSent < 5000) return;
    lastSent = now;
    api('/api/session/location', { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy, ts: pos.timestamp }, session.token).then(function (r) {
      if (r.status === 200) { updates = r.json.updates; lastAt = Date.now(); lastAcc = pos.coords.accuracy === null || pos.coords.accuracy === undefined ? null : Math.round(pos.coords.accuracy); }
      else if (r.status === 410 || r.status === 401 || r.status === 404) finish((r.json && r.json.reason) || 'ended', false);
    });
  }
  function heartbeat() {
    if (ended || !session) return;
    api('/api/session/status', {}, session.token).then(function (r) { if (r.status !== 200 || !r.json.active) finish((r.json && r.json.reason) || 'ended', false); });
  }
  function finish(reason, tellServer) {
    if (ended) return; ended = true;
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    clearInterval(hb); clearInterval(clock);
    var done = tellServer && session ? api('/api/session/stop', {}, session.token) : Promise.resolve();
    done.then(function () {
      var why = reason === 'stopped' ? 'You stopped sharing.' : reason === 'revoked' ? 'The person who invited you ended the session.' : reason === 'expired' ? 'The sharing time ran out.' : 'Sharing has ended.';
      message('Sharing has stopped', why + ' Nothing more will be sent. You can close this page.');
    });
  }

  if (!token) { message('This link is not valid', 'Check that you opened the whole link.', true); return; }
  api('/api/invite/info', { token: token }).then(function (r) {
    if (r.status !== 200) { message('This invitation is not valid', 'It may have expired, been withdrawn, or been copied incorrectly. Nothing has been shared.', true); return; }
    var info = r.json; skew = info.now - Date.now();
    if (info.status === 'pending') consent(info);
    else if (info.status === 'active') message('This invitation was already used', 'Sharing already started from this link. Ask the sender for a new invitation if you want to share again.', true);
    else if (info.status === 'declined') message('This invitation was declined', 'No location was shared.');
    else message('This invitation is no longer open', 'It has ended or expired. Nothing is being shared.');
  }).catch(function () { message('Could not reach the server', 'Check your connection and reload the page. Nothing has been shared.', true); });
}());
