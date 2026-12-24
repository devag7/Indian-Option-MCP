# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.7.0] - 2026-12-25

### Added
- Trading costs in `calculate_payoff` and `custom_strategy`: P&L, max profit, max loss and breakevens are shown before and after STT, exchange transaction charges, the SEBI turnover fee, stamp duty, GST and an optional flat brokerage per order. Rates live in one dated table (`src/data/constants/trading-costs.ts`) with the official source of each; a rate that could not be confirmed is left out and the output says so. BSE transaction charges for SENSEX and BANKEX are not included yet.

### Security
- `hono` (pulled in by the MCP SDK) updated to 4.13.28 for GHSA-fchq-xxfc-3c5m.
- Test runner `vitest` updated from 3.2.7 to 4.1.12, clearing advisories in `@vitest/mocker` and `tinypool`. These are development-only packages and were never in the published package.

### Changed
- The MCP Registry workflow waits up to 10 minutes for npm to serve a new version, then retries the publish up to 3 times, so a release no longer fails on npm's publishing delay.

## [1.6.0] - 2026-12-23

### Added
- SENSEX and BANKEX option chains (end of day). Every chain tool (`get_option_chain`, `get_expiry_dates`, `get_spot_price`, `get_pcr`, `calculate_max_pain`, `highest_oi_strikes`, ...) now accepts them. Source is BSE's official F&O bhavcopy, because BSE's live API refuses scripted requests (403) and BSE has no free live option-chain feed; IV is solved from the closing prices like the NSE end-of-day fallback, and the output says it is end-of-day. BSE volume (units) is converted to contracts. Lot sizes are read per expiry, so SENSEX shows 20 now and 25 from the Jan 2027 series. `analyze_position` and `analyze_broker_positions` use the lot of each leg's own expiry. `gex_levels`, `pin_risk` and `analyze_broker_positions` still cover NSE only.

### Changed
- 2027 NSE trading holidays from NSE's F&O circular 179/2026 (22 Dec 2026): 10 weekday closures, from Republic Day on 26 Jan to Diwali Laxmi Pujan on 29 Oct (Muhurat trading only). Expiries that land on one move to the previous trading day, so the January monthly is Monday 25 Jan and the SENSEX weekly of 15 Apr is Tuesday 13 Apr. SENSEX and BANKEX use the same calendar; BSE's own 2027 notice was not out when this was written.

## [1.5.0] - 2026-12-15

### Added
- `analyze_broker_positions`: paste positions from the Zerodha Kite, Upstox, Dhan or Angel One MCP/API (JSON) or a CSV export and get live P&L, net Greeks and spot scenarios per underlying, using the same engine as `analyze_position`. Parses NSE monthly and weekly, Dhan dash-style, Upstox spaced and Angel One DD-MMM-YY trading symbols, lets a row's own expiry date decide the contract, and counts only net rows when a list also holds day rows; closed, equity and non-NSE rows are listed as skipped.
- `gex_levels` and `pin_risk` for NIFTY and BANKNIFTY: gamma exposure by strike, net GEX, gamma flip level, call and put walls, and where open interest clusters into expiry. Dealer positioning is assumed (dealers long calls, short puts), not observed.

## [1.4.1] - 2026-12-06

### Added
- `Dockerfile` that builds the server and runs it over stdio, so registries such as Glama can build, inspect and score it.

### Changed
- Rewrote every tool description to say what the tool returns, when to use it and which sibling tool to use instead, and what data it reads (live chain, end-of-day archives or pure calculation). Every parameter, including option-leg fields, now has a description. Corrected two claims: `get_option_chain` does not return bid/ask, and `suggest_strategy` does not take capital.
- npm `author` now names Dev Agarwalla with a link to me.devshipit.com.

## [1.4.0] - 2026-12-03

### Changed
- **Option-chain IV is now solved against the options-implied forward** (put-call parity over the strikes nearest the money) instead of spot. NSE's own IVs, measured against spot, put the call about 3 points above the put at the same strike on NIFTY weeklies; now they agree within a few tenths. `get_option_chain` shows the forward. Weekly expiries have no future of the same date, so this is the level the options imply, not a futures quote; for monthly expiries it was within 0.05% of the futures price (NIFTY, MIDCPNIFTY, RELIANCE, 3 Dec 2026).
- Zerodha (Kite) chains get IVs for the first time (Kite does not send them). Not yet tested with a live Kite Connect key.
- `analyze_position` values legs at the options-implied level, so the 0% scenario matches the market mark, and marks futures legs from it.

## [1.3.2] - 2026-12-03

### Added
- `RISK_FREE_RATE` environment variable (percent) sets the default rate for Black-Scholes, implied volatility, probability of profit and position analysis. Default stays 7%; `0` matches brokers that quote IV without an interest rate.
- `pnpm run kite-check` tests the Zerodha Kite data source live with your own keys.
- A clear "not investment advice" and data-source disclaimer at the top of the README.

