/**
 * RPC: ListCryptoQuotes -- reads seeded crypto data from Railway seed cache.
 * Self-hosted fallback: fetches crypto prices from CoinGecko (primary) or
 * Yahoo Finance v8 (secondary) — both free, no key needed.
 */

import type {
  ServerContext,
  ListCryptoQuotesRequest,
  ListCryptoQuotesResponse,
  CryptoQuote,
} from '../../../../src/generated/server/worldmonitor/market/v1/service_server';
import { CRYPTO_META, parseStringArray } from './_shared';
import { getCachedJson, setCachedJson } from '../../../_shared/redis';
import { fetchYahooFinanceBatch } from './_yahoo-finance';

const SEED_CACHE_KEY = 'market:crypto:v1';
const LIVE_CACHE_KEY = 'market:crypto-live:v1';
const LIVE_CACHE_TTL = 300; // 5 min

const SYMBOL_TO_ID = new Map(Object.entries(CRYPTO_META).map(([id, m]) => [m.symbol, id]));

// Map CoinGecko ID → Yahoo Finance ticker
const COINGECKO_TO_YAHOO: Record<string, string> = {
  bitcoin: 'BTC-USD',
  ethereum: 'ETH-USD',
  binancecoin: 'BNB-USD',
  solana: 'SOL-USD',
  ripple: 'XRP-USD',
  cardano: 'ADA-USD',
  dogecoin: 'DOGE-USD',
  'shiba-inu': 'SHIB-USD',
  polkadot: 'DOT-USD',
  'avalanche-2': 'AVAX-USD',
  chainlink: 'LINK-USD',
  'matic-network': 'MATIC-USD',
  uniswap: 'UNI-USD',
  litecoin: 'LTC-USD',
  cosmos: 'ATOM-USD',
  'near-protocol': 'NEAR-USD',
  algorand: 'ALGO-USD',
  stellar: 'XLM-USD',
  filecoin: 'FIL-USD',
  'the-sandbox': 'SAND-USD',
};

const YAHOO_TO_COINGECKO = new Map(Object.entries(COINGECKO_TO_YAHOO).map(([cg, yf]) => [yf, cg]));

const TOP_COINGECKO_IDS = [
  'bitcoin', 'ethereum', 'binancecoin', 'solana', 'ripple',
  'cardano', 'dogecoin', 'polkadot', 'avalanche-2', 'chainlink',
];

interface CoinGeckoMarketItem {
  id: string;
  name: string;
  symbol: string;
  current_price: number;
  price_change_percentage_24h: number;
  price_change_percentage_7d_in_currency?: number;
  sparkline_in_7d?: { price: number[] };
}

