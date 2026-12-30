<h1 align="center">🇮🇳 Indian Option MCP</h1>

<p align="center">
  <strong>NSE's own MCP has no option chain. This one does.</strong><br/>
  Live option chains, Greeks, 34 strategies, OI &amp; max pain, IV vs realised volatility, all in plain English.<br/>
  Free, open source, no API key, and it keeps working when NSE blocks your network.<br/>
  <sub>Built and maintained by <a href="https://me.devshipit.com">Dev Agarwalla</a>, a software engineer in Bangalore.</sub>
</p>

<!-- The 15 second clip goes here, straight under the line above. Record it during market hours with
     scripts/record-demo.tape (steps are in that file), then uncomment and put the recording date and time in the alt text:
<p align="center"><img src="docs/demo.gif" alt="Claude answering a NIFTY max pain question from the live option chain, recorded DATE TIME IST" width="900" /></p>
-->

<p align="center">
  <a href="https://www.npmjs.com/package/indian-option-mcp"><img src="https://img.shields.io/npm/v/indian-option-mcp?style=flat-square&color=CB3837" alt="npm" /></a>
  <a href="https://www.npmjs.com/package/indian-option-mcp"><img src="https://img.shields.io/npm/dm/indian-option-mcp?style=flat-square&color=blue" alt="Downloads" /></a>
  <a href="https://github.com/devag7/Indian-Option-MCP/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/devag7/Indian-Option-MCP/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/devag7/Indian-Option-MCP/stargazers"><img src="https://img.shields.io/github/stars/devag7/Indian-Option-MCP?style=flat-square&color=FFD700" alt="Stars" /></a>
  <img src="https://img.shields.io/badge/tools-36-ffd93d?style=flat-square" alt="36 tools" />
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="MIT" />
  <a href="https://glama.ai/mcp/servers/devag7/Indian-Option-MCP"><img src="https://glama.ai/mcp/servers/devag7/Indian-Option-MCP/badge" alt="Glama MCP" height="20" /></a>
</p>

<p align="center">
  ⭐ If this helps your trading research, <a href="https://github.com/devag7/Indian-Option-MCP">star the repo</a> so other traders can find it, <a href="https://github.com/devag7">follow @devag7</a> for new tools, and <a href="https://github.com/sponsors/devag7">sponsor its upkeep</a> if you rely on it.
</p>

<p align="center">
  <img src="docs/demo.png" alt="Indian Option MCP: live NIFTY option chain excerpt (spot 25,606.95, 8 Dec expiry, 2 Dec 2026 10:29 IST) with ATM IV 16.1%, HV20 18.6%, IV/HV20 0.87 and India VIX 15.77, from the get_option_chain and historical_volatility tools" width="900" />
</p>

> [!IMPORTANT]
> **Not investment advice.** This server gives analytics and calculators only. It does not place orders and is not a SEBI-registered adviser. Market data comes from NSE's public website and end-of-day archives (or your own Zerodha Kite account): it can be delayed, incomplete or unavailable, and NSE can change or block these endpoints at any time. Check prices and numbers with your broker before you trade. Options trading carries a high risk of loss.

---

## ⚡ Install in 30 seconds

Needs Node.js 20+. Nothing else: no API key, no account.

**Claude Code**
```bash
claude mcp add indian-options -- npx -y indian-option-mcp
```

**Cursor**: <a href="https://cursor.com/en/install-mcp?name=indian-options&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImluZGlhbi1vcHRpb24tbWNwIl19"><img src="https://cursor.com/deeplink/mcp-install-dark.svg" alt="Add to Cursor" height="28" align="center" /></a>

**VS Code**
```bash
code --add-mcp '{"name":"indian-options","command":"npx","args":["-y","indian-option-mcp"]}'
```

**Claude Desktop** and any other MCP client: add this to the client's MCP config (for Claude Desktop, *Settings → Developer → Edit Config*) and restart it.
```json
{
  "mcpServers": {
    "indian-options": { "command": "npx", "args": ["-y", "indian-option-mcp"] }
  }
}
```

Then just ask: *"Show me the NIFTY option chain"*.

---

## 💡 What you can ask

