# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
## [1.2.0] - 2026-11-30

### Fixed
- **Live data unavailable (#2)** — NSE retired `/api/option-chain-indices` and `/api/option-chain-equities`. The provider now uses the current flow: `/api/option-chain-contract-info` for the expiry list, then `/api/option-chain-v3` for the chain. The legacy endpoint and the `liveEquity-derivatives` feed remain as fallbacks.
- **Wrong expiry dates (#2)** — expiry rules updated for the SEBI/NSE change effective 1 Sep 2025: NIFTY weekly and all NSE monthlies expire on **Tuesday** (monthly = last Tuesday); SENSEX weekly/monthly on Thursday. BANKNIFTY/FINNIFTY/MIDCPNIFTY are monthly only. Holidays move expiry to the previous trading day (24 Nov 2026 → Mon 23 Nov).
- **Holiday calendar** — two conflicting, partly guessed 2026 lists replaced by one verified list (`src/data/constants/nse-holidays.ts`). The old list closed the market on 30 Nov 2026 (a trading day) and missed 24 Nov 2026 (Guru Nanak Jayanti). Fixed national holidays apply to years not yet bundled.
- **Index lot sizes** — NIFTY 75→65 and FINNIFTY 40→60 (NSE revision effective from the Jan 2026 series). Affects margin, payoff and position-sizing tools.
- **Session warm-up** — cookies are now collected from the home page *and* the option-chain page with a pinned User-Agent, as Akamai expects.
- **Error messages** — failures list every attempt and say plainly when NSE is blocking the IP (cloud servers, VPNs), suggesting a residential network or the Zerodha provider.

### Changed
- `next_expiry` returns ISO date + weekday and explains when a weekly was requested for a monthly-only symbol.
- `get_expiry_dates` reads the live contract list directly (one request instead of a full chain).
- CI runs on Node 20, 22 and 24; release workflow skips npm publish when the version already exists and fails clearly when `NPM_TOKEN` is missing.

### Added
- Tests for the expiry calendar and for the NSE provider (mocked `fetch`): 32 tests total.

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
