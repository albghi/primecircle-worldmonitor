/**
 * ListEarthquakes RPC -- reads seeded earthquake data from Railway seed cache.
 * Self-hosted fallback: fetches from USGS GeoJSON feed (free, no key needed).
 */

import type {
  SeismologyServiceHandler,
  ServerContext,
  ListEarthquakesRequest,
  ListEarthquakesResponse,
} from '../../../../src/generated/server/worldmonitor/seismology/v1/service_server';

import { getCachedJson, setCachedJson } from '../../../_shared/redis';

const SEED_CACHE_KEY = 'seismology:earthquakes:v1';
const LIVE_CACHE_KEY = 'seismology:earthquakes-live:v1';
const LIVE_CACHE_TTL = 900; // 15 min

type EarthquakeCache = { earthquakes: ListEarthquakesResponse['earthquakes'] };

type UsgsFeature = {
  id: string;
  properties: {
    place: string;
    mag: number;
    time: number;
    url: string;
  };
  geometry: {
    coordinates: [number, number, number]; // [lon, lat, depth_km]
  };
};

async function fetchUsgsEarthquakes(): Promise<ListEarthquakesResponse['earthquakes']> {
  try {
    // USGS past 7 days, M2.5+ earthquakes
    const url = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson';
    const resp = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!resp.ok) return [];
    const data = await resp.json() as { features?: UsgsFeature[] };
    const features = data.features ?? [];

    return features
      .filter(f => f.properties?.mag != null && f.geometry?.coordinates)
      .map(f => ({
        id: f.id,
        place: f.properties.place ?? '',
        magnitude: f.properties.mag ?? 0,
        depthKm: f.geometry.coordinates[2] ?? 0,
        location: {
          latitude: f.geometry.coordinates[1] ?? 0,
          longitude: f.geometry.coordinates[0] ?? 0,
        },
        occurredAt: f.properties.time ?? 0,
        sourceUrl: f.properties.url ?? `https://earthquake.usgs.gov/earthquakes/eventpage/${f.id}`,
      }));
  } catch {
    return [];
  }
}

export const listEarthquakes: SeismologyServiceHandler['listEarthquakes'] = async (
  _ctx: ServerContext,
  req: ListEarthquakesRequest,
): Promise<ListEarthquakesResponse> => {
  const pageSize = req.pageSize || 500;

  // 1. Railway seed cache
  try {
    const seedData = await getCachedJson(SEED_CACHE_KEY, true) as EarthquakeCache | null;
    const earthquakes = seedData?.earthquakes ?? [];
    if (earthquakes.length > 0) return { earthquakes: earthquakes.slice(0, pageSize), pagination: undefined };
  } catch { /* fall through */ }

  // 2. Live cache
  try {
    const live = await getCachedJson(LIVE_CACHE_KEY, true) as EarthquakeCache | null;
    const earthquakes = live?.earthquakes ?? [];
    if (earthquakes.length > 0) return { earthquakes: earthquakes.slice(0, pageSize), pagination: undefined };
  } catch { /* fall through */ }

  // 3. Direct USGS feed
  console.log('[earthquakes] Fetching from USGS GeoJSON feed...');
  const earthquakes = await fetchUsgsEarthquakes();
  if (earthquakes.length > 0) {
    void setCachedJson(LIVE_CACHE_KEY, { earthquakes }, LIVE_CACHE_TTL, true);
    return { earthquakes: earthquakes.slice(0, pageSize), pagination: undefined };
  }

  return { earthquakes: [], pagination: undefined };
};