| You ask | What happens |
|:---|:---|
| *"Are NIFTY options cheap or expensive right now?"* | Compares ATM IV with 10/20/60-day realised volatility, its 1-year percentile and India VIX |
| *"Build an iron condor on BANKNIFTY, 3 strikes out"* | Picks strikes from the live chain, prices every leg, returns max profit/loss, breakevens and payoff |
| *"Where is OI support and resistance for NIFTY?"* | Highest call/put OI strikes, change in OI, PCR and max pain |
| *"Greeks for NIFTY 26000 CE, 5 days to expiry"* | Delta, gamma, theta, vega, rho via Black-Scholes, with IV solved from the market price |
| *"I'm mildly bullish on RELIANCE, low risk"* | Suggests fitting strategies from the 34 built in and sizes one to your capital |
| *"Size a short straddle for ₹10L at 2% risk"* | Position size, margin estimate and probability of profit |
| *"What's NIFTY's IV rank?"* | ATM IV against its own 1-year range (rank and percentile), plus India VIX rank |
| *"How are FIIs positioned in index futures?"* | FII, DII, Pro and Client long/short/net in index futures and options, with the day's change |
| *"I'm short NIFTY 26000 CE and 25500 PE, how am I doing?"* | Live P&L per leg, net Greeks, P&L if NIFTY moves ±1–5%, breakevens |
| *"NIFTY futures basis and rollover?"* | Premium to spot, annualised carry, OI build-up and rollover by expiry |
| *"SENSEX option chain, PCR and max pain?"* | Works for SENSEX and BANKEX from BSE's official end-of-day file (no free live BSE feed exists), IV solved from closing prices |
| *"When is the next expiry?"* | Holiday-adjusted NSE/BSE expiry (NIFTY Tuesday, SENSEX Thursday) |

Built for traders who'd otherwise juggle an options platform, a spreadsheet and a Black-Scholes calculator. It complements broker tools such as Sensibull or Opstra rather than replacing your broker.

---

## 🕐 24/7 Availability — Works Even After Market Hours

Most NSE scrapers break after market hours, after NSE API changes, or on networks NSE blocks (cloud servers, many VPNs). This server falls through four sources automatically:

| # | Source | When it is used | What you get |
|:-:|:---|:---|:---|
| 1 | NSE `option-chain-v3` (+ `contract-info`) | Normal case | Live chain with IV, change-in-OI, bid/ask |
| 2 | Legacy NSE option-chain API | If v3 fails | Same fields (kept for resilience) |
| 3 | NSE live derivatives feed | If both fail | Snapshot with OI, LTP, volume |
| 4 | **Official NSE F&O bhavcopy** (`nsearchives`) | NSE live API unreachable | Previous session's full chain: closing prices, OI, change in OI, volume, **IV solved from closing prices** |

> **No configuration needed.** Tier 4 works from any network, so the server always answers; the response says clearly when it is end-of-day data. If NSE blocks your IP, the server stops retrying the live API for 10 minutes so answers stay fast.

---

## 🚀 Features

### 📊 Option Chain Tools
| Tool | Description |
|:-----|:------------|
| `get_option_chain` | Full option chain with strikes, LTP, OI, IV, volume, bid/ask for calls & puts |
| `get_expiry_dates` | All available expiry dates for any F&O symbol |
| `get_spot_price` | Current spot/underlying price of any stock or index |

### 🔢 Greeks & Pricing
| Tool | Description |
|:-----|:------------|
| `calculate_greeks` | All Greeks — Delta, Gamma, Theta, Vega, Rho — via Black-Scholes |
| `calculate_iv` | Implied Volatility from market price (Newton-Raphson method) |
| `calculate_option_price` | Theoretical option price using Black-Scholes model |
| `what_if_greeks` | Scenario analysis — how Greeks change under hypothetical conditions |

### 🏗️ Strategy Builder — *34 Pre-Built Strategies*
| Tool | Description |
|:-----|:------------|
| `build_strategy` | Build any of 34 strategies with real market prices, payoff & breakevens |
| `custom_strategy` | Build custom multi-leg strategies with specific strikes |
| `suggest_strategy` | Get strategy suggestions based on outlook & risk preference |
| `list_strategies` | Browse all available strategies by category |
| `calculate_payoff` | Payoff/P&L table at expiry across price scenarios, before and after trading costs (STT, exchange charges, SEBI fee, stamp duty, GST, optional brokerage) |