async function fetchFromCoinGecko(ids: string[]): Promise<CryptoQuote[]> {
  try {
    const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${ids.join(',')}&order=market_cap_desc&per_page=20&page=1&sparkline=true&price_change_percentage=24h,7d`;
    const resp = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) return [];
    const data = await resp.json() as CoinGeckoMarketItem[];
    if (!Array.isArray(data)) return [];

    return data
      .filter(c => c.current_price > 0)
      .map(c => {
        const cgSymbol = c.symbol.toUpperCase();
        const cgId = c.id;
        // Prefer CRYPTO_META symbol if available
        const metaEntry = Object.entries(CRYPTO_META).find(([id]) => id === cgId);
        const symbol = metaEntry ? metaEntry[1].symbol : cgSymbol;
        const sparkline = (c.sparkline_in_7d?.price ?? [])
          .filter(v => typeof v === 'number' && isFinite(v))
          .slice(-24);
        return {
          name: c.name,
          symbol,
          price: c.current_price,
          change: c.price_change_percentage_24h ?? 0,
          sparkline,
          change7d: c.price_change_percentage_7d_in_currency ?? c.price_change_percentage_24h ?? 0,
        };
      });
  } catch {
    return [];
  }
}

export async function listCryptoQuotes(
  _ctx: ServerContext,
  req: ListCryptoQuotesRequest,
): Promise<ListCryptoQuotesResponse> {
  const parsedIds = parseStringArray(req.ids);
  const ids = parsedIds.length > 0 ? parsedIds : Object.keys(CRYPTO_META);
  const allIds = new Set(ids);

  // 1. Try Railway seed cache
  try {
    const seedData = await getCachedJson(SEED_CACHE_KEY, true) as { quotes: CryptoQuote[] } | null;
    if (seedData?.quotes?.length) {
      const filtered = allIds.size === 0
        ? seedData.quotes
        : seedData.quotes.filter((q) => allIds.has(SYMBOL_TO_ID.get(q.symbol) ?? ''));
      if (filtered.length > 0) return { quotes: filtered };
    }
  } catch { /* fall through */ }

  // 2. Try recent live cache
  try {
    const live = await getCachedJson(LIVE_CACHE_KEY, true) as ListCryptoQuotesResponse | null;
    if (live?.quotes?.length) {
      const filtered = allIds.size === 0
        ? live.quotes
        : live.quotes.filter((q) => allIds.has(SYMBOL_TO_ID.get(q.symbol) ?? ''));
      if (filtered.length > 0) return { quotes: filtered };
    }
  } catch { /* fall through */ }

  // 3. CoinGecko primary fallback (free, no key, works from Node.js)
  const lookupIds = ids.length > 0
    ? ids.filter(id => COINGECKO_TO_YAHOO[id] || Object.keys(CRYPTO_META).includes(id))
    : TOP_COINGECKO_IDS;
  const cgIds = lookupIds.length > 0 ? lookupIds : TOP_COINGECKO_IDS;

  console.log('[crypto] Fetching from CoinGecko for', cgIds.length, 'ids...');
  const cgQuotes = await fetchFromCoinGecko(cgIds);

  if (cgQuotes.length > 0) {
    const response: ListCryptoQuotesResponse = { quotes: cgQuotes };
    void setCachedJson(LIVE_CACHE_KEY, response, LIVE_CACHE_TTL, true);
    const filtered = allIds.size === 0
      ? cgQuotes
      : cgQuotes.filter(q => allIds.has(SYMBOL_TO_ID.get(q.symbol) ?? ''));
    return { quotes: filtered.length > 0 ? filtered : cgQuotes };
  }

  // 4. Yahoo Finance v8 secondary fallback
  const mappable = cgIds.filter(id => COINGECKO_TO_YAHOO[id]);
  const yahooSymbols = mappable.map(id => COINGECKO_TO_YAHOO[id]!);

  if (!yahooSymbols.length) return { quotes: [] };

  console.log('[crypto] CoinGecko failed, trying Yahoo Finance v8 for', yahooSymbols.length, 'symbols...');
  const yahooResults = await fetchYahooFinanceBatch(yahooSymbols, 5);

  if (yahooResults.length > 0) {
    const quotes: CryptoQuote[] = yahooResults.map(q => {
      const cgId = YAHOO_TO_COINGECKO.get(q.symbol) ?? '';
      const meta = cgId ? CRYPTO_META[cgId] : undefined;
      const symbol = meta?.symbol ?? q.symbol.replace('-USD', '');
      return {
        name: meta?.name ?? q.name,
        symbol,
        price: q.price,
        change: q.change,
        sparkline: q.sparkline,
        change7d: q.change,
      };
    });
    const response: ListCryptoQuotesResponse = { quotes };
    void setCachedJson(LIVE_CACHE_KEY, response, LIVE_CACHE_TTL, true);
    const filtered = allIds.size === 0
      ? quotes
      : quotes.filter(q => allIds.has(SYMBOL_TO_ID.get(q.symbol) ?? ''));
    return { quotes: filtered };
  }

  return { quotes: [] };
}
