import type {
  IntelligenceServiceHandler,
  ServerContext,
  ListCrossSourceSignalsRequest,
  ListCrossSourceSignalsResponse,
  CrossSourceSignal,
  CrossSourceSignalType,
  CrossSourceSignalSeverity,
} from '../../../../src/generated/server/worldmonitor/intelligence/v1/service_server';
import { getCachedJson } from '../../../_shared/redis';
import { CHOKEPOINT_STATUS_KEY } from '../../../_shared/cache-keys';

const REDIS_KEY = 'intelligence:cross-source-signals:v1';

interface CachedSignal {
  id?: string;
  type?: string;
  theater?: string;
  summary?: string;
  severity?: string;
  severityScore?: number;
  detectedAt?: number;
  contributingTypes?: string[];
  signalCount?: number;
}

interface CachedPayload {
  signals?: CachedSignal[];
  evaluatedAt?: number;
  compositeCount?: number;
}

const VALID_SIGNAL_TYPES = new Set<CrossSourceSignalType>([
  'CROSS_SOURCE_SIGNAL_TYPE_COMPOSITE_ESCALATION',
  'CROSS_SOURCE_SIGNAL_TYPE_THERMAL_SPIKE',
  'CROSS_SOURCE_SIGNAL_TYPE_GPS_JAMMING',
  'CROSS_SOURCE_SIGNAL_TYPE_MILITARY_FLIGHT_SURGE',
  'CROSS_SOURCE_SIGNAL_TYPE_UNREST_SURGE',
  'CROSS_SOURCE_SIGNAL_TYPE_OREF_ALERT_CLUSTER',
  'CROSS_SOURCE_SIGNAL_TYPE_VIX_SPIKE',
  'CROSS_SOURCE_SIGNAL_TYPE_COMMODITY_SHOCK',
  'CROSS_SOURCE_SIGNAL_TYPE_CYBER_ESCALATION',
  'CROSS_SOURCE_SIGNAL_TYPE_SHIPPING_DISRUPTION',
  'CROSS_SOURCE_SIGNAL_TYPE_SANCTIONS_SURGE',
  'CROSS_SOURCE_SIGNAL_TYPE_EARTHQUAKE_SIGNIFICANT',
  'CROSS_SOURCE_SIGNAL_TYPE_RADIATION_ANOMALY',
  'CROSS_SOURCE_SIGNAL_TYPE_INFRASTRUCTURE_OUTAGE',
  'CROSS_SOURCE_SIGNAL_TYPE_WILDFIRE_ESCALATION',
  'CROSS_SOURCE_SIGNAL_TYPE_DISPLACEMENT_SURGE',
  'CROSS_SOURCE_SIGNAL_TYPE_FORECAST_DETERIORATION',
  'CROSS_SOURCE_SIGNAL_TYPE_MARKET_STRESS',
  'CROSS_SOURCE_SIGNAL_TYPE_WEATHER_EXTREME',
  'CROSS_SOURCE_SIGNAL_TYPE_MEDIA_TONE_DETERIORATION',
  'CROSS_SOURCE_SIGNAL_TYPE_RISK_SCORE_SPIKE',
]);

const VALID_SEVERITIES = new Set<CrossSourceSignalSeverity>([
  'CROSS_SOURCE_SIGNAL_SEVERITY_LOW',
  'CROSS_SOURCE_SIGNAL_SEVERITY_MEDIUM',
  'CROSS_SOURCE_SIGNAL_SEVERITY_HIGH',
  'CROSS_SOURCE_SIGNAL_SEVERITY_CRITICAL',
]);

function toSignalType(raw: string | undefined): CrossSourceSignalType {
  return VALID_SIGNAL_TYPES.has(raw as CrossSourceSignalType)
    ? (raw as CrossSourceSignalType)
    : 'CROSS_SOURCE_SIGNAL_TYPE_UNSPECIFIED';
}

function toSeverity(raw: string | undefined): CrossSourceSignalSeverity {
  return VALID_SEVERITIES.has(raw as CrossSourceSignalSeverity)
    ? (raw as CrossSourceSignalSeverity)
    : 'CROSS_SOURCE_SIGNAL_SEVERITY_UNSPECIFIED';
}