### 📈 Open Interest Analysis
| Tool | Description |
|:-----|:------------|
| `calculate_max_pain` | Max Pain strike — where option buyers lose the most |
| `get_pcr` | Put-Call Ratio (OI, Volume, and Change based) with interpretation |
| `highest_oi_strikes` | OI-based support & resistance levels |
| `oi_change_analysis` | Change in OI patterns — emerging support/resistance |
| `gex_levels` | **Gamma exposure (GEX)** by strike for NIFTY and BANKNIFTY: net GEX, **gamma flip level**, call wall and put wall |
| `pin_risk` | **Expiry pin picture**: time left, max pain, where OI clusters within ±2% of spot, plus the gamma flip and walls |

> **GEX assumption.** Open interest does not show who holds which side. `gex_levels` and `pin_risk` assume dealers are long the calls and short the puts (call gamma counts positive, put gamma negative). Dealer positioning is **assumed, not observed**: the levels are model output from Black-Scholes gamma at the chain's own IVs, not a fact about the market, and not a trade signal. NIFTY and BANKNIFTY only (SENSEX needs a BSE chain provider).

### 📉 IV Analytics
| Tool | Description |
|:-----|:------------|
| `iv_smile` | IV Smile curve + IV Skew across strikes |
| `expected_move` | Expected price range by expiry (1σ, 1.645σ, 1.96σ) |
| `iv_rank` | **IV rank and IV percentile**: today's ATM IV against its own history (default 1 year) from NSE bhavcopies; India VIX rank for NIFTY |

### 🌍 Market Data
| Tool | Description |
|:-----|:------------|
| `market_overview` | NIFTY & BANKNIFTY snapshot — spot, ATM IV, PCR, lot size |
| `market_status` | Is the NSE market currently open or closed? |
| `lot_size` | Lot size for any F&O instrument |
| `next_expiry` | Next weekly (NIFTY Tue / SENSEX Thu) or monthly expiry, holiday-adjusted |

### 📜 Historical Data & Volatility — *official NSE archives*
| Tool | Description |
|:-----|:------------|
| `get_price_history` | Daily OHLCV for any NSE index (NIFTY, BANKNIFTY, INDIAVIX …) or NSE stock, up to 250 sessions |
| `historical_volatility` | HV 10/20/60-day, Parkinson HV, HV percentile, India VIX and **IV vs HV verdict** (are options cheap or expensive?) |
| `futures_analysis` | Futures by expiry: basis to spot, annualised carry, OI and change in contracts, **OI build-up** (long/short build-up, short covering, long unwinding) and **rollover %** |
| `fii_dii_positioning` | **FII / DII / Pro / Client positioning** in F&O from NSE's participant-wise OI: index futures long/short/net, index call and put net, stock futures, with the day's change |

`lot_size` also reads the current lot from the latest NSE F&O contract file, so it stays correct after NSE revisions.

### 🛡️ Risk Management
| Tool | Description |
|:-----|:------------|
| `analyze_position` | Your open position (options and futures, any expiries): live P&L per leg, net delta/gamma/theta/vega in ₹, P&L if spot moves ±1–5% now and at expiry, breakevens, max profit/loss. Read-only |
| `analyze_broker_positions` | **Broker bridge**: paste positions JSON from the Kite, Upstox, Dhan or Angel One MCP/API (or a CSV export) and get the same P&L, Greeks and spot scenarios for every underlying. Reads symbols like `NIFTY25DEC24600CE`, weekly `NIFTY25D1624600CE`, Dhan `NIFTY-Dec2026-24600-CE`, Upstox `NIFTY 24600 CE 29 DEC 26` and Angel One `NIFTY29DEC2624600CE`; day rows are ignored when net rows are present. Read-only |
| `estimate_margin` | SPAN + Exposure margin estimate for option strategies |
| `probability_of_profit` | POP calculation using log-normal distribution |
| `position_sizing` | Optimal lot count based on capital & risk tolerance |

