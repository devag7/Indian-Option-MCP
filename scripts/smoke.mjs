#!/usr/bin/env node
/**
 * End-to-end smoke test: spawns the built bundle over stdio, lists tools,
 * calls every tool with valid and invalid inputs, and fails on:
 *  - non JSON-RPC bytes on stdout
 *  - isError for a valid call (unless the case is marked `mayFail`)
 *  - NaN / Infinity / undefined / [object Object] in result text
 *  - calls slower than TIMEOUT_MS
 *  - a tool with no smoke case
 *  - output that misses a case's `match` regex or hits its `notMatch` regex
 * Usage: node scripts/smoke.mjs [--only name,name] [--verbose]
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const BUNDLE = new URL('../dist/bundle.mjs', import.meta.url).pathname;
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS ?? 45_000);
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;
const verbose = args.includes('--verbose');

const today = new Date();
const plusDays = (n) => new Date(today.getTime() + n * 86_400_000).toISOString().slice(0, 10);

/** [tool, args, opts] — opts.expectError: the call must return isError; opts.mayFail: live-data dependent; opts.allowError: an error is fine only if its text matches this. */
const CASES = [
  ['get_option_chain', { symbol: 'NIFTY', strike_range: 5 }],
  ['get_option_chain', { symbol: 'BANKNIFTY', strike_range: 3 }],
  ['get_option_chain', { symbol: 'RELIANCE', strike_range: 3 }],
  ['get_option_chain', { symbol: 'SENSEX', strike_range: 3 }, { match: /official BSE F&O bhavcopy/ }],
  ['get_expiry_dates', { symbol: 'SENSEX' }],
  ['get_option_chain', { symbol: 'NOTASYMBOL' }, { expectError: true }],
  ['get_option_chain', { symbol: 'NIFTY', expiry: '2020-01-02' }, { expectError: true }],
  ['get_expiry_dates', { symbol: 'NIFTY' }],
  ['get_expiry_dates', { symbol: 'RELIANCE' }],
  ['get_spot_price', { symbol: 'NIFTY' }],
  ['get_spot_price', { symbol: 'INFY' }],
  ['calculate_greeks', { spot: 24000, strike: 24000, expiry_days: 7, iv: 14, type: 'CE' }],
  ['calculate_greeks', { spot: 24000, strike: 24000, expiry_days: 0, iv: 14, type: 'PE' }],
  ['calculate_greeks', { spot: 24000, strike: 24000, expiry_days: 7, iv: 0, type: 'CE' }, { expectError: true }],
  ['calculate_iv', { market_price: 180, spot: 24000, strike: 24000, expiry_days: 7, type: 'CE' }],
  ['calculate_iv', { market_price: 1, spot: 24000, strike: 22000, expiry_days: 7, type: 'CE' }, { expectError: true }],
  ['calculate_option_price', { spot: 24000, strike: 24200, expiry_days: 10, iv: 15, type: 'CE' }],
  ['what_if_greeks', { spot: 24000, strike: 24000, iv: 14, days_to_expiry: 7, type: 'PE' }],
  ['build_strategy', { symbol: 'NIFTY', strategy_name: 'iron_condor' }],
  ['build_strategy', { symbol: 'NIFTY', strategy_name: 'bull_call_spread' }, { notMatch: /Max Profit: Unlimited/ }],
  ['build_strategy', { symbol: 'NIFTY', strategy_name: 'short_strangle' }, { match: /Max Loss:\s+Unlimited/ }],
  ['build_strategy', { symbol: 'NIFTY', strategy_name: 'no_such_strategy' }, { expectError: true }],
  ['build_strategy', { symbol: 'NIFTY', strategy_name: 'calendar_call_spread' }, { notMatch: /₹0\.00 per share/ }],
  ['build_strategy', { symbol: 'RELIANCE', strategy_name: 'iron_condor' }],
  ['build_strategy', { symbol: 'TATASTEEL', strategy_name: 'bull_put_spread' }],
  ['custom_strategy', { symbol: 'NIFTY', legs: [{ type: 'CE', strike: 0, action: 'SELL' }] }, { expectError: true }],
  ['suggest_strategy', { outlook: 'NEUTRAL', risk_level: 'LOW' }],
  ['list_strategies', {}],
  ['list_strategies', { category: 'BULLISH' }],
  ['calculate_payoff', { legs: [{ type: 'CE', strike: 24000, premium: 150, qty: 1, action: 'BUY' }, { type: 'CE', strike: 24200, premium: 60, qty: 1, action: 'SELL' }], spot_price: 24000, lot_size: 75 }],
  ['calculate_payoff', { legs: [], spot_price: 24000, lot_size: 75 }, { expectError: true }],
  ['calculate_max_pain', { symbol: 'NIFTY' }],
  ['calculate_max_pain', { symbol: 'RELIANCE' }],
  ['get_pcr', { symbol: 'NIFTY' }],
  ['highest_oi_strikes', { symbol: 'BANKNIFTY', top_n: 3 }],
  ['oi_change_analysis', { symbol: 'NIFTY' }],
  ['iv_smile', { symbol: 'NIFTY' }],
  ['expected_move', { symbol: 'NIFTY' }],
  ['expected_move', { symbol: 'NIFTY', confidence: 2 }, { match: /95\.4%/ }],
  ['market_overview', {}],
  ['market_status', {}],
  ['lot_size', { symbol: 'NIFTY' }],
  ['lot_size', { symbol: 'RELIANCE' }],
  ['lot_size', { symbol: 'NOTASYMBOL' }, { expectError: true }],
  ['next_expiry', { symbol: 'NIFTY' }],
  ['next_expiry', { symbol: 'BANKNIFTY', weekly: true }],
  ['next_expiry', { symbol: 'RELIANCE' }],
  ['get_price_history', { symbol: 'NIFTY', days: 30 }],
  ['get_price_history', { symbol: 'RELIANCE', days: 30 }],
  ['historical_volatility', { symbol: 'NIFTY', window: 20 }],
  ['historical_volatility', { symbol: 'HDFCBANK' }],
  ['estimate_margin', { symbol: 'NIFTY', legs: [{ type: 'CE', strike: 24000, premium: 150, qty: 1, action: 'SELL' }, { type: 'PE', strike: 24000, premium: 140, qty: 1, action: 'SELL' }] }],
  ['probability_of_profit', { breakevens: [23700, 24300], spot_price: 24000, iv: 14, days_to_expiry: 7, strategy_type: 'CREDIT' }],
  ['probability_of_profit', { breakevens: [24150], spot_price: 24000, iv: 14, days_to_expiry: 7, strategy_type: 'DEBIT' }],
  ['position_sizing', { capital: 500000, risk_percent: 2, max_loss_per_lot: 5000, lot_size: 75 }, { match: /Recommended: 2 lot/ }],
  ['position_sizing', { capital: 500000, risk_percent: 2, max_loss_per_lot: 0, lot_size: 75 }, { expectError: true }],
  ['scan_high_oi', { symbol: 'NIFTY' }],
  ['unusual_activity', { symbol: 'NIFTY' }],
  ['get_option_chain', { symbol: 'NIFTY', expiry: 'garbage' }, { expectError: true }],
  ['calculate_greeks', { spot: -1, strike: 24000, expiry_days: 7, iv: 14, type: 'CE' }, { expectError: true }],
  ['iv_rank', { symbol: 'NIFTY', lookback_days: 60 }],
  ['iv_rank', { symbol: 'NOTASYMBOL' }, { expectError: true }],
  ['fii_dii_positioning', {}],
  ['futures_analysis', { symbol: 'NIFTY' }],
  ['futures_analysis', { symbol: 'TCS' }],
  ['futures_analysis', { symbol: 'NOTASYMBOL' }, { expectError: true }],
  ['analyze_position', { symbol: 'NIFTY', legs: [{ type: 'FUT', action: 'BUY', lots: 1, entry_price: 1 }] }, { dynamic: 'position' }],
  ['gex_levels', { symbol: 'NIFTY' }],
  ['gex_levels', { symbol: 'BANKNIFTY' }],
  ['gex_levels', { symbol: 'RELIANCE' }, { expectError: true }],
  ['gex_levels', { symbol: 'SENSEX' }, { expectError: true }],
  ['pin_risk', { symbol: 'NIFTY' }],
  ['analyze_broker_positions', { positions: 'tradingsymbol,quantity,average_price\nINFY25DEC1500CE,0,10' }, { expectError: true }],
];

