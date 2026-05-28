/**
 * ListNaturalEvents RPC -- reads seeded natural disaster data from Railway seed cache.
 * Self-hosted fallback: fetches from NASA EONET API (free, no key needed).
 */

import type {
  NaturalServiceHandler,
  ServerContext,
  ListNaturalEventsRequest,
  ListNaturalEventsResponse,
} from '../../../../src/generated/server/worldmonitor/natural/v1/service_server';

import { getCachedJson, setCachedJson } from '../../../_shared/redis';

const SEED_CACHE_KEY = 'natural:events:v1';
const LIVE_CACHE_KEY = 'natural:events-live:v1';
const LIVE_CACHE_TTL = 1800; // 30 min

interface EonetGeometry {
  date: string;
  type: string;
  coordinates: number[] | number[][];
}

interface EonetEvent {
  id: string;
  title: string;
  description?: string | null;
  categories: Array<{ id: string; title: string }>;
  sources: Array<{ id: string; url: string }>;
  geometry: EonetGeometry[];
  closed?: string | null;
}

async function fetchEonetEvents(): Promise<ListNaturalEventsResponse['events']> {
  try {
    // Fetch both open and recent closed events
    const [openResp, allResp] = await Promise.allSettled([
      fetch('https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=100', {
        signal: AbortSignal.timeout(10000),
      }),
      fetch('https://eonet.gsfc.nasa.gov/api/v3/events?status=all&days=30&limit=100&bbox=-180,-90,180,90', {
        signal: AbortSignal.timeout(10000),
      }),
    ]);

    const allEvents: EonetEvent[] = [];
    const seenIds = new Set<string>();

    for (const r of [openResp, allResp]) {
      if (r.status !== 'fulfilled' || !r.value.ok) continue;
      const data = await r.value.json() as { events?: EonetEvent[] };
      for (const ev of (data.events ?? [])) {
        if (!seenIds.has(ev.id)) {
          seenIds.add(ev.id);
          allEvents.push(ev);
        }
      }
    }

    return allEvents.map(ev => {
      const cat = ev.categories[0] ?? { id: 'severeStorms', title: 'Severe Storms' };
      const geom = ev.geometry[ev.geometry.length - 1]; // most recent geometry
      let lat = 0;
      let lon = 0;
      if (geom?.type === 'Point' && Array.isArray(geom.coordinates)) {
        lon = (geom.coordinates[0] as number) ?? 0;
        lat = (geom.coordinates[1] as number) ?? 0;
      } else if (geom?.type === 'Polygon' && Array.isArray(geom.coordinates)) {
        // Use centroid of first ring
        const ring = geom.coordinates[0] as number[][];
        if (Array.isArray(ring)) {
          lon = ring.reduce((s, c) => s + (c[0] ?? 0), 0) / ring.length;
          lat = ring.reduce((s, c) => s + (c[1] ?? 0), 0) / ring.length;
        }
      }

      const sourceUrl = ev.sources[0]?.url ?? `https://eonet.gsfc.nasa.gov/api/v3/events/${ev.id}`;
      const date = geom?.date ? Date.parse(geom.date) : 0;

      return {
        id: ev.id,
        title: ev.title,
        description: ev.description ?? '',
        category: cat.id,
        categoryTitle: cat.title,
        lat,
        lon,
        date,
        magnitude: 0,
        magnitudeUnit: '',
        sourceUrl,
        sourceName: 'EONET',
        closed: !!ev.closed,
      };
    });
  } catch {
    return [];
  }
}

export const listNaturalEvents: NaturalServiceHandler['listNaturalEvents'] = async (
  _ctx: ServerContext,
  _req: ListNaturalEventsRequest,
): Promise<ListNaturalEventsResponse> => {
  // 1. Railway seed cache
  try {
    const result = await getCachedJson(SEED_CACHE_KEY, true) as { events: ListNaturalEventsResponse['events'] } | null;
    if (result?.events?.length) return { events: result.events };
  } catch { /* fall through */ }

  // 2. Live cache
  try {
    const live = await getCachedJson(LIVE_CACHE_KEY, true) as { events: ListNaturalEventsResponse['events'] } | null;
    if (live?.events?.length) return { events: live.events };
  } catch { /* fall through */ }

  // 3. NASA EONET direct fetch
  console.log('[natural-events] Fetching from NASA EONET...');
  const events = await fetchEonetEvents();
  if (events.length > 0) {
    void setCachedJson(LIVE_CACHE_KEY, { events }, LIVE_CACHE_TTL, true);
    return { events };
  }

  return { events: [] };
};