### 🔍 Scanners
| Tool | Description |
|:-----|:------------|
| `scan_high_oi` | Find strikes with highest institutional OI buildup |
| `unusual_activity` | Detect abnormally high volume/OI ratio |

### 💬 MCP Prompts
| Prompt | Description |
|:-------|:------------|
| `strategy_advisor` | Full strategy recommendation workflow — chains, PCR, max pain, expected move, build & size |
| `market_analysis` | Comprehensive analysis — OI, PCR, IV smile, max pain, expected move synthesized |

---

## 🛠️ Run from source

```bash
git clone https://github.com/devag7/Indian-Option-MCP.git
cd Indian-Option-MCP
pnpm install && pnpm build
```

Point your MCP client at the build instead of `npx`:

```json
{
  "mcpServers": {
    "indian-options": { "command": "node", "args": ["/absolute/path/to/Indian-Option-MCP/dist/bundle.mjs"] }
  }
}
```

<details>
<summary>Claude Desktop config file locations</summary>

| OS | Path |
|:---|:-----|
| macOS | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Windows | `%APPDATA%\Claude\claude_desktop_config.json` |
| Linux | `~/.config/Claude/claude_desktop_config.json` |

</details>

---


## 💬 Example Conversations

Once configured, just talk naturally to Claude:

```
You: Show me the NIFTY option chain for the nearest expiry

You: Build an iron condor on BANKNIFTY with 3 strikes OTM

You: What's the max pain for NIFTY? Where is OI-based support?

You: I'm bullish on RELIANCE. Suggest a strategy with low risk.

You: Calculate Greeks for NIFTY 26000 CE, 10 days to expiry, 14% IV

You: Show the expected move for NIFTY at 95% confidence

You: Size a short straddle on BANKNIFTY for ₹10L capital, max 2% risk
```

---

## 🏗️ Strategy Library

All **34** pre-built strategies, ready to deploy with live market prices:

<table>
<tr>
<td>

#### 📈 Bullish
| Strategy | Legs |
|:---------|:----:|
| `long_call` | 1 |
| `bull_call_spread` | 2 |
| `bull_put_spread` | 2 |
| `put_credit_spread` | 2 |
| `synthetic_long` | 2 |
| `covered_call` | 2 |
| `collar` | 3 |
| `strap` | 2 |
| `jade_lizard` | 3 |

</td>
<td>

#### 📉 Bearish
| Strategy | Legs |
|:---------|:----:|
| `long_put` | 1 |
| `bear_put_spread` | 2 |
| `bear_call_spread` | 2 |
| `put_debit_spread` | 2 |
| `call_credit_spread` | 2 |
| `synthetic_short` | 2 |
| `protective_put` | 2 |
| `strip` | 2 |

</td>
</tr>
<tr>
<td>

#### ⚖️ Neutral
| Strategy | Legs |
|:---------|:----:|
| `short_straddle` | 2 |
| `short_strangle` | 2 |
| `iron_condor` | 4 |
| `iron_butterfly` | 4 |
| `butterfly` | 3 |
| `calendar_spread` | 2 |
| `double_diagonal` | 4 |

</td>
<td>

#### 🌊 Volatility
| Strategy | Legs |
|:---------|:----:|
| `long_straddle` | 2 |
| `long_strangle` | 2 |
| `back_spread_call` | 2 |
| `back_spread_put` | 2 |
| `ratio_call_spread` | 2 |
| `ratio_put_spread` | 2 |
| `short_call` | 1 |
| `short_put` | 1 |
| `broken_wing_butterfly` | 3 |
| `christmas_tree` | 3 |

</td>
</tr>
</table>

> 💡 **Tip:** Use `list_strategies` to browse by category, or `suggest_strategy` to get recommendations based on your market view.

---

## 🧩 Using Alongside Other MCP Servers

NSE runs two MCP servers of its own, Bhavcopy and CM Market Live, with 43 tools between them for cash-market prices, indices, bonds and corporate actions. When I went through them on 30 December 2026, none gave an option chain, open interest, strikes, expiries or Greeks, so the two sit well together: NSE's for stocks and indices, this one for options.