const BAD_TEXT = /\bNaN\b|\bInfinity\b|\bundefined\b|\[object Object\]/;

const child = spawn(process.execPath, [BUNDLE], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
let stderr = '';
child.stderr.on('data', (d) => { stderr += d; });
const pending = new Map();
const stdoutJunk = [];
createInterface({ input: child.stdout }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { stdoutJunk.push(line); return; }
  if (msg.jsonrpc !== '2.0') { stdoutJunk.push(line); return; }
  const p = pending.get(msg.id);
  if (p) { pending.delete(msg.id); p(msg); }
});
let nextId = 1;
function rpc(method, params, timeout = TIMEOUT_MS) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return new Promise((resolve) => {
    const t = setTimeout(() => { pending.delete(id); resolve({ timeout: true }); }, timeout);
    pending.set(id, (m) => { clearTimeout(t); resolve(m); });
  });
}

const failures = [];
const textOf = (res) => (res.result?.content ?? []).map((c) => c.text ?? '').join('\n');

async function runCase(name, input, opts = {}) {
  const t0 = Date.now();
  const res = await rpc('tools/call', { name, arguments: input });
  const ms = Date.now() - t0;
  const label = `${name} ${JSON.stringify(input).slice(0, 90)}`;
  if (res.timeout) { failures.push(`${label}: TIMEOUT after ${ms} ms`); console.log(`✗ ${label} TIMEOUT`); return null; }
  const isErr = Boolean(res.error || res.result?.isError);
  const text = res.error ? res.error.message : textOf(res);
  let problem = null;
  if (opts.expectError && !isErr) problem = 'expected an error result, got success';
  if (!opts.expectError && isErr && !opts.mayFail && !(opts.allowError && opts.allowError.test(text))) problem = `error: ${text.slice(0, 200)}`;
  if (!isErr && BAD_TEXT.test(text)) problem = `bad token in output: ${text.match(BAD_TEXT)[0]} … ${text.slice(Math.max(0, text.search(BAD_TEXT) - 80), text.search(BAD_TEXT) + 40).replace(/\n/g, ' ')}`;
  if (!isErr && !text.trim()) problem = 'empty output';
  if (!isErr && opts.match && !opts.match.test(text)) problem = `output does not match ${opts.match}`;
  if (!isErr && opts.notMatch && opts.notMatch.test(text)) problem = `output matches ${opts.notMatch}`;
  if (problem) failures.push(`${label}: ${problem}`);
  console.log(`${problem ? '✗' : '✓'} ${String(ms).padStart(6)} ms  ${label}${problem ? '\n      ' + problem : ''}`);
  if (verbose) console.log(text.slice(0, 1500), '\n');
  return { isErr, text, res };
}

