/**
 * RPC: getMacroSignals -- reads seeded macro signal data from Railway seed cache.
 * Self-hosted fallback: fetches Fear & Greed from alternative.me + BTC/QQQ from Yahoo Finance.
 */

import type {
  ServerContext,
  GetMacroSignalsRequest,
  GetMacroSignalsResponse,
  FearGreedHistoryEntry,
} from '../../../../src/generated/server/worldmonitor/economic/v1/service_server';

import { getCachedJson, setCachedJson } from '../../../_shared/redis';
import { fetchYahooFinanceBatch } from '../../market/v1/_yahoo-finance';

const SEED_CACHE_KEY = 'economic:macro-signals:v1';
const LIVE_CACHE_KEY = 'economic:macro-signals-live:v1';
const LIVE_CACHE_TTL = 3600; // 1 hour

function buildFallbackResult(): GetMacroSignalsResponse {
  return {
    timestamp: new Date().toISOString(),
    verdict: 'UNKNOWN',
    bullishCount: 0,
    totalCount: 0,
    signals: {
      liquidity: { status: 'UNKNOWN', sparkline: [] },
      flowStructure: { status: 'UNKNOWN' },
      macroRegime: { status: 'UNKNOWN' },
      technicalTrend: { status: 'UNKNOWN', sparkline: [] },
      hashRate: { status: 'UNKNOWN' },
      priceMomentum: { status: 'UNKNOWN' },
      fearGreed: { status: 'UNKNOWN', history: [] },
    },
    meta: { qqqSparkline: [] },
    unavailable: true,
  };
}

// ── Free public APIs ──────────────────────────────────────────────────────────

async function fetchFearGreed(): Promise<{ value: number; status: string; history: FearGreedHistoryEntry[] } | null> {
  try {
    const resp = await fetch('https://api.alternative.me/fng/?limit=30&format=json', {
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) return null;
    const data = await resp.json() as { data?: Array<{ value: string; value_classification: string; timestamp: string }> };
    const items = data?.data ?? [];
    if (!items.length) return null;
    const current = items[0]!;
    const value = parseInt(current.value, 10);
    const history: FearGreedHistoryEntry[] = items.slice(0, 14).map(item => ({
      value: parseInt(item.value, 10),
      date: new Date(parseInt(item.timestamp, 10) * 1000).toISOString().split('T')[0]!,
    }));
    let status = 'UNKNOWN';
    if (value >= 75) status = 'EXTREME GREED';
    else if (value >= 55) status = 'GREED';
    else if (value >= 45) status = 'NEUTRAL';
    else if (value >= 25) status = 'FEAR';
    else status = 'EXTREME FEAR';
    return { value, status, history };
  } catch {
    return null;
  }
}

async function fetchYahooPrices(symbols: string[]): Promise<Map<string, { price: number; change5d?: number; sparkline?: number[] }>> {
  const result = new Map<string, { price: number; change5d?: number; sparkline?: number[] }>();
  try {
    const yahooResults = await fetchYahooFinanceBatch(symbols, symbols.length);
    for (const q of yahooResults) {
      result.set(q.symbol, { price: q.price, change5d: q.change, sparkline: q.sparkline });
    }
  } catch { /* ignore */ }
  return result;
}

async function buildLiveResult(): Promise<GetMacroSignalsResponse | null> {
  const [fgResult, pricesResult] = await Promise.allSettled([
    fetchFearGreed(),
    fetchYahooPrices(['BTC-USD', 'QQQ', 'XLP']),
  ]);
  const fg = fgResult.status === 'fulfilled' ? fgResult.value : null;
  const priceMap = pricesResult.status === 'fulfilled' ? pricesResult.value : new Map();

  if (!fg && !priceMap.size) return null;

  const btc = priceMap.get('BTC-USD');
  const qqq = priceMap.get('QQQ');
  const xlp = priceMap.get('XLP');

  let bullishCount = 0;
  let totalCount = 0;

  totalCount++;
  if (fg && fg.value >= 55) bullishCount++;

  if (btc) { totalCount++; if ((btc.change5d ?? 0) > 0) bullishCount++; }
  if (qqq && xlp) { totalCount++; if ((qqq.change5d ?? 0) > (xlp.change5d ?? 0)) bullishCount++; }

  const ratio = totalCount > 0 ? bullishCount / totalCount : 0;
  let verdict = 'NEUTRAL';
  if (ratio >= 0.75) verdict = 'BULLISH';
  else if (ratio >= 0.55) verdict = 'RISK-ON';
  else if (ratio <= 0.25) verdict = 'BEARISH';
  else if (ratio <= 0.45) verdict = 'RISK-OFF';

  return {
    timestamp: new Date().toISOString(),
    verdict,
    bullishCount,
    totalCount,
    signals: {
      fearGreed: fg ? { status: fg.status, value: fg.value, history: fg.history } : { status: 'UNKNOWN', history: [] },
      flowStructure: {
        status: (qqq && btc && (btc.change5d ?? 0) > 0 && (qqq.change5d ?? 0) > 0) ? 'ALIGNED' : 'MIXED',
        btcReturn5: btc?.change5d,
        qqqReturn5: qqq?.change5d,
      },
      macroRegime: {
        status: (qqq && xlp && (qqq.change5d ?? 0) > (xlp.change5d ?? 0)) ? 'GROWING' : 'DEFENSIVE',
        qqqRoc20: qqq?.change5d,
        xlpRoc20: xlp?.change5d,
      },
      priceMomentum: {
        status: !btc ? 'UNKNOWN'
          : (btc.change5d ?? 0) > 5 ? 'STRONG'
          : (btc.change5d ?? 0) > 0 ? 'POSITIVE'
          : (btc.change5d ?? 0) > -5 ? 'WEAK'
          : 'DECLINING',
      },
      technicalTrend: {
        status: btc ? (btc.price > 50000 ? 'ABOVE_SMA' : 'BELOW_SMA') : 'UNKNOWN',
        btcPrice: btc?.price,
        sparkline: btc?.sparkline ?? [],
      },
      liquidity: { status: 'UNKNOWN', sparkline: [] },
      hashRate: { status: 'UNKNOWN' },
    },
    meta: { qqqSparkline: qqq?.sparkline ?? [] },
    unavailable: false,
  };
}

export async function getMacroSignals(
  _ctx: ServerContext,
  _req: GetMacroSignalsRequest,
): Promise<GetMacroSignalsResponse> {
  // 1. Railway seed cache
  try {
    const result = await getCachedJson(SEED_CACHE_KEY, true) as GetMacroSignalsResponse | null;
    if (result && !result.unavailable && result.totalCount > 0) return result;
  } catch { /* fall through */ }

  // 2. Recent live cache
  try {
    const live = await getCachedJson(LIVE_CACHE_KEY, true) as GetMacroSignalsResponse | null;
    if (live && !live.unavailable && live.totalCount > 0) return live;
  } catch { /* fall through */ }

  // 3. Build from free APIs
  console.log('[macro-signals] Fetching from alternative.me + Yahoo Finance...');
  const live = await buildLiveResult();
  if (live) {
    void setCachedJson(LIVE_CACHE_KEY, live, LIVE_CACHE_TTL, true);
    return live;
  }

  return buildFallbackResult();
}
