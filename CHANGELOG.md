# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
