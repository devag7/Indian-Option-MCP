/**
 * @module tools/tool-metadata
 * Human-readable titles and MCP tool annotations for every tool. All tools
 * are read-only; `openWorld` marks the ones that fetch NSE data over the
 * network (their output changes with the market), the rest are pure
 * calculators and idempotent.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

interface ToolMeta {
  title: string;
  openWorld: boolean;
}

export const TOOL_METADATA: Record<string, ToolMeta> = {
  get_option_chain: { title: 'Option chain', openWorld: true },
  get_expiry_dates: { title: 'Expiry dates', openWorld: true },
  get_spot_price: { title: 'Spot price', openWorld: true },
  calculate_greeks: { title: 'Option Greeks (Black-Scholes)', openWorld: false },
  calculate_iv: { title: 'Implied volatility from price', openWorld: false },
  calculate_option_price: { title: 'Theoretical option price', openWorld: false },
  what_if_greeks: { title: 'What-if Greeks', openWorld: false },
  build_strategy: { title: 'Build a named strategy', openWorld: true },
  custom_strategy: { title: 'Custom multi-leg strategy', openWorld: true },
  suggest_strategy: { title: 'Suggest strategies for an outlook', openWorld: false },
  list_strategies: { title: 'List strategies', openWorld: false },
  calculate_payoff: { title: 'Payoff at expiry', openWorld: false },
  calculate_max_pain: { title: 'Max pain', openWorld: true },
  get_pcr: { title: 'Put-call ratio', openWorld: true },
  highest_oi_strikes: { title: 'OI support and resistance', openWorld: true },
  oi_change_analysis: { title: 'Change in OI', openWorld: true },
  iv_smile: { title: 'IV smile and skew', openWorld: true },
  expected_move: { title: 'Expected move', openWorld: true },
  market_overview: { title: 'Market overview', openWorld: true },
  market_status: { title: 'Market open or closed', openWorld: false },
  lot_size: { title: 'Lot size', openWorld: true },
  next_expiry: { title: 'Next expiry date', openWorld: false },
  get_price_history: { title: 'Daily price history', openWorld: true },
  historical_volatility: { title: 'Implied vs realised volatility', openWorld: true },
  estimate_margin: { title: 'Margin estimate', openWorld: true },
  probability_of_profit: { title: 'Probability of profit', openWorld: false },
  position_sizing: { title: 'Position sizing', openWorld: false },
  scan_high_oi: { title: 'High OI scanner', openWorld: true },
  unusual_activity: { title: 'Unusual options activity', openWorld: true },
  iv_rank: { title: 'IV rank and percentile', openWorld: true },
  fii_dii_positioning: { title: 'FII / DII / Pro / Client positioning', openWorld: true },
  futures_analysis: { title: 'Futures basis, carry and rollover', openWorld: true },
  analyze_position: { title: 'Analyse an open position', openWorld: true },
  analyze_broker_positions: { title: 'Analyse positions pasted from a broker', openWorld: true },
  gex_levels: { title: 'Gamma exposure levels', openWorld: true },
  pin_risk: { title: 'Expiry pin risk', openWorld: true },
};

/**
 * Make every `server.tool(...)` registration carry its title and annotations.
 * Throws at startup if a tool has no entry, so a new tool cannot ship without one.
 */
export function withToolMetadata(server: McpServer): McpServer {
  const register = server.tool.bind(server) as (...args: unknown[]) => ReturnType<McpServer['tool']>;
  (server as { tool: unknown }).tool = (...args: unknown[]) => {
    const name = args[0] as string;
    const meta = TOOL_METADATA[name];
    if (!meta) throw new Error(`tool "${name}" has no entry in TOOL_METADATA`);
    const tool = register(...args);
    tool.update({
      title: meta.title,
      annotations: {
        title: meta.title,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: !meta.openWorld,
        openWorldHint: meta.openWorld,
      },
    });
    return tool;
  };
  return server;
}