### Changed
- Upgraded to zod 4 (clears the zod 3 security advisory).

## [1.3.1] - 2026-12-03

Full audit: every tool was called end to end through the built bundle (`pnpm run smoke`), plus an independent code review and a comparison with the official MCP reference servers.

### Fixed
- **Payoff max profit/loss:** capped spreads (e.g. bull call spread) were reported as "Unlimited" profit with reward/risk "Infinity", and naked short calls showed a finite max loss. Extremes are now taken from the strikes, spot 0 and the net call position beyond the last strike.
- **Lot sizes:** the bundled table was out of date for 109 of 195 symbols and missed 85 F&O stocks. `build_strategy`, `custom_strategy`, `calculate_max_pain`, `estimate_margin` and `market_overview` now use the lot from the latest NSE F&O bhavcopy, and the fallback table is regenerated by `scripts/update-lot-sizes.mjs`.
- **`probability_of_profit`:** the normal CDF used for it was wrong (N(1) gave 0.87 instead of 0.84) and the drift term had the wrong sign; it now uses N(−d2).
- **`position_sizing`:** the per-lot loss was multiplied by the lot size again, so it usually recommended 0 lots.
- **Expiry handling:** a past or unlisted expiry silently returned another expiry's chain (or an empty one); it is now an error. Lower-case `29-dec-2026` works. `build_strategy`, `calculate_max_pain`, `get_pcr` and `expected_move` used the nearest expiry instead of the one requested.
- **`expected_move`:** one missing IV halved the ATM IV, the confidence label only knew 1/1.645/1.96 sigma, and expiry day gave a zero range.
- **Days to expiry** were one day short on servers outside IST.
- **End-of-day fallback** defaulted to the contract that expired that day; futures analysis likewise.
- **IV solver** rejected valid deep in-the-money European puts (undiscounted intrinsic floor).
- **NSE archive throttling** was cached as "no file": a throttled day could leave permanent holes in IV history or pin an old bhavcopy for the whole session. Blocked downloads are now retried on the next call.
- **`unusual_activity`** sorted the text lines alphabetically instead of by volume/OI ratio.
- **`custom_strategy` / `build_strategy`** priced strikes with no traded price at ₹0; stocks assumed a 50-point strike gap; calendar spreads were two identical legs that always cancelled. Calendar spreads now buy the next expiry and are valued with Black-Scholes at the near expiry.
- `highest_oi_strikes` ignored `top_n` above 5; 3-leg margin estimates treated any 3 legs as a butterfly; the PCR thresholds in the text did not match the ones used.
- Unknown symbols failed after ~22 s of retries; they now fail at once.
- `build_strategy` covered call, collar and protective put now include the held lot of the underlying in their payoff (a covered call showed unlimited loss).

### Changed
- Every tool has a title and MCP annotations (`readOnlyHint`, `openWorldHint`, …); the server sends `instructions` (data source, units, not investment advice).
- Invalid input (negative prices, zero IV, empty legs, unknown strategy, IV that cannot be solved, …) returns an MCP error result (`isError`) instead of a normal answer.
- `@modelcontextprotocol/sdk` 1.29 → 1.32.2, which clears the 58 production audit advisories that came through it.
- `server.json` declares the environment variables; `glama.json` lists all 33 tools.
- README: removed four environment variables that were documented but never read (`CACHE_TTL_SECONDS`, `INSTRUMENT_CACHE_TTL_HOURS`, `RISK_FREE_RATE`, `LOG_LEVEL`); updated the source tree.
- Removed unused modules (`config.ts`, `utils/logger.ts`, `data/cache/instrument-cache.ts`, `data/models/`).

## [1.3.0] - 2026-12-02

### Added
- **`iv_rank`** - IV rank and IV percentile of today's ATM IV against its own history (default 252 sessions). History is built from NSE F&O bhavcopies with one fixed method (nearest expiry at least 7 days out, ATM call/put average at the put-call-parity level); each session is reduced to a small JSON file of ATM IVs for every underlying and cached, so the ~1.2 MB bhavcopies are not kept. A cold year is filled over a few calls within a 30 s budget each, and the output states coverage. NIFTY also gets India VIX rank and percentile.
- **`fii_dii_positioning`** - FII, DII, Pro and Client positioning from NSE's participant-wise open interest file: index futures long/short/net and long share, index call and put net, stock futures net, each with the change since the previous file.
- **`futures_analysis`** - per expiry: futures close and change, basis to spot, annualised cost of carry, OI and change in contracts, OI build-up label, and rollover (share of OI beyond the near month). End of day, from the F&O bhavcopy.
- **`analyze_position`** - analyse an open position (options and futures, mixed expiries): live mark-to-market per leg, net delta/gamma/theta (₹/day)/vega (₹ per IV point), spot scenarios now and at the nearest expiry, breakevens and max profit/loss. Legs whose IV cannot be solved are flagged instead of showing zero Greeks.

