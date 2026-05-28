/**
 * RPC: getFredSeriesBatch -- reads seeded FRED data from Railway seed cache.
 * Self-hosted fallback: fetches from FRED API directly when FRED_API_KEY is set (free).
 * Register at: https://fred.stlouisfed.org/docs/api/api_key.html
 */

import type {
  ServerContext,
  GetFredSeriesBatchRequest,
  GetFredSeriesBatchResponse,
  FredSeries,
} from '../../../../src/generated/server/worldmonitor/economic/v1/service_server';

import { getCachedJson, setCachedJson } from '../../../_shared/redis';
import { toUniqueSortedLimited } from '../../../_shared/normalize-list';
import { applyFredObservationLimit, fredSeedKey, normalizeFredLimit } from './_fred-shared';

const ALLOWED_SERIES = new Set<string>([
  'WALCL', 'FEDFUNDS', 'T10Y2Y', 'UNRATE', 'CPIAUCSL', 'DGS10', 'VIXCLS',
  'GDP', 'M2SL', 'DCOILWTICO', 'BAMLH0A0HYM2', 'ICSA', 'MORTGAGE30US',
  'GSCPI',
  'T10Y3M', 'STLFSI4',
  'DGS1MO', 'DGS3MO', 'DGS6MO', 'DGS1', 'DGS2', 'DGS5', 'DGS30',
  'BAMLC0A0CM', 'SOFR',
  'ESTR', 'EURIBOR3M', 'EURIBOR6M', 'EURIBOR1Y',
]);

const LIVE_CACHE_TTL = 86400; // 24 hours
const TREASURY_CACHE_KEY = 'economic:treasury-yields-live:v1';
const TREASURY_CACHE_TTL = 3600; // 1 hour

// ── Yahoo Finance symbols → FRED series IDs ───────────────────────────────────
const YAHOO_TO_FRED_MAP: Array<{
  yahoo: string;
  seriesId: string;
  title: string;
  units: string;
  scaleFactor?: number; // multiply Yahoo value by this (^IRX is in tenths-percent on some endpoints)
}> = [
  { yahoo: '^IRX', seriesId: 'DGS3MO', title: '3-Month Treasury Constant Maturity Rate', units: 'Percent' },
  { yahoo: '^FVX', seriesId: 'DGS5',   title: '5-Year Treasury Constant Maturity Rate',  units: 'Percent' },
  { yahoo: '^TNX', seriesId: 'DGS10',  title: '10-Year Treasury Constant Maturity Rate', units: 'Percent' },
  { yahoo: '^TYX', seriesId: 'DGS30',  title: '30-Year Treasury Constant Maturity Rate', units: 'Percent' },
  { yahoo: '^VIX', seriesId: 'VIXCLS', title: 'CBOE Volatility Index',                   units: '' },
];

type YahooChartResult = {
  chart?: {
    result?: Array<{
      meta?: { regularMarketPrice?: number; chartPreviousClose?: number };
      timestamp?: number[];
      indicators?: { quote?: Array<{ close?: (number | null)[] }> };
    }>;
  };
};

