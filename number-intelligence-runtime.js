'use strict';
// One place that owns the Number Intelligence objects for a running Orkardch session.
const { ConsentManager } = require('./number-intelligence-consent');
const { ConsentServer } = require('./number-intelligence-consent-server');

function runtime(ctx) {
  if (!ctx._numbers) {
    const consent = new ConsentManager(ctx);
    ctx._numbers = { consent, server: new ConsentServer(ctx, consent), runs: new Map() };
  }
  return ctx._numbers;
}
async function stopRuntime(ctx) { if (ctx._numbers) await ctx._numbers.server.stop(); }

module.exports = { runtime, stopRuntime };
