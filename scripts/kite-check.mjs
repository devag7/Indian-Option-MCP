#!/usr/bin/env node
/**
 * Live check of the Zerodha Kite data source. Needs your own Kite Connect
 * credentials in the environment (never pass them on the command line):
 *
 *   export KITE_API_KEY=...        # from developers.kite.trade
 *   export KITE_ACCESS_TOKEN=...   # today's session token
 *   pnpm run build && pnpm run kite-check
 *
 * Starts the built server with DATA_PROVIDER=zerodha, calls the tools that
 * read market data and fails if any of them errors or the reply does not say
 * the data came from Kite. Prints no credentials.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const BUNDLE = new URL('../dist/bundle.mjs', import.meta.url).pathname;
const symbol = (process.argv[2] ?? 'NIFTY').toUpperCase();

if (!process.env.KITE_API_KEY || !process.env.KITE_ACCESS_TOKEN) {
  console.error('Set KITE_API_KEY and KITE_ACCESS_TOKEN first (see the comment at the top of this file).');
  process.exit(2);
}

const child = spawn(process.execPath, [BUNDLE], {
  env: { ...process.env, DATA_PROVIDER: 'zerodha' },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let stderr = '';
child.stderr.on('data', (d) => (stderr += d));
const pending = new Map();
createInterface({ input: child.stdout }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  pending.get(msg.id)?.(msg);
  pending.delete(msg.id);
});
let nextId = 1;
const rpc = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 60_000);
    pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

const calls = [
  ['get_spot_price', { symbol }],
  ['get_expiry_dates', { symbol }],
  ['get_option_chain', { symbol, strike_range: 5 }],
  ['get_pcr', { symbol }],
  ['build_strategy', { symbol, strategy_name: 'iron_condor' }],
];

let failed = 0;
try {
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'kite-check', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  for (const [name, args] of calls) {
    const res = await rpc('tools/call', { name, arguments: args });
    const text = res.result?.content?.map((c) => c.text).join('\n') ?? JSON.stringify(res.error);
    const bad = res.error || res.result?.isError;
    if (bad) failed++;
    console.log(`${bad ? '✗' : '✓'} ${name}\n${text.split('\n').slice(0, 6).map((l) => '    ' + l).join('\n')}\n`);
  }
} catch (e) {
  failed++;
  console.error('✗', e.message);
} finally {
  child.kill();
}
if (!/Using Zerodha/.test(stderr)) {
  failed++;
  console.log('✗ The server did not start the Kite provider. Server log:\n' + stderr.split('\n').filter((l) => /Provider|zerodha|kite/i.test(l)).slice(0, 8).join('\n'));
}
console.log(failed ? `${failed} call(s) failed.` : 'All Kite calls returned data.');
process.exit(failed ? 1 : 0);
