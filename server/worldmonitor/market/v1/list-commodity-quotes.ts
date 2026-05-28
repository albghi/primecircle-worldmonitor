/**
 * RPC: ListCommodityQuotes -- reads seeded commodity data from Railway seed cache.
 * Self-hosted fallback: fetches live data directly from Yahoo Finance v8 (no key needed).
 * Last-resort fallback: static illustrative values (approximate 2025 levels).
 */

import type {
  ServerContext,
  ListCommodityQuotesRequest,
  ListCommodityQuotesResponse,
  CommodityQuote,
} from '../../../../src/generated/server/worldmonitor/market/v1/service_server';
import { parseStringArray } from './_shared';
import { getCachedJson, setCachedJson } from '../../../_shared/redis';
import { fetchYahooFinanceBatch } from './_yahoo-finance';

const BOOTSTRAP_KEY = 'market:commodities-bootstrap:v1';
const LIVE_CACHE_KEY = 'market:commodities-live:v1';
const LIVE_CACHE_TTL = 300; // 5 min

/**
 * Static illustrative commodity prices (approximate mid-2025 values).
 * Shown only when Railway seed cache AND Yahoo Finance are both unavailable.
 */
const STATIC_COMMODITY_QUOTES: CommodityQuote[] = [
  // Precious metals
  { symbol: 'GC=F',     name: 'Gold',                    display: 'Gold',       price: 3300.0,  change:  0.4,  sparkline: [] },
  { symbol: 'SI=F',     name: 'Silver',                  display: 'Silver',     price:   33.0,  change:  0.2,  sparkline: [] },
  { symbol: 'PL=F',     name: 'Platinum',                display: 'Platinum',   price:  990.0,  change:  0.6,  sparkline: [] },
  { symbol: 'PA=F',     name: 'Palladium',               display: 'Palladium',  price:  950.0,  change: -0.9,  sparkline: [] },
  // Base metals
  { symbol: 'HG=F',     name: 'Copper',                  display: 'Copper',     price:    4.50, change: -0.3,  sparkline: [] },
  { symbol: 'ALI=F',    name: 'Aluminum',                display: 'Aluminum',   price: 2450.0,  change:  0.2,  sparkline: [] },
  // Energy
  { symbol: 'CL=F',     name: 'WTI Crude Oil',           display: 'WTI Crude',  price:   72.5,  change: -0.8,  sparkline: [] },
  { symbol: 'BZ=F',     name: 'Brent Crude Oil',         display: 'Brent',      price:   76.8,  change: -0.7,  sparkline: [] },
  { symbol: 'NG=F',     name: 'Natural Gas',              display: 'Nat Gas',    price:    2.85, change:  1.2,  sparkline: [] },
  { symbol: 'TTF=F',    name: 'TTF Natural Gas',          display: 'TTF Gas',    price:   35.0,  change:  0.8,  sparkline: [] },
  { symbol: 'RB=F',     name: 'RBOB Gasoline',            display: 'Gasoline',   price:    2.35, change: -0.5,  sparkline: [] },
  { symbol: 'HO=F',     name: 'Heating Oil',              display: 'Htg Oil',    price:    2.55, change: -0.4,  sparkline: [] },
  // Critical / new energy
  { symbol: 'URA',      name: 'Global X Uranium ETF',     display: 'Uranium',    price:   28.0,  change:  0.3,  sparkline: [] },
  { symbol: 'LIT',      name: 'Global X Lithium ETF',     display: 'Lithium',    price:   32.0,  change: -0.6,  sparkline: [] },
  { symbol: 'MTF=F',    name: 'Micro 10-Yr Treasury',     display: 'Micro UST',  price:   109.5, change:  0.1,  sparkline: [] },
  // Grains
  { symbol: 'ZW=F',     name: 'Wheat',                   display: 'Wheat',      price:  540.0,  change:  0.5,  sparkline: [] },
  { symbol: 'ZC=F',     name: 'Corn',                    display: 'Corn',       price:  460.0,  change:  0.3,  sparkline: [] },
  { symbol: 'ZS=F',     name: 'Soybeans',                display: 'Soybeans',   price: 1025.0,  change: -0.2,  sparkline: [] },
  { symbol: 'ZR=F',     name: 'Rough Rice',              display: 'Rice',       price:   15.2,  change:  0.1,  sparkline: [] },
  // Softs
  { symbol: 'KC=F',     name: 'Coffee',                  display: 'Coffee',     price:  215.0,  change:  0.8,  sparkline: [] },
  { symbol: 'SB=F',     name: 'Sugar',                   display: 'Sugar',      price:   18.5,  change: -0.4,  sparkline: [] },
  { symbol: 'CC=F',     name: 'Cocoa',                   display: 'Cocoa',      price: 8500.0,  change: -1.2,  sparkline: [] },
  { symbol: 'CT=F',     name: 'Cotton',                  display: 'Cotton',     price:   72.0,  change:  0.1,  sparkline: [] },
  // Volatility / rates
  { symbol: '^VIX',     name: 'CBOE Volatility Index',    display: 'VIX',        price:   21.5,  change: -2.3,  sparkline: [] },
  { symbol: '^TNX',     name: '10-Year Treasury Yield',   display: '10Y UST',    price:    4.35, change:  0.5,  sparkline: [] },
  // FX
  { symbol: 'EURUSD=X', name: 'EUR/USD',                  display: 'EUR/USD',    price:    1.085,change:  0.1,  sparkline: [] },
  { symbol: 'GBPUSD=X', name: 'GBP/USD',                  display: 'GBP/USD',    price:    1.265,change:  0.2,  sparkline: [] },
  { symbol: 'USDJPY=X', name: 'USD/JPY',                   display: 'USD/JPY',    price:  153.2,  change: -0.3,  sparkline: [] },
  { symbol: 'USDCNY=X', name: 'USD/CNY',                   display: 'USD/CNY',    price:    7.25, change:  0.0,  sparkline: [] },
  { symbol: 'USDINR=X', name: 'USD/INR',                   display: 'USD/INR',    price:   83.5,  change:  0.1,  sparkline: [] },
  { symbol: 'AUDUSD=X', name: 'AUD/USD',                   display: 'AUD/USD',    price:    0.648,change:  0.2,  sparkline: [] },
  { symbol: 'USDCHF=X', name: 'USD/CHF',                   display: 'USD/CHF',    price:    0.895,change: -0.1,  sparkline: [] },
  { symbol: 'USDCAD=X', name: 'USD/CAD',                   display: 'USD/CAD',    price:    1.365,change:  0.0,  sparkline: [] },
  { symbol: 'USDTRY=X', name: 'USD/TRY',                   display: 'USD/TRY',    price:   32.0,  change:  0.3,  sparkline: [] },
];

