/**
 * RPC: ListMarketQuotes -- reads seeded stock/index data from Railway seed cache.
 * Self-hosted fallback: fetches live data directly from Yahoo Finance v8 (no key needed).
 */

import type {
  ServerContext,
  ListMarketQuotesRequest,
  ListMarketQuotesResponse,
  MarketQuote,
} from '../../../../src/generated/server/worldmonitor/market/v1/service_server';
import { parseStringArray } from './_shared';
import { getCachedJson, setCachedJson } from '../../../_shared/redis';
import { fetchYahooFinanceBatch } from './_yahoo-finance';

const BOOTSTRAP_KEY = 'market:stocks-bootstrap:v1';
const LIVE_CACHE_KEY = 'market:stocks-live:v1';
const LIVE_CACHE_TTL = 300; // 5 min

export async function listMarketQuotes(
  _ctx: ServerContext,
  req: ListMarketQuotesRequest,
): Promise<ListMarketQuotesResponse> {
  const parsedSymbols = parseStringArray(req.symbols);

  // 1. Try Redis bootstrap (Railway seed data)
  try {
    const bootstrap = await getCachedJson(BOOTSTRAP_KEY, true) as ListMarketQuotesResponse | null;
    if (bootstrap?.quotes?.length) {
      if (parsedSymbols.length > 0) {
        const symbolSet = new Set(parsedSymbols);
        const filtered = bootstrap.quotes.filter((q: MarketQuote) => symbolSet.has(q.symbol));
        if (filtered.length > 0) return { quotes: filtered, finnhubSkipped: false, skipReason: '', rateLimited: false };
      } else {
        return bootstrap;
      }
    }
  } catch { /* fall through */ }

  // 2. Try recent live cache
  try {
    const live = await getCachedJson(LIVE_CACHE_KEY, true) as ListMarketQuotesResponse | null;
    if (live?.quotes?.length) {
      if (parsedSymbols.length > 0) {
        const symbolSet = new Set(parsedSymbols);
        const filtered = live.quotes.filter((q: MarketQuote) => symbolSet.has(q.symbol));
        if (filtered.length > 0) return { quotes: filtered, finnhubSkipped: false, skipReason: '', rateLimited: false };
      } else {
        return live;
      }
    }
  } catch { /* fall through */ }

  // 3. Direct Yahoo Finance v8 fetch
  if (!parsedSymbols.length) return { quotes: [], finnhubSkipped: true, skipReason: 'no-symbols', rateLimited: false };

  console.log('[markets] Fetching from Yahoo Finance v8 for', parsedSymbols.length, 'symbols...');
  const yahooResults = await fetchYahooFinanceBatch(parsedSymbols, 10);
  if (yahooResults.length > 0) {
    const quotes: MarketQuote[] = yahooResults.map(q => ({
      symbol: q.symbol,
      name: q.name,
      display: q.name,
      price: q.price,
      change: q.change,
      sparkline: q.sparkline,
    }));
    const response: ListMarketQuotesResponse = { quotes, finnhubSkipped: false, skipReason: '', rateLimited: false };
    void setCachedJson(LIVE_CACHE_KEY, response, LIVE_CACHE_TTL, true);
    return response;
  }

  return { quotes: [], finnhubSkipped: false, skipReason: 'yahoo-v8-empty', rateLimited: false };
}
