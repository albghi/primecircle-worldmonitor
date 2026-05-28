/**
 * RPC: getFredSeries -- reads seeded FRED time series data from Railway seed cache.
 * Self-hosted fallback: fetches directly from FRED API when FRED_API_KEY is set (free).
 * Register at: https://fred.stlouisfed.org/docs/api/api_key.html
 */

import type {
  ServerContext,
  GetFredSeriesRequest,
  GetFredSeriesResponse,
  FredSeries,
} from '../../../../src/generated/server/worldmonitor/economic/v1/service_server';

import { getCachedJson, setCachedJson } from '../../../_shared/redis';
import { applyFredObservationLimit, fredSeedKey, normalizeFredLimit } from './_fred-shared';

const LIVE_CACHE_TTL = 86400; // 24 hours (FRED data doesn't update frequently)

// ── Direct FRED API fetch when FRED_API_KEY is set ────────────────────────────
async function fetchFredSeriesLive(seriesId: string, limit: number): Promise<FredSeries | null> {
  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) return null;
  try {
    const url = new URL('https://api.stlouisfed.org/fred/series/observations');
    url.searchParams.set('series_id', seriesId);
    url.searchParams.set('api_key', apiKey);
    url.searchParams.set('file_type', 'json');
    url.searchParams.set('sort_order', 'asc');
    if (limit > 0) {
      // Fetch recent N observations
      url.searchParams.set('limit', String(Math.min(limit, 1000)));
      url.searchParams.set('sort_order', 'desc');
    }
    const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(10000) });
    if (!resp.ok) return null;
    const data = await resp.json() as {
      seriess?: Array<{ id: string; title: string; units: string; frequency_short: string }>;
      observations?: Array<{ date: string; value: string }>;
    };

    // Also fetch series metadata for title/units
    const metaUrl = new URL('https://api.stlouisfed.org/fred/series');
    metaUrl.searchParams.set('series_id', seriesId);
    metaUrl.searchParams.set('api_key', apiKey);
    metaUrl.searchParams.set('file_type', 'json');
    const metaResp = await fetch(metaUrl.toString(), { signal: AbortSignal.timeout(6000) });
    let title = seriesId;
    let units = '';
    if (metaResp.ok) {
      const metaData = await metaResp.json() as { seriess?: Array<{ title: string; units: string }> };
      const meta = metaData?.seriess?.[0];
      if (meta) { title = meta.title; units = meta.units; }
    }

    const observations = (data.observations ?? [])
      .filter(o => o.value !== '.' && !isNaN(parseFloat(o.value)))
      .map(o => ({ date: o.date, value: parseFloat(o.value) }));

    // Sort ascending (we may have fetched desc)
    observations.sort((a, b) => a.date.localeCompare(b.date));

    if (!observations.length) return null;

    return {
      seriesId,
      title,
      units,
      frequency: 'Unknown',
      observations,
    };
  } catch {
    return null;
  }
}

export async function getFredSeries(
  _ctx: ServerContext,
  req: GetFredSeriesRequest,
): Promise<GetFredSeriesResponse> {
  if (!req.seriesId) return { series: undefined };

  const limit = normalizeFredLimit(req.limit);

  // 1. Try Railway seed cache
  try {
    const seedKey = fredSeedKey(req.seriesId);
    const result = await getCachedJson(seedKey, true) as GetFredSeriesResponse | null;
    if (result?.series) {
      return { series: applyFredObservationLimit(result.series, limit) };
    }
  } catch { /* fall through */ }

  // 2. Try live FRED API
  const liveKey = `economic:fred-live:v1:${req.seriesId}`;
  try {
    const cached = await getCachedJson(liveKey, true) as GetFredSeriesResponse | null;
    if (cached?.series) {
      return { series: applyFredObservationLimit(cached.series, limit) };
    }
  } catch { /* fall through */ }

  // 3. Fetch from FRED directly (when key available)
  const series = await fetchFredSeriesLive(req.seriesId, limit);
  if (series) {
    void setCachedJson(liveKey, { series }, LIVE_CACHE_TTL, true);
    return { series: applyFredObservationLimit(series, limit) };
  }

  return { series: undefined };
}