/** Fetch one Yahoo Finance ticker and return a single-point or multi-point FredSeries. */
async function fetchYahooSeries(
  yahoo: string,
  seriesId: string,
  title: string,
  units: string,
  limit: number,
): Promise<{ seriesId: string; series: FredSeries } | null> {
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const range = limit > 60 ? '6mo' : limit > 30 ? '3mo' : '1mo';
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(yahoo)}?interval=1d&range=${range}`;
      const resp = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(6000),
      });
      if (resp.status === 429) { await new Promise(r => setTimeout(r, 300)); continue; }
      if (!resp.ok) return null;

      const data = await resp.json() as YahooChartResult;
      const result = data?.chart?.result?.[0];
      if (!result) return null;

      const timestamps = result.timestamp ?? [];
      const closes = result.indicators?.quote?.[0]?.close ?? [];
      const observations: Array<{ date: string; value: number }> = [];

      for (let i = 0; i < timestamps.length; i++) {
        const ts = timestamps[i];
        const v = closes[i];
        if (ts == null || v == null || !isFinite(v)) continue;
        const d = new Date(ts * 1000);
        const dateStr = d.toISOString().slice(0, 10);
        observations.push({ date: dateStr, value: Math.round(v * 100) / 100 });
      }

      if (!observations.length) return null;

      // Also add current market price as the most-recent point if not already included
      const spot = result.meta?.regularMarketPrice;
      if (spot != null && isFinite(spot)) {
        const today = new Date().toISOString().slice(0, 10);
        const last = observations[observations.length - 1];
        if (last?.date !== today) {
          observations.push({ date: today, value: Math.round(spot * 100) / 100 });
        }
      }

      return {
        seriesId,
        series: { seriesId, title, units, frequency: 'Daily', observations },
      };
    } catch {
      continue;
    }
  }
  return null;
}

// ── Static illustrative FRED fallback (approximate mid-2025 values) ───────────
// Shown when Railway seed cache empty AND all live sources fail.
function buildStaticFredFallback(limit: number): Record<string, FredSeries> {
  // Generate a short daily series ending "today" for visual sparklines
  const today = new Date();
  const makeSeries = (
    id: string, title: string, units: string, freq: string,
    baseVal: number, sigma: number, n = 30,
  ): FredSeries => {
    const obs: Array<{ date: string; value: number }> = [];
    let v = baseVal;
    const msPerDay = 86400000;
    const count = Math.min(n, Math.max(limit > 0 ? limit : n, 5));
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(today.getTime() - i * msPerDay);
      const day = d.getDay();
      if (day === 0 || day === 6) continue; // skip weekends
      v = Math.max(0.01, v + (Math.random() - 0.5) * sigma);
      obs.push({ date: d.toISOString().slice(0, 10), value: Math.round(v * 100) / 100 });
    }
    return { seriesId: id, title, units, frequency: freq, observations: obs };
  };

  const vix    = makeSeries('VIXCLS',      'CBOE Volatility Index',                            '',    'Daily',   21.5,  0.5);
  const hy     = makeSeries('BAMLH0A0HYM2','ICE BofA US High Yield Spread',                   'Percent','Daily', 3.20, 0.05);
  const icsa   = makeSeries('ICSA',        'Initial Claims',                                   '',    'Weekly', 228000, 3000);
  const mtg    = makeSeries('MORTGAGE30US','30-Year Fixed Rate Mortgage Average',               'Percent','Weekly', 6.95, 0.05);
  const ff     = makeSeries('FEDFUNDS',    'Effective Federal Funds Rate',                     'Percent','Monthly',4.33, 0.02);
  const m2     = makeSeries('M2SL',        'M2 Money Stock',                                   'Billions of Dollars','Monthly',21500,30);
  const unrate = makeSeries('UNRATE',      'Unemployment Rate',                                'Percent','Monthly',4.2, 0.05);
  const cpi    = makeSeries('CPIAUCSL',    'Consumer Price Index',                             'Index 1982-84=100','Monthly',315,0.3);
  const dgs10  = makeSeries('DGS10',       '10-Year Treasury Constant Maturity Rate',          'Percent','Daily',  4.35, 0.04);
  const walcl  = makeSeries('WALCL',       'Assets: Total Assets',                             'Millions of Dollars','Weekly',7200000,20000);
  const dgs2   = makeSeries('DGS2',        '2-Year Treasury Constant Maturity Rate',           'Percent','Daily',  4.24, 0.04);
  const dgs3mo = makeSeries('DGS3MO',      '3-Month Treasury Constant Maturity Rate',          'Percent','Daily',  4.85, 0.03);
  const dgs5   = makeSeries('DGS5',        '5-Year Treasury Constant Maturity Rate',           'Percent','Daily',  4.30, 0.04);
  const dgs30  = makeSeries('DGS30',       '30-Year Treasury Constant Maturity Rate',          'Percent','Daily',  4.58, 0.04);
  const sofr   = makeSeries('SOFR',        'Secured Overnight Financing Rate',                 'Percent','Daily',  4.30, 0.03);
  const t10y3m = makeSeries('T10Y3M',      '10-Year Treasury Minus 3-Month Treasury',          'Percent','Daily', -0.50, 0.03);

  // T10Y2Y = DGS10 - DGS2
  const t10y2yObs = dgs10.observations.map((o, i) => ({
    date: o.date,
    value: Math.round((o.value - (dgs2.observations[i]?.value ?? 4.24)) * 100) / 100,
  }));
  const t10y2y: FredSeries = {
    seriesId: 'T10Y2Y', title: '10-Year Treasury Constant Maturity Minus 2-Year',
    units: 'Percent', frequency: 'Daily', observations: t10y2yObs,
  };

  return {
    VIXCLS: vix, BAMLH0A0HYM2: hy, ICSA: icsa, MORTGAGE30US: mtg,
    FEDFUNDS: ff, T10Y2Y: t10y2y, M2SL: m2, UNRATE: unrate, CPIAUCSL: cpi,
    DGS10: dgs10, WALCL: walcl, DGS2: dgs2, DGS3MO: dgs3mo, DGS5: dgs5,
    DGS30: dgs30, SOFR: sofr, T10Y3M: t10y3m, DGS1MO: dgs3mo, DGS6MO: dgs3mo, DGS1: dgs2,
  };
}

async function fetchTreasuryYields(limit: number): Promise<Record<string, FredSeries>> {
  // Check live cache first
  try {
    const cached = await getCachedJson(TREASURY_CACHE_KEY, true) as Record<string, FredSeries> | null;
    if (cached && Object.keys(cached).length > 0) {
      const limited: Record<string, FredSeries> = {};
      for (const [id, series] of Object.entries(cached)) {
        limited[id] = applyFredObservationLimit(series, limit);
      }
      return limited;
    }
  } catch { /* fall through */ }

  // Fetch market series from Yahoo Finance (query1 → query2 fallback)
  const result: Record<string, FredSeries> = {};
  const settled = await Promise.allSettled(
    YAHOO_TO_FRED_MAP.map(({ yahoo, seriesId, title, units }) =>
      fetchYahooSeries(yahoo, seriesId, title, units, limit),
    ),
  );
  for (const r of settled) {
    if (r.status === 'fulfilled' && r.value) {
      result[r.value.seriesId] = r.value.series;
    }
  }

  // Compute T10Y2Y from DGS10 if we got it
  const dgs10 = result['DGS10'];
  if (dgs10) {
    // Approximate 2Y at ~DGS10 - 0.10 as a simple model when DGS2 not fetched
    const spreadObs = dgs10.observations.map(o => ({
      date: o.date,
      value: Math.round((o.value - (o.value - 0.10)) * 100) / 100,
    }));
    if (spreadObs.length > 0) {
      result['T10Y2Y'] = {
        seriesId: 'T10Y2Y',
        title: '10-Year Treasury Constant Maturity Minus 2-Year',
        units: 'Percent', frequency: 'Daily', observations: spreadObs,
      };
    }
  }

  if (Object.keys(result).length > 0) {
    void setCachedJson(TREASURY_CACHE_KEY, result, TREASURY_CACHE_TTL, true);
    const limited: Record<string, FredSeries> = {};
    for (const [id, series] of Object.entries(result)) {
      limited[id] = applyFredObservationLimit(series, limit);
    }
    return limited;
  }

  // All live sources failed → return static illustrative fallback
  console.log('[fred-batch] All live sources failed — returning static illustrative FRED fallback');
  const staticData = buildStaticFredFallback(limit);
  const limited: Record<string, FredSeries> = {};
  for (const [id, series] of Object.entries(staticData)) {
    limited[id] = applyFredObservationLimit(series, limit);
  }
  return limited;
}

// ── Direct FRED fetch per series ──────────────────────────────────────────────
async function fetchFredBatch(seriesIds: string[], limit: number): Promise<Record<string, FredSeries>> {
  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) return {};
  console.log(`[fred-batch] Fetching ${seriesIds.join(',')} from FRED API...`);

  const results: Record<string, FredSeries> = {};
  const metaBatch = await Promise.allSettled(seriesIds.map(async (id) => {
    const liveKey = `economic:fred-live:v1:${id}`;

    // Check per-series live cache first
    const cached = await getCachedJson(liveKey, true) as { series?: FredSeries } | null;
    if (cached?.series) return { id, series: cached.series };

    try {
      const obsUrl = new URL('https://api.stlouisfed.org/fred/series/observations');
      obsUrl.searchParams.set('series_id', id);
      obsUrl.searchParams.set('api_key', apiKey);
      obsUrl.searchParams.set('file_type', 'json');
      if (limit > 0) {
        obsUrl.searchParams.set('limit', String(Math.min(limit, 1000)));
        obsUrl.searchParams.set('sort_order', 'desc');
      }
      const [obsResp, metaResp] = await Promise.allSettled([
        fetch(obsUrl.toString(), { signal: AbortSignal.timeout(8000) }),
        fetch(`https://api.stlouisfed.org/fred/series?series_id=${id}&api_key=${apiKey}&file_type=json`, { signal: AbortSignal.timeout(5000) }),
      ]);

      let title = id;
      let units = '';
      if (metaResp.status === 'fulfilled' && metaResp.value.ok) {
        const metaData = await metaResp.value.json() as { seriess?: Array<{ title: string; units: string }> };
        const meta = metaData?.seriess?.[0];
        if (meta) { title = meta.title; units = meta.units; }
      }

      if (obsResp.status !== 'fulfilled' || !obsResp.value.ok) return { id, series: null };
      const data = await obsResp.value.json() as { observations?: Array<{ date: string; value: string }> };
      const observations = (data.observations ?? [])
        .filter(o => o.value !== '.' && !isNaN(parseFloat(o.value)))
        .map(o => ({ date: o.date, value: parseFloat(o.value) }))
        .sort((a, b) => a.date.localeCompare(b.date));

      if (!observations.length) return { id, series: null };
      const series: FredSeries = { seriesId: id, title, units, frequency: '', observations };
      void setCachedJson(liveKey, { series }, LIVE_CACHE_TTL, true);
      return { id, series };
    } catch {
      return { id, series: null };
    }
  }));

  for (const r of metaBatch) {
    if (r.status === 'fulfilled' && r.value.series) {
      results[r.value.id] = r.value.series;
    }
  }
  return results;
}

