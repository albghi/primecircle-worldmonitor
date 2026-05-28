/**
 * Yahoo Finance v8 chart API helper — free, no key required.
 * Uses per-symbol requests via the /v8/finance/chart/{symbol} endpoint.
 * Tries query1 first, falls back to query2 on 429.
 */

export interface YahooQuote {
  symbol: string;
  name: string;
  price: number;
  change: number; // percentage
  sparkline: number[];
}

const YAHOO_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
const YAHOO_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'application/json',
  Referer: 'https://finance.yahoo.com',
};

type YahooChartApiResponse = {
  chart?: {
    result?: Array<{
      meta: {
        symbol: string;
        shortName?: string;
        longName?: string;
        regularMarketPrice?: number;
        chartPreviousClose?: number;
        previousClose?: number;
      };
      indicators?: {
        quote?: Array<{ close?: (number | null)[] }>;
        adjclose?: Array<{ adjclose?: (number | null)[] }>;
      };
    }>;
    error?: { code: string };
  };
};

async function fetchSingleSymbol(symbol: string): Promise<YahooQuote | null> {
  for (let attempt = 0; attempt < YAHOO_HOSTS.length; attempt++) {
    const host = YAHOO_HOSTS[attempt]!;
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=30d`;
      const resp = await fetch(url, {
        headers: YAHOO_HEADERS,
        signal: AbortSignal.timeout(6000),
      });

      // Rate-limited on this host — try the next one (with brief pause)
      if (resp.status === 429) {
        if (attempt < YAHOO_HOSTS.length - 1) {
          await new Promise(r => setTimeout(r, 300));
          continue;
        }
        return null;
      }

      if (!resp.ok) return null;

      const data = await resp.json() as YahooChartApiResponse;
      const result = data?.chart?.result?.[0];
      if (!result?.meta?.regularMarketPrice) return null;

      const meta = result.meta;
      const price = meta.regularMarketPrice!;
      const prev = meta.chartPreviousClose ?? meta.previousClose ?? price;
      const change = prev > 0 ? ((price - prev) / prev) * 100 : 0;

      // Extract close prices for sparkline (last 24 candles)
      const closes = (result.indicators?.adjclose?.[0]?.adjclose ?? result.indicators?.quote?.[0]?.close ?? [])
        .filter((v): v is number => v != null && isFinite(v))
        .slice(-24);

      return {
        symbol: meta.symbol ?? symbol,
        name: meta.shortName ?? meta.longName ?? symbol,
        price,
        change,
        sparkline: closes,
      };
    } catch {
      // Network error on this host — try next
      if (attempt < YAHOO_HOSTS.length - 1) continue;
      return null;
    }
  }
  return null;
}

/**
 * Fetch multiple symbols in parallel from Yahoo Finance v8 chart API.
 * Respects a concurrency limit to avoid rate limiting.
 */
export async function fetchYahooFinanceBatch(
  symbols: string[],
  concurrency = 5,
): Promise<YahooQuote[]> {
  const results: YahooQuote[] = [];

  // Process in small batches to reduce rate limiting
  for (let i = 0; i < symbols.length; i += concurrency) {
    const chunk = symbols.slice(i, i + concurrency);
    const settled = await Promise.allSettled(chunk.map(fetchSingleSymbol));
    for (const r of settled) {
      if (r.status === 'fulfilled' && r.value) results.push(r.value);
    }
    // Small delay between batches to be polite
    if (i + concurrency < symbols.length) {
      await new Promise(res => setTimeout(res, 300));
    }
  }

  return results;
}
