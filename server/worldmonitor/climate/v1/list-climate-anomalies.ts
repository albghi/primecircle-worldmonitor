/**
 * ListClimateAnomalies RPC -- reads seeded climate data from Railway seed cache.
 * Self-hosted fallback: fetches 7-day temperature anomalies from Open-Meteo (free, no key).
 */

import type {
  ClimateServiceHandler,
  ServerContext,
  ListClimateAnomaliesRequest,
  ListClimateAnomaliesResponse,
  ClimateAnomaly,
} from '../../../../src/generated/server/worldmonitor/climate/v1/service_server';

import { getCachedJson, setCachedJson } from '../../../_shared/redis';
import { CLIMATE_ANOMALIES_KEY } from '../../../_shared/cache-keys';

const LIVE_CACHE_KEY = 'climate:anomalies-live:v1';
const LIVE_CACHE_TTL = 3600; // 1 hour

// Global monitoring zones: { zone, lat, lon, monthlyTempNorm [Jan-Dec °C], monthlyPrecipNorm [Jan-Dec mm] }
const ZONES: Array<{
  zone: string;
  lat: number;
  lon: number;
  tempNorm: number[]; // 12-month normal temperature (°C)
  precipNorm: number[]; // 12-month normal precip (mm/month)
}> = [
  {
    zone: 'Arctic Basin', lat: 80, lon: 0,
    tempNorm: [-18, -20, -17, -10, -2, 3, 5, 4, -1, -8, -14, -17],
    precipNorm: [15, 12, 14, 17, 20, 24, 27, 28, 22, 20, 18, 15],
  },
  {
    zone: 'Amazon Basin', lat: -3, lon: -60,
    tempNorm: [27, 27, 27, 27, 27, 27, 27, 27, 28, 28, 28, 27],
    precipNorm: [280, 285, 290, 270, 200, 120, 85, 75, 120, 175, 225, 265],
  },
  {
    zone: 'Sahel', lat: 15, lon: 15,
    tempNorm: [20, 23, 27, 31, 34, 32, 29, 28, 29, 28, 23, 20],
    precipNorm: [0, 0, 2, 6, 18, 60, 120, 135, 80, 22, 3, 0],
  },
  {
    zone: 'Western Europe', lat: 48, lon: 2,
    tempNorm: [3, 4, 8, 12, 16, 19, 21, 21, 17, 12, 7, 4],
    precipNorm: [50, 45, 50, 52, 57, 55, 50, 52, 58, 62, 58, 55],
  },
  {
    zone: 'US Great Plains', lat: 40, lon: -95,
    tempNorm: [-1, 2, 8, 15, 20, 25, 28, 27, 22, 15, 7, 1],
    precipNorm: [22, 22, 38, 58, 80, 85, 72, 68, 52, 42, 30, 20],
  },
  {
    zone: 'Southeast Asia', lat: 10, lon: 104,
    tempNorm: [26, 27, 28, 29, 28, 27, 27, 27, 27, 27, 26, 26],
    precipNorm: [170, 120, 160, 200, 240, 200, 195, 215, 230, 255, 205, 185],
  },
  {
    zone: 'Eastern Australia', lat: -33, lon: 151,
    tempNorm: [23, 22, 20, 17, 13, 10, 9, 11, 14, 17, 20, 22],
    precipNorm: [72, 67, 68, 65, 62, 72, 82, 80, 68, 72, 78, 74],
  },
  {
    zone: 'Indian Ocean Region', lat: -15, lon: 70,
    tempNorm: [28, 28, 28, 28, 27, 26, 25, 25, 26, 27, 28, 28],
    precipNorm: [210, 195, 200, 180, 150, 95, 75, 80, 120, 170, 195, 215],
  },
];

interface OpenMeteoDaily {
  time: string[];
  temperature_2m_mean: (number | null)[];
  precipitation_sum: (number | null)[];
}