### Changed
- New tools live in `src/tools/analytics-tools.ts` with their maths in `src/engine/` (`atm-iv`, `futures`, `participants`, `position`), keeping `server.ts` from growing further.
- The F&O bhavcopy parser now reads each contract's previous close.

## [1.2.1] - 2026-12-02

### Fixed
- **OI units** - open interest and change in OI are now in contracts from every source, like NSE's own option chain. The end-of-day fallback showed them in shares (the bhavcopy's unit) and the Zerodha provider showed OI and volume in shares, so the same strike read 5.0 K live and 25.32 L after hours. The chain header now states the unit.
- **ATM marker** - `get_option_chain` marks only the strike nearest to spot. Stocks with 10-point strikes (RELIANCE) had five strikes marked.
- **Negative change in OI** - printed in full (`-5997160`); it is now abbreviated like positive values (`-59.97 L`), with the sign next to the number.

### Changed
- **Release workflow** - npm publishing uses trusted publishing (GitHub OIDC) instead of the `NPM_TOKEN` secret.
- **README image** - rebuilt from a live NSE run (2 Dec 2026), with its HTML source in `docs/social/`.
## [1.2.0] - 2026-11-30

### Fixed
- **Live data unavailable (#2)** — NSE retired `/api/option-chain-indices` and `/api/option-chain-equities`. The provider now uses the current flow: `/api/option-chain-contract-info` for the expiry list, then `/api/option-chain-v3` for the chain. The legacy endpoint and the `liveEquity-derivatives` feed remain as fallbacks.
- **Wrong expiry dates (#2)** — expiry rules updated for the SEBI/NSE change effective 1 Sep 2025: NIFTY weekly and all NSE monthlies expire on **Tuesday** (monthly = last Tuesday); SENSEX weekly/monthly on Thursday. BANKNIFTY/FINNIFTY/MIDCPNIFTY are monthly only. Holidays move expiry to the previous trading day (24 Nov 2026 → Mon 23 Nov).
- **Holiday calendar** — two conflicting, partly guessed 2026 lists replaced by one verified list (`src/data/constants/nse-holidays.ts`). The old list closed the market on 30 Nov 2026 (a trading day) and missed 24 Nov 2026 (Guru Nanak Jayanti). Fixed national holidays apply to years not yet bundled.
- **Index lot sizes** — NIFTY 75→65 and FINNIFTY 40→60 (NSE revision effective from the Jan 2026 series). Affects margin, payoff and position-sizing tools.
- **Session warm-up** — cookies are now collected from the home page *and* the option-chain page with a pinned User-Agent, as Akamai expects.
- **Error messages** — failures list every attempt and say plainly when NSE is blocking the IP (cloud servers, VPNs), suggesting a residential network or the Zerodha provider.

- **End-of-day IV on trending days** — NSE's option closing prices are 30-minute averages, so on a day that rallies or sells off into the close they disagree with the index close (30 Nov 2026: call IV ≈ 0–13 % vs put IV ≈ 29–37 % at the same strikes). IV is now solved against the put-call-parity level implied by the options themselves, giving consistent call and put IVs.
- **15 Jan 2026 holiday** — added the ad-hoc closure for the Maharashtra municipal elections (NSE circular CD72233).
- **`market_overview` ATM IV** was shown 100× too high (NSE already reports IV in percent).
- **Startup no longer fails when NSE blocks the network** — initialisation errors are logged and the archive fallback takes over.

### Added — NSE archives integration
- **Official NSE end-of-day archives** (`nsearchives.nseindia.com`) as a built-in data source. Unlike the live API they are not IP-blocked, so the server now answers from cloud servers, VPNs and after hours.
- **EOD option-chain fallback** (tier 4) built from the F&O bhavcopy, with IV solved from closing prices; responses are labelled as end-of-day.
- **`get_price_history`** — daily OHLCV for NSE indices (incl. India VIX) and stocks.
- **`historical_volatility`** — HV 10/20/60, Parkinson HV, HV percentile, India VIX, ATM IV and an IV/HV verdict.
- **Live lot sizes** — `lot_size` reads the current lot from the latest F&O bhavcopy, falling back to the bundled table.
- **Index/equity quote fallback** — quotes fall back to the last archive close when the live API is unavailable.
- **Circuit breaker** — after NSE refuses the IP, the live API is skipped for 10 minutes, so fallbacks answer in milliseconds instead of ~45 s of retries.
- **Disk cache** for archive files (`INDIAN_OPTION_MCP_CACHE_DIR`), with retries for the CDN's 403 throttling and explicit reporting of any sessions that could not be downloaded (volatility skips returns across such gaps).

### Added — discoverability
- **MCP Registry metadata** — `server.json` and `mcpName` for the official MCP Registry (a test keeps them in sync with `package.json`).
- **README** — 30-second install for Claude Code, Cursor (one-click), VS Code and Claude Desktop; real demo; "what you can ask" table; star history.
- **Issue templates and SECURITY.md.**

### Changed
- `next_expiry` returns ISO date + weekday and explains when a weekly was requested for a monthly-only symbol.
- `get_expiry_dates` reads the live contract list directly (one request instead of a full chain).
- CI runs on Node 20, 22 and 24; release workflow skips npm publish when the version already exists and fails clearly when `NPM_TOKEN` is missing.

### Added
- Tests for the expiry calendar, NSE provider, archives, EOD chain and volatility engine (mocked `fetch`): 43 tests total.

## [1.1.0] - 2026-06-05

### Added
- **24/7 Option Chain Access** — Automatic fallback to `/api/liveEquity-derivatives` when NSE takes down the primary option chain API after market hours. Data now available anytime.
- **GitHub Actions CI/CD** — Full pipeline for lint, test, build, smoke test on every push/PR
- **Automated Release Pipeline** — Push a `v*` tag → CI validates → npm publishes → GitHub Release created
- **CHANGELOG.md** — Professional changelog following Keep a Changelog format
- **CONTRIBUTING.md** — Complete contributor guide with areas for contribution
- **Release scripts** — `npm run release:patch|minor|major` for one-command releases

### Fixed
- **Claude Desktop timeout** — esbuild single-file bundle (857KB) eliminates ESM module resolution hang in Electron
- **After-hours 404** — NSE returns 404 for option chain API after 3:30 PM IST; fallback endpoint now serves closing data automatically
- **getExpiryDates** — Now uses fallback-aware path, works after market hours

### Changed
- Build pipeline: `npm run build` now runs `tsc + esbuild bundle`
- `bin`, `main`, `start` all point to `dist/bundle.mjs`
- README updated with 24/7 badge and availability section

## [1.0.0] - 2026-06-05

### 🎉 Initial Release

The first public release of Indian Option MCP Server — a free, open-source MCP server for Indian options market analysis.

### Added

#### Core Tools (27 total)
- **Option Chain** — Full chain with strikes, LTP, OI, IV, volume, bid/ask
- **Greeks Calculator** — Delta, Gamma, Theta, Vega, Rho via Black-Scholes
- **IV Solver** — Implied Volatility from market price (Newton-Raphson)
- **Option Pricer** — Theoretical price using Black-Scholes model
- **What-If Analysis** — Scenario analysis for Greeks under hypothetical conditions

#### Strategy Builder (34 strategies)
- Bullish: Bull Call Spread, Bull Put Spread, Call Backspread, Synthetic Long, etc.
- Bearish: Bear Call Spread, Bear Put Spread, Put Backspread, Synthetic Short, etc.
- Neutral: Iron Condor, Iron Butterfly, Short Straddle, Short Strangle, etc.
- Volatility: Long Straddle, Long Strangle, Long Call Butterfly, Calendar Spread, etc.

#### Open Interest Analysis
- Max Pain calculator
- Put-Call Ratio (PCR) with interpretation
- OI-based support & resistance levels
- Change-in-OI pattern analysis

#### IV Analytics
- IV Smile curve across strikes
- Expected Move calculator

#### Risk Management
- Probability of Profit (log-normal distribution)
- Position sizing calculator
- Margin estimation (SPAN + Exposure)

#### Market Tools
- Market status (open/closed/pre-open)
- Market overview (NIFTY, BANKNIFTY)
- Lot size lookup
- Next expiry date finder

#### Scanners
- High OI buildup detection
- Unusual activity scanner (volume/OI ratio)

### Architecture
- **24/7 Availability** — Dual-endpoint fallback: primary NSE API during market hours, fallback to `/api/liveEquity-derivatives` after hours
- **esbuild Bundle** — Single 857KB file eliminates ESM module resolution issues in Claude Desktop
- **Rate Limiting** — 3-second minimum gap between NSE requests
- **Session Management** — Auto-refreshing cookies every 5 minutes
- **Retry Logic** — Exponential backoff with up to 3 retries

### Supported Platforms
- Claude Desktop (macOS, Windows, Linux)
- Any MCP-compatible client

[1.1.0]: https://github.com/devag7/Indian-Option-MCP/releases/tag/v1.1.0
[1.0.0]: https://github.com/devag7/Indian-Option-MCP/releases/tag/v1.0.0