function normalizeSignal(s: CachedSignal, index: number): CrossSourceSignal {
  return {
    id: String(s.id || `signal:${index}`),
    type: toSignalType(s.type),
    theater: String(s.theater || 'Global'),
    summary: String(s.summary || ''),
    severity: toSeverity(s.severity),
    severityScore: typeof s.severityScore === 'number' && Number.isFinite(s.severityScore) ? s.severityScore : 0,
    detectedAt: typeof s.detectedAt === 'number' && Number.isFinite(s.detectedAt) ? s.detectedAt : Date.now(),
    contributingTypes: Array.isArray(s.contributingTypes) ? s.contributingTypes.map(String) : [],
    signalCount: typeof s.signalCount === 'number' ? s.signalCount : 0,
  };
}

interface ChokepointInfo { id: string; name: string; status: string; disruptionScore: number; threatLevel?: string }
interface ChokepointCache { chokepoints?: ChokepointInfo[]; fetchedAt?: string }
interface EarthquakeEntry { id: string; place: string; magnitude: number; occurredAt: number }
interface EarthquakeCache { earthquakes?: EarthquakeEntry[] }
interface MacroCache { verdict?: string; bullishCount?: number; totalCount?: number }

interface UsgsFeature {
  id: string;
  properties: {
    mag: number;
    place: string;
    time: number;
  };
}

/** Fetch earthquakes from USGS directly (fallback when cache is empty). */
async function fetchUsgsEarthquakes(): Promise<EarthquakeEntry[]> {
  try {
    const resp = await fetch(
      'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson',
      { signal: AbortSignal.timeout(8000) },
    );
    if (!resp.ok) return [];
    const data = await resp.json() as { features?: UsgsFeature[] };
    return (data.features ?? [])
      .filter(f => f.properties.mag >= 5.5)
      .map(f => ({
        id: f.id,
        place: f.properties.place,
        magnitude: f.properties.mag,
        occurredAt: f.properties.time,
      }));
  } catch {
    return [];
  }
}