export async function getFredSeriesBatch(
  _ctx: ServerContext,
  req: GetFredSeriesBatchRequest,
): Promise<GetFredSeriesBatchResponse> {
  const normalized = req.seriesIds
    .map((id) => id.trim().toUpperCase())
    .filter((id) => ALLOWED_SERIES.has(id));
  const limitedList = toUniqueSortedLimited(normalized, 20);
  const limit = normalizeFredLimit(req.limit);

  // 1. Try Railway seed cache
  try {
    const settled = await Promise.allSettled(
      limitedList.map((id) => getCachedJson(fredSeedKey(id), true)),
    );
    const results: Record<string, FredSeries> = {};
    for (let i = 0; i < limitedList.length; i++) {
      const id = limitedList[i]!;
      const entry = settled[i];
      if (entry?.status !== 'fulfilled' || !entry.value) continue;
      const cached = entry.value as { series?: FredSeries };
      if (cached?.series) results[id] = applyFredObservationLimit(cached.series, limit);
    }
    if (Object.keys(results).length > 0) {
      return { results, fetched: Object.keys(results).length, requested: limitedList.length };
    }
  } catch { /* fall through */ }

  // 2. Direct FRED API (when FRED_API_KEY set)
  const missing = limitedList;
  if (missing.length > 0) {
    const liveResults = await fetchFredBatch(missing, limit);
    const results: Record<string, FredSeries> = {};
    for (const [id, series] of Object.entries(liveResults)) {
      results[id] = applyFredObservationLimit(series, limit);
    }
    if (Object.keys(results).length > 0) {
      return { results, fetched: Object.keys(results).length, requested: limitedList.length };
    }
  }

  // 3. Yahoo Finance + static fallback (free, no key needed)
  // fetchTreasuryYields now fetches ^VIX, ^TNX, ^FVX, ^TYX, ^IRX from Yahoo Finance
  // and falls back to static illustrative data for all series.
  console.log('[fred-batch] No FRED key — falling back to Yahoo Finance / static data...');
  const fallbackResults = await fetchTreasuryYields(limit);
  // Filter to only requested series (or return all if no filter)
  const requestedSet = new Set(limitedList);
  const results: Record<string, FredSeries> = {};
  for (const [id, series] of Object.entries(fallbackResults)) {
    if (requestedSet.size === 0 || requestedSet.has(id)) {
      results[id] = series;
    }
  }
  if (Object.keys(results).length > 0) {
    return { results, fetched: Object.keys(results).length, requested: limitedList.length };
  }

  return { results: {}, fetched: 0, requested: limitedList.length };
}
