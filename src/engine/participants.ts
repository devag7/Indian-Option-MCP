/**
 * @module engine/participants
 * Summaries of NSE's participant-wise derivatives open interest (Client, DII,
 * FII, Pro). Values are contracts held in F&O, not cash-market flows.
 */

import type { ParticipantOI, ParticipantRow } from '../data/providers/nse-archives.js';

export interface ParticipantSummary {
  category: string;
  indexFutLong: number;
  indexFutShort: number;
  indexFutNet: number;
  /** Long share of index futures positions, percent. */
  indexFutLongPct: number;
  /** Change of the net position since the previous file (null without one). */
  indexFutNetChange: number | null;
  indexCallNet: number;
  indexCallNetChange: number | null;
  indexPutNet: number;
  indexPutNetChange: number | null;
  stockFutNet: number;
  stockFutNetChange: number | null;
}

const net = (r: ParticipantRow) => ({
  fut: r.futIndexLong - r.futIndexShort,
  call: r.idxCallLong - r.idxCallShort,
  put: r.idxPutLong - r.idxPutShort,
  stk: r.futStockLong - r.futStockShort,
});

export function summarizeParticipants(today: ParticipantOI, previous?: ParticipantOI): ParticipantSummary[] {
  return today.rows.map((r) => {
    const n = net(r);
    const prevRow = previous?.rows.find((p) => p.category.toLowerCase() === r.category.toLowerCase());
    const p = prevRow ? net(prevRow) : null;
    const gross = r.futIndexLong + r.futIndexShort;
    return {
      category: r.category,
      indexFutLong: r.futIndexLong,
      indexFutShort: r.futIndexShort,
      indexFutNet: n.fut,
      indexFutLongPct: gross > 0 ? Number(((r.futIndexLong / gross) * 100).toFixed(1)) : 0,
      indexFutNetChange: p ? n.fut - p.fut : null,
      indexCallNet: n.call,
      indexCallNetChange: p ? n.call - p.call : null,
      indexPutNet: n.put,
      indexPutNetChange: p ? n.put - p.put : null,
      stockFutNet: n.stk,
      stockFutNetChange: p ? n.stk - p.stk : null,
    };
  });
}