const STATIC_MAP = new Map(STATIC_COMMODITY_QUOTES.map(q => [q.symbol, q]));

export async function listCommodityQuotes(
  _ctx: ServerContext,
  req: ListCommodityQuotesRequest,
): Promise<ListCommodityQuotesResponse> {
  const symbols = parseStringArray(req.symbols);
  if (!symbols.length) return { quotes: [] };

  // 1. Try Redis bootstrap (Railway seed data)
  try {
    const bootstrap = await getCachedJson(BOOTSTRAP_KEY, true) as ListCommodityQuotesResponse | null;
    if (bootstrap?.quotes?.length) {
      const symbolSet = new Set(symbols);
      const filtered = bootstrap.quotes.filter((q: CommodityQuote) => symbolSet.has(q.symbol));
      if (filtered.length > 0) return { quotes: filtered };
    }
  } catch { /* fall through */ }

  // 2. Try recent live cache
  try {
    const live = await getCachedJson(LIVE_CACHE_KEY, true) as ListCommodityQuotesResponse | null;
    if (live?.quotes?.length) {
      const symbolSet = new Set(symbols);
      const filtered = live.quotes.filter((q: CommodityQuote) => symbolSet.has(q.symbol));
      if (filtered.length > 0) return { quotes: filtered };
    }
  } catch { /* fall through */ }

  // 3. Direct Yahoo Finance v8 fetch (query1 → query2 fallback built in)
  console.log('[commodities] Fetching from Yahoo Finance v8 for', symbols.length, 'symbols...');
  const yahooResults = await fetchYahooFinanceBatch(symbols, 5);
  if (yahooResults.length > 0) {
    const quotes: CommodityQuote[] = yahooResults.map(q => {
      const staticEntry = STATIC_MAP.get(q.symbol);
      return {
        symbol: q.symbol,
        name: staticEntry?.name ?? q.name,
        display: staticEntry?.display ?? q.name,
        price: q.price,
        change: q.change,
        sparkline: q.sparkline,
      };
    });
    void setCachedJson(LIVE_CACHE_KEY, { quotes }, LIVE_CACHE_TTL, true);
    return { quotes };
  }

  // 4. Static illustrative fallback (self-hosted mode, all APIs unavailable)
  console.log('[commodities] Yahoo Finance unavailable — returning static fallback prices');
  const symbolSet = new Set(symbols);
  const staticQuotes = STATIC_COMMODITY_QUOTES.filter(q => symbolSet.has(q.symbol));
  if (staticQuotes.length > 0) {
    return { quotes: staticQuotes };
  }

  return { quotes: [] };
}
