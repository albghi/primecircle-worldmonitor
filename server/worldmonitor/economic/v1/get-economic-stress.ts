/**
 * GetEconomicStress RPC -- reads seeded stress index from Railway seed cache.
 * Self-hosted fallback: computes from US Treasury yield spread + Alternative.me Fear & Greed.
 */

import type {
  ServerContext,
  GetEconomicStressRequest,
  GetEconomicStressResponse,
  EconomicStressComponent,
} from '../../../../src/generated/server/worldmonitor/economic/v1/service_server';
import { getCachedJson, setCachedJson } from '../../../_shared/redis';

const SEED_CACHE_KEY = 'economic:stress-index:v1';
const LIVE_CACHE_KEY = 'economic:stress-live:v1';
const LIVE_CACHE_TTL = 3600; // 1 hour
// Reuse treasury yields cache populated by get-fred-series-batch.ts
const TREASURY_CACHE_KEY = 'economic:treasury-yields-live:v1';

interface FredObs { date: string; value: number }
interface FredSeries { observations: FredObs[] }

function buildFallbackResult(): GetEconomicStressResponse {
  return { compositeScore: 0, label: '', components: [], seededAt: '', unavailable: true };
}

async function computeLiveStress(): Promise<GetEconomicStressResponse | null> {
  const components: EconomicStressComponent[] = [];
  let totalWeight = 0;
  let weightedScore = 0;

  // ── Component 1: Yield Curve (T10Y2Y spread) ─────────────────────────────
  // Negative spread = inverted curve = elevated stress
  try {
    const treasury = await getCachedJson(TREASURY_CACHE_KEY, true) as Record<string, FredSeries> | null;
    const t10y2y = treasury?.['T10Y2Y'];
    if (t10y2y?.observations?.length) {
      const latest = t10y2y.observations[t10y2y.observations.length - 1]!;
      const spread = latest.value; // typically -0.5 to +2.0
      // Map spread to stress score: negative spread → high stress (100), +2.0 → low stress (0)
      const spreadScore = Math.max(0, Math.min(100, Math.round(50 - spread * 25)));
      components.push({
        id: 'yield_curve', label: '10Y-2Y Yield Spread',
        rawValue: spread, score: spreadScore, weight: 0.30, missing: false,
      });
      totalWeight += 0.30;
      weightedScore += spreadScore * 0.30;
    }
  } catch { /* skip */ }

  // ── Component 2: Fear & Greed (inverted) ─────────────────────────────────
  // Low fear/greed = high stress
  try {
    const resp = await fetch('https://api.alternative.me/fng/?limit=1&format=json', {
      signal: AbortSignal.timeout(6000),
    });
    if (resp.ok) {
      const data = await resp.json() as { data?: Array<{ value: string }> };
      const item = data?.data?.[0];
      if (item) {
        const fg = parseInt(item.value, 10); // 0-100
        const fgStress = Math.max(0, Math.min(100, 100 - fg));
        components.push({
          id: 'fear_greed', label: 'Fear & Greed Index (inverted)',
          rawValue: fg, score: fgStress, weight: 0.25, missing: false,
        });
        totalWeight += 0.25;
        weightedScore += fgStress * 0.25;
      }
    }
  } catch { /* skip */ }

  // ── Component 3: Short-term yield levels (DGS3MO) ────────────────────────
  // Very high short rates = restrictive conditions = elevated stress
  try {
    const treasury = await getCachedJson(TREASURY_CACHE_KEY, true) as Record<string, FredSeries> | null;
    const dgs3mo = treasury?.['DGS3MO'];
    if (dgs3mo?.observations?.length) {
      const latest = dgs3mo.observations[dgs3mo.observations.length - 1]!;
      const rate = latest.value; // typically 0-6%
      // >5.5% = high stress, <2% = low stress
      const rateScore = Math.max(0, Math.min(100, Math.round((rate - 2) / 3.5 * 100)));
      components.push({
        id: 'short_rate', label: '3-Month Treasury Rate',
        rawValue: rate, score: rateScore, weight: 0.20, missing: false,
      });
      totalWeight += 0.20;
      weightedScore += rateScore * 0.20;
    }
  } catch { /* skip */ }

  if (components.length === 0) return null;

  const composite = totalWeight > 0 ? Math.round(weightedScore / totalWeight) : 0;
  const label =
    composite >= 80 ? 'EXTREME STRESS'
    : composite >= 60 ? 'HIGH STRESS'
    : composite >= 40 ? 'ELEVATED'
    : composite >= 20 ? 'MODERATE'
    : 'LOW STRESS';

  return {
    compositeScore: composite,
    label,
    components,
    seededAt: new Date().toISOString(),
    unavailable: false,
  };
}

export async function getEconomicStress(
  _ctx: ServerContext,
  _req: GetEconomicStressRequest,
): Promise<GetEconomicStressResponse> {
  // 1. Railway seed cache
  try {
    const raw = await getCachedJson(SEED_CACHE_KEY, true) as Record<string, unknown> | null;
    if (raw && !raw.unavailable) {
      const components = (Array.isArray(raw.components) ? raw.components : []).map(
        (c: Record<string, unknown>): EconomicStressComponent => {
          const isMissing = c.missing === true || c.rawValue === null || c.rawValue === undefined;
          return {
            id: String(c.id ?? ''),
            label: String(c.label ?? ''),
            rawValue: isMissing ? 0 : Number(c.rawValue),
            score: Number(c.score ?? 0),
            weight: Number(c.weight ?? 0),
            missing: isMissing,
          };
        },
      );
      return { compositeScore: Number(raw.compositeScore ?? 0), label: String(raw.label ?? ''), components, seededAt: String(raw.seededAt ?? ''), unavailable: false };
    }
  } catch { /* fall through */ }

  // 2. Live cache
  try {
    const live = await getCachedJson(LIVE_CACHE_KEY, true) as GetEconomicStressResponse | null;
    if (live && !live.unavailable) return live;
  } catch { /* fall through */ }

  // 3. Compute from free APIs
  console.log('[economic-stress] Computing from yield curve + Fear & Greed...');
  const computed = await computeLiveStress();
  if (computed) {
    void setCachedJson(LIVE_CACHE_KEY, computed, LIVE_CACHE_TTL, true);
    return computed;
  }

  return buildFallbackResult();
}