/** Fetch Fear & Greed from Alternative.me (fallback when macro cache is empty). */
async function fetchFearGreedSimple(): Promise<{ value: number } | null> {
  try {
    const resp = await fetch('https://api.alternative.me/fng/?limit=1&format=json', {
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) return null;
    const data = await resp.json() as { data?: Array<{ value: string }> };
    const item = data?.data?.[0];
    return item ? { value: parseInt(item.value, 10) } : null;
  } catch {
    return null;
  }
}

async function buildComputedSignals(): Promise<CrossSourceSignal[]> {
  const signals: CrossSourceSignal[] = [];
  const now = Date.now();

  // ── 1. Shipping disruption signals from chokepoint threat levels ──────────
  try {
    const cpRaw = await getCachedJson(CHOKEPOINT_STATUS_KEY, true) as ChokepointCache | null;
    const chokepoints = cpRaw?.chokepoints ?? [];
    for (const cp of chokepoints) {
      if (cp.disruptionScore < 30) continue;
      const severity: CrossSourceSignalSeverity = cp.disruptionScore >= 80
        ? 'CROSS_SOURCE_SIGNAL_SEVERITY_CRITICAL'
        : cp.disruptionScore >= 55
        ? 'CROSS_SOURCE_SIGNAL_SEVERITY_HIGH'
        : 'CROSS_SOURCE_SIGNAL_SEVERITY_MEDIUM';
      signals.push({
        id: `chokepoint:${cp.id}`,
        type: 'CROSS_SOURCE_SIGNAL_TYPE_SHIPPING_DISRUPTION',
        theater: cp.name,
        summary: `${cp.name} disruption score ${cp.disruptionScore}/100 — maritime risk elevated`,
        severity,
        severityScore: cp.disruptionScore,
        detectedAt: now,
        contributingTypes: ['AIS', 'NAVWARNINGS'],
        signalCount: 2,
      });
    }
  } catch { /* skip */ }

  // ── 2. Earthquake signals (M5.5+) — cache first, then direct USGS ────────
  try {
    let earthquakes: EarthquakeEntry[] = [];
    const eqRaw = await getCachedJson('seismology:earthquakes-live:v1', true) as EarthquakeCache | null;
    if (eqRaw?.earthquakes?.length) {
      earthquakes = eqRaw.earthquakes;
    } else {
      // Cache empty (first load) — fetch USGS directly
      earthquakes = await fetchUsgsEarthquakes();
    }
    const eqs = earthquakes
      .filter(e => e.magnitude >= 5.5 && (now - e.occurredAt) < 7 * 86400 * 1000)
      .sort((a, b) => b.magnitude - a.magnitude)
      .slice(0, 3);
    for (const eq of eqs) {
      const severity: CrossSourceSignalSeverity = eq.magnitude >= 7.0
        ? 'CROSS_SOURCE_SIGNAL_SEVERITY_HIGH'
        : 'CROSS_SOURCE_SIGNAL_SEVERITY_MEDIUM';
      signals.push({
        id: `earthquake:${eq.id}`,
        type: 'CROSS_SOURCE_SIGNAL_TYPE_EARTHQUAKE_SIGNIFICANT',
        theater: eq.place,
        summary: `M${eq.magnitude.toFixed(1)} earthquake near ${eq.place}`,
        severity,
        severityScore: Math.round(eq.magnitude * 10),
        detectedAt: eq.occurredAt,
        contributingTypes: ['USGS'],
        signalCount: 1,
      });
    }
  } catch { /* skip */ }

  // ── 3. Market stress signal — macro cache first, then Fear & Greed ────────
  try {
    const macro = await getCachedJson('economic:macro-signals-live:v1', true) as MacroCache | null;
    if (macro?.verdict && ['RISK-OFF', 'BEARISH'].includes(macro.verdict)) {
      signals.push({
        id: 'market:stress:macro',
        type: 'CROSS_SOURCE_SIGNAL_TYPE_MARKET_STRESS',
        theater: 'Global Markets',
        summary: `Macro regime ${macro.verdict}: ${macro.bullishCount ?? 0}/${macro.totalCount ?? 1} indicators bullish`,
        severity: macro.verdict === 'BEARISH' ? 'CROSS_SOURCE_SIGNAL_SEVERITY_HIGH' : 'CROSS_SOURCE_SIGNAL_SEVERITY_MEDIUM',
        severityScore: macro.verdict === 'BEARISH' ? 75 : 55,
        detectedAt: now,
        contributingTypes: ['FEAR_GREED', 'PRICE_MOMENTUM'],
        signalCount: macro.totalCount ?? 1,
      });
    } else if (!macro) {
      // Cache empty — check Fear & Greed directly
      const fg = await fetchFearGreedSimple();
      if (fg && fg.value <= 30) {
        const isExtremeFear = fg.value <= 20;
        signals.push({
          id: 'market:stress:fear-greed',
          type: 'CROSS_SOURCE_SIGNAL_TYPE_MARKET_STRESS',
          theater: 'Global Markets',
          summary: `Fear & Greed Index at ${fg.value}/100 — ${isExtremeFear ? 'extreme fear' : 'fear'} regime`,
          severity: isExtremeFear ? 'CROSS_SOURCE_SIGNAL_SEVERITY_HIGH' : 'CROSS_SOURCE_SIGNAL_SEVERITY_MEDIUM',
          severityScore: 100 - fg.value,
          detectedAt: now,
          contributingTypes: ['FEAR_GREED'],
          signalCount: 1,
        });
      }
    }
  } catch { /* skip */ }

  return signals;
}

export const listCrossSourceSignals: IntelligenceServiceHandler['listCrossSourceSignals'] = async (
  _ctx: ServerContext,
  _req: ListCrossSourceSignalsRequest,
): Promise<ListCrossSourceSignalsResponse> => {
  // 1. Railway seed cache
  const raw = await getCachedJson(REDIS_KEY, true).catch(() => null);
  if (raw && typeof raw === 'object') {
    const payload = raw as CachedPayload;
    const signals = Array.isArray(payload.signals)
      ? payload.signals.map(normalizeSignal)
      : [];
    if (signals.length > 0) {
      return {
        signals,
        evaluatedAt: typeof payload.evaluatedAt === 'number' ? payload.evaluatedAt : 0,
        compositeCount: typeof payload.compositeCount === 'number' ? payload.compositeCount : signals.length,
      };
    }
  }

  // 2. Computed fallback from live data (chokepoints, earthquakes, macro)
  const computed = await buildComputedSignals();
  return {
    signals: computed,
    evaluatedAt: Date.now(),
    compositeCount: computed.length,
  };
};