async function fetchOpenMeteoZone(
  lat: number,
  lon: number,
  monthIdx: number,
  tempNorm: number[],
  precipNorm: number[],
): Promise<{ tempDelta: number; precipDelta: number } | null> {
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_mean,precipitation_sum&timezone=UTC&past_days=7&forecast_days=0`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!resp.ok) return null;
    const data = await resp.json() as { daily?: OpenMeteoDaily };
    const daily = data?.daily;
    if (!daily?.temperature_2m_mean?.length) return null;

    const temps = daily.temperature_2m_mean.filter((v): v is number => v != null);
    const precips = daily.precipitation_sum.filter((v): v is number => v != null);

    if (!temps.length) return null;

    const meanTemp = temps.reduce((s, v) => s + v, 0) / temps.length;
    const totalPrecip = precips.reduce((s, v) => s + v, 0);

    const normalTemp = tempNorm[monthIdx] ?? 15;
    const normalPrecip = (precipNorm[monthIdx] ?? 50) / 4; // weekly estimate (month / 4)

    return {
      tempDelta: Math.round((meanTemp - normalTemp) * 10) / 10,
      precipDelta: Math.round((totalPrecip - normalPrecip) * 10) / 10,
    };
  } catch {
    return null;
  }
}

function classifyAnomaly(
  tempDelta: number,
  precipDelta: number,
): { severity: ClimateAnomaly['severity']; type: ClimateAnomaly['type'] } {
  const absTempDelta = Math.abs(tempDelta);
  const severity: ClimateAnomaly['severity'] =
    absTempDelta >= 4 ? 'ANOMALY_SEVERITY_EXTREME'
    : absTempDelta >= 1.5 ? 'ANOMALY_SEVERITY_MODERATE'
    : 'ANOMALY_SEVERITY_NORMAL';

  let type: ClimateAnomaly['type'];
  if (tempDelta > 0 && precipDelta < -5) type = 'ANOMALY_TYPE_DRY';
  else if (tempDelta < 0 && precipDelta > 5) type = 'ANOMALY_TYPE_WET';
  else if (tempDelta > 0) type = 'ANOMALY_TYPE_WARM';
  else if (tempDelta < 0) type = 'ANOMALY_TYPE_COLD';
  else if (precipDelta > 5) type = 'ANOMALY_TYPE_WET';
  else if (precipDelta < -5) type = 'ANOMALY_TYPE_DRY';
  else type = 'ANOMALY_TYPE_MIXED';

  return { severity, type };
}

async function fetchLiveAnomalies(): Promise<ClimateAnomaly[]> {
  const monthIdx = new Date().getMonth(); // 0-11
  const period = new Date().toISOString().slice(0, 7); // "YYYY-MM"

  const settled = await Promise.allSettled(
    ZONES.map(z => fetchOpenMeteoZone(z.lat, z.lon, monthIdx, z.tempNorm, z.precipNorm)),
  );

  const anomalies: ClimateAnomaly[] = [];
  for (let i = 0; i < ZONES.length; i++) {
    const result = settled[i];
    if (result?.status !== 'fulfilled' || !result.value) continue;
    const { tempDelta, precipDelta } = result.value;
    const { severity, type } = classifyAnomaly(tempDelta, precipDelta);
    const z = ZONES[i]!;
    anomalies.push({
      zone: z.zone,
      location: { latitude: z.lat, longitude: z.lon },
      tempDelta,
      precipDelta,
      severity,
      type,
      period,
    });
  }
  return anomalies;
}

export const listClimateAnomalies: ClimateServiceHandler['listClimateAnomalies'] = async (
  _ctx: ServerContext,
  _req: ListClimateAnomaliesRequest,
): Promise<ListClimateAnomaliesResponse> => {
  // 1. Railway seed cache
  try {
    const result = await getCachedJson(CLIMATE_ANOMALIES_KEY, true) as ListClimateAnomaliesResponse | null;
    if (result?.anomalies?.length) return { anomalies: result.anomalies, pagination: undefined };
  } catch { /* fall through */ }

  // 2. Live cache (from previous Open-Meteo fetch)
  try {
    const live = await getCachedJson(LIVE_CACHE_KEY, true) as ListClimateAnomaliesResponse | null;
    if (live?.anomalies?.length) return { anomalies: live.anomalies, pagination: undefined };
  } catch { /* fall through */ }

  // 3. Fetch live from Open-Meteo (free, no key needed)
  console.log('[climate-anomalies] Fetching from Open-Meteo for', ZONES.length, 'zones...');
  const anomalies = await fetchLiveAnomalies();
  if (anomalies.length > 0) {
    const response: ListClimateAnomaliesResponse = { anomalies, pagination: undefined };
    void setCachedJson(LIVE_CACHE_KEY, response, LIVE_CACHE_TTL, true);
    return response;
  }

  return { anomalies: [], pagination: undefined };
};