Every tool here is self-contained: NSE live data, NSE archives, analytics and strategy maths need no other server. It also runs alongside other market-data MCP servers in Claude Desktop (tool names don't collide), for example a cash-market NSE server for live gainers/losers and market breadth, or a broker server for your positions. Add each as its own entry under `mcpServers`:

```json
{
  "mcpServers": {
    "indian-options": { "command": "npx", "args": ["-y", "indian-option-mcp"] },
    "another-market-server": { "command": "…", "args": ["…"] }
  }
}
```

---

## 🔌 Data Providers

| Provider | API Key | Features | Speed |
|:---------|:-------:|:---------|:-----:|
| **NSE India** (default) | ❌ Not needed | Full option chains, OI, IV, volume, spot prices | ⚡ Fast |
| **NSE Archives** (always on) | ❌ Not needed | End-of-day option chains, price history, lot sizes — works on every network | 💾 Cached on disk |
| **Zerodha Kite** (optional) | ✅ Required | Full option chains, tick-level data, order book depth | ⚡⚡ Faster |

### NSE (Default — Zero Config)

Works out of the box. The server fetches data directly from NSE India's public endpoints.

```bash
# No configuration needed — just build and run
DATA_PROVIDER=nse  # this is the default
```

### Zerodha Kite (Optional)

For traders with a Zerodha account who want faster data and deeper order book:

```bash
DATA_PROVIDER=zerodha
KITE_API_KEY=your_api_key
KITE_API_SECRET=your_api_secret
KITE_ACCESS_TOKEN=your_access_token  # refreshed daily
```

> Get credentials from [developers.kite.trade](https://developers.kite.trade/)

Check that Kite works with your keys (they are read from the environment, never printed):

```bash
export KITE_API_KEY=... KITE_ACCESS_TOKEN=...
pnpm run build && pnpm run kite-check NIFTY
```

---

## ⚙️ Environment Variables

Copy `.env.example` to `.env` and configure as needed:

```bash
cp .env.example .env
```

| Variable | Default | Description |
|:---------|:--------|:------------|
| `DATA_PROVIDER` | `nse` | Data source — `nse` (free) or `zerodha` (needs API key) |
| `KITE_API_KEY` | — | Zerodha Kite API key (only if `zerodha`) |
| `KITE_API_SECRET` | — | Zerodha Kite API secret (only if `zerodha`) |
| `KITE_ACCESS_TOKEN` | — | Zerodha session token, refreshed daily (only if `zerodha`) |
| `RISK_FREE_RATE` | `7` | Annual risk-free rate in percent for Black-Scholes, IV and probability of profit. Option-chain IVs barely depend on it (they are solved against the options-implied forward); `calculate_iv` and the other calculators use it directly, and some brokers quote those with `0` |
| `INDIAN_OPTION_MCP_CACHE_DIR` | `~/.cache/indian-option-mcp` | Where downloaded NSE archive files are kept (past files never change). `off` disables the disk cache |

---

## 🏛️ Architecture

```
indian-option-mcp/
├── src/
│   ├── index.ts                    # Entry point — stdio transport
│   ├── server.ts                   # MCP server — core tools, resource and prompts
│   ├── tools/
│   │   ├── analytics-tools.ts      # iv_rank, fii_dii_positioning, futures_analysis, analyze_position, analyze_broker_positions
│   │   ├── gex-tools.ts            # gex_levels, pin_risk
│   │   └── tool-metadata.ts        # Titles and read-only annotations for every tool
│   │
│   ├── data/
│   │   ├── providers/
│   │   │   ├── base.provider.ts    # Data provider interface
│   │   │   ├── nse.provider.ts     # Live NSE API (default)
│   │   │   ├── nse-archives.ts     # Official NSE end-of-day archives (bhavcopies, participant OI)
│   │   │   ├── eod-option-chain.ts # Option chain rebuilt from the F&O bhavcopy
│   │   │   └── zerodha.provider.ts # Kite Connect API client
│   │   ├── provider-factory.ts     # Picks the provider from DATA_PROVIDER
│   │   ├── iv-history.ts           # Daily ATM IV history (for iv_rank), cached on disk
│   │   ├── cache/
│   │   │   └── memory-cache.ts     # TTL-based in-memory cache
│   │   └── constants/
│   │       ├── lot-sizes.ts        # Fallback F&O lot sizes (live values come from NSE)
│   │       ├── expiry-calendar.ts  # Expiry rules and NSE holidays
│   │       └── indices.ts          # Index metadata & strike intervals
│   │
│   ├── engine/
│   │   ├── black-scholes.ts        # Option pricing & Greeks (Δ, Γ, Θ, ν, ρ)
│   │   ├── implied-volatility.ts   # IV solver (Newton-Raphson + bisection)
│   │   ├── iv-surface.ts           # IV smile, skew, rank, percentile
│   │   ├── historical-volatility.ts# Close-to-close and Parkinson HV
│   │   ├── atm-iv.ts               # ATM IV from closing prices
│   │   ├── strategy-builder.ts     # 34 strategy templates + builder
│   │   ├── payoff.ts               # Payoff/P&L at expiry engine
│   │   ├── position.ts             # Open-position P&L, Greeks and scenarios
│   │   ├── futures.ts              # Basis, carry, rollover, OI build-up
│   │   ├── participants.ts         # FII/DII/Pro/Client positioning
│   │   ├── max-pain.ts             # Max Pain calculator
│   │   ├── pcr.ts                  # Put-Call Ratio analyzer
│   │   ├── oi-analysis.ts          # OI distribution & activity detection
│   │   ├── margin-calculator.ts    # SPAN margin estimator
│   │   └── risk-metrics.ts         # POP, Kelly, position sizing
│   │
│   └── utils/
│       ├── date.ts                 # Market hours, DTE, expiry helpers (IST)
│       ├── format.ts               # Currency, number, OI formatting
│       └── math.ts                 # Normal CDF, statistical functions
│
├── scripts/smoke.mjs               # End-to-end test: calls every tool through the built bundle
├── dist/                           # Compiled output
├── package.json
├── tsconfig.json
└── .env.example
```

### Design Principles

- **Zero external trading dependencies** — only `@modelcontextprotocol/sdk` and `zod`
- **Provider pattern** — swap between NSE and Zerodha with one env variable
- **Pure computation engine** — all pricing, Greeks, and analytics are self-contained
- **MCP-safe logging** — all output goes to `stderr`, never `stdout` (protects stdio transport)
- **Startup validation** — Zod schemas validate all config at boot, not at runtime

---

## 🛠️ Development

```bash
# Watch mode (recompile on save)
pnpm run dev

# Type-check without emitting
pnpm run lint

# Run tests
npm test

# Inspect with MCP Inspector
pnpm run inspect

# Clean build artifacts
pnpm run clean
```

---

## 🤝 Contributing

Contributions are welcome! Here's how to get started:

1. **Fork** the repository
2. **Create** a feature branch — `git checkout -b feat/my-feature`
3. **Commit** your changes — `git commit -m "feat: add my feature"`
4. **Push** to your branch — `git push origin feat/my-feature`
5. **Open** a Pull Request

### Areas for Contribution

- 🆕 New strategies (e.g., seagull, condor variations)
- 🌐 Additional data providers (Upstox, Angel One, etc.)
- 📊 Enhanced analytics (IV term structure, correlation analysis)
- 🧪 Test coverage for engine modules
- 📚 Documentation improvements

---

## 👤 Author

Indian Option MCP is built and maintained by **[Dev Agarwalla](https://me.devshipit.com)** ([GitHub](https://github.com/devag7), [devshipit.com](https://devshipit.com)), a software engineer in Bangalore. Issues and pull requests are welcome.

---

## 📄 License

This project is licensed under the **MIT License** — see the [LICENSE](LICENSE) file for details.

---

## ⭐ Star history

<a href="https://star-history.com/#devag7/Indian-Option-MCP&Date">
  <img src="https://api.star-history.com/svg?repos=devag7/Indian-Option-MCP&type=Date" alt="Star history chart" width="600" />
</a>

---

<p align="center">
  <strong>Built with ❤️ for the Indian options trading community</strong>
  <br />
  <sub>If it saves you time on expiry day, a ⭐ helps other traders find it.</sub>
</p>

<p align="center"><sub>Not investment advice. Data comes from NSE's public website and archives and may be delayed or incomplete; verify before trading.</sub></p>