(async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } }, 15_000);
  if (!init.result) { console.error('initialize failed', init); process.exit(2); }
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await rpc('tools/list', {}, 15_000);
  const tools = list.result.tools.map((t) => t.name);
  console.log(`server ${init.result.serverInfo.name} ${init.result.serverInfo.version}: ${tools.length} tools`);
  if (!init.result.instructions) failures.push('initialize: no server instructions');
  for (const t of list.result.tools) {
    if (!t.title) failures.push(`${t.name}: no title in tools/list`);
    if (t.annotations?.readOnlyHint !== true) failures.push(`${t.name}: readOnlyHint not true in tools/list`);
  }
  const prompts = await rpc('prompts/list', {}, 15_000);
  for (const p of prompts.result?.prompts ?? []) {
    const args = Object.fromEntries((p.arguments ?? []).filter((a) => a.required).map((a) => [a.name, a.name === 'outlook' ? 'neutral' : 'NIFTY']));
    const got = await rpc('prompts/get', { name: p.name, arguments: args }, 15_000);
    if (!got.result?.messages?.length) failures.push(`prompt ${p.name}: ${JSON.stringify(got.error ?? got).slice(0, 150)}`);
  }
  if (!prompts.result?.prompts?.length) failures.push('prompts/list returned no prompts');
  const res = await rpc('resources/read', { uri: 'market://status' }, 15_000);
  const c = res.result?.contents?.[0];
  if (!c || c.mimeType !== 'application/json' || !JSON.parse(c.text).message) failures.push(`resources/read market://status: ${JSON.stringify(res).slice(0, 150)}`);
  console.log(`checked ${prompts.result?.prompts?.length ?? 0} prompts and 1 resource`);

  const covered = new Set(CASES.map((c) => c[0]));
  for (const t of tools) if (!covered.has(t)) failures.push(`${t}: no smoke case`);

  for (const [name, input, opts] of CASES) {
    if (only && !only.includes(name)) continue;
    if (opts?.dynamic === 'position') {
      // Build a real short straddle from the live chain's ATM strike.
      const chain = await rpc('tools/call', { name: 'get_spot_price', arguments: { symbol: 'NIFTY' } });
      const m = textOf(chain).replace(/,/g, '').match(/(\d{4,6}(?:\.\d+)?)/);
      const spot = m ? Number(m[1]) : 24000;
      const atm = Math.round(spot / 50) * 50;
      await runCase(name, { symbol: 'NIFTY', legs: [
        { type: 'CE', strike: atm, action: 'SELL', lots: 1, entry_price: 150 },
        { type: 'PE', strike: atm, action: 'SELL', lots: 1, entry_price: 140 },
      ] });
      await runCase(name, { symbol: 'NIFTY', legs: [{ type: 'CE', strike: atm + 7, action: 'BUY', lots: 1, entry_price: 10 }] }, { expectError: true });
      continue;
    }
    await runCase(name, input, opts ?? {});
  }

  // Every named strategy on NIFTY, and a few on the other indices.
  if (!only || only.includes('all_strategies')) {
    const names = [...textOf(await rpc('tools/call', { name: 'list_strategies', arguments: {} })).matchAll(/•\s+([a-z_]+)\s/g)].map((m) => m[1]);
    console.log(`\nall ${names.length} strategies on NIFTY:`);
    for (const n of names) {
      const r = await runCase('build_strategy', { symbol: 'NIFTY', strategy_name: n });
      if (r && !r.isErr) {
        const templ = r.text.match(/📖 Max Profit: (.*)\n📖 Max Loss: (.*)/);
        const shown = r.text.match(/Max Profit: (.*)\n.*Max Loss:\s+(.*)/);
        if (templ && shown) {
          const unlimitedShown = [/Unlimited/.test(shown[1]), /Unlimited/.test(shown[2])];
          const unlimitedTempl = [/Unlimited|large/i.test(templ[1]), /Unlimited/i.test(templ[2])];
          if (unlimitedShown[0] !== unlimitedTempl[0] || unlimitedShown[1] !== unlimitedTempl[1]) {
            console.log(`   ⚠ ${n}: shown "${shown[1]}" / "${shown[2]}" vs template "${templ[1]}" / "${templ[2]}"`);
          }
        }
      }
    }
    for (const sym of ['BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY']) {
      // Far OTM strikes on the thinner indices can go a whole session untraded; the tool then
      // refuses to price them, which is the intended answer.
      await runCase('build_strategy', { symbol: sym, strategy_name: 'iron_condor' }, { allowError: /no traded price/ });
    }
  }

  if (stdoutJunk.length) failures.push(`stdout carried ${stdoutJunk.length} non JSON-RPC line(s): ${stdoutJunk.slice(0, 3).join(' | ')}`);
  child.kill();
  console.log(`\n${failures.length ? '✗' : '✓'} ${failures.length} problem(s)`);
  for (const f of failures) console.log(' - ' + f);
  if (verbose) console.error('\n--- server stderr ---\n' + stderr.slice(-3000));
  process.exit(failures.length ? 1 : 0);
})();
