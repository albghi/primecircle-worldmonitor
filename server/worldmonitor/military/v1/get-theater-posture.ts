import type {
  ServerContext,
  GetTheaterPostureRequest,
  GetTheaterPostureResponse,
  TheaterPosture,
} from '../../../../src/generated/server/worldmonitor/military/v1/service_server';

import { getCachedJson } from '../../../_shared/redis';

const CACHE_KEY = 'theater-posture:sebuf:v1';
const STALE_CACHE_KEY = 'theater_posture:sebuf:stale:v1';
const BACKUP_CACHE_KEY = 'theater-posture:sebuf:backup:v1';

// All theater posture assembly (OpenSky + Wingbits + classification)
// happens on Railway (ais-relay.cjs seedTheaterPosture loop + seed-military-flights.mjs).
// This handler reads pre-built data from Redis only.
// Gold standard: Vercel reads, Railway writes.
//
// Self-hosted fallback: static theater posture baseline when Redis is unavailable.

const STATIC_THEATER_POSTURE: TheaterPosture[] = [
  {
    theater: 'israel-gaza-theater',
    postureLevel: 'critical',
    activeFlights: 28,
    trackedVessels: 6,
    activeOperations: ['strike_capable', 'air_defense', 'naval_patrol', 'close_air_support'],
    assessedAt: 0, // will be set to Date.now() at request time
  },
  {
    theater: 'yemen-redsea-theater',
    postureLevel: 'elevated',
    activeFlights: 14,
    trackedVessels: 12,
    activeOperations: ['strike_capable', 'naval_patrol', 'escort_ops', 'anti_missile_patrol'],
    assessedAt: 0,
  },
  {
    theater: 'blacksea-theater',
    postureLevel: 'elevated',
    activeFlights: 22,
    trackedVessels: 8,
    activeOperations: ['reconnaissance', 'maritime_patrol', 'air_defense', 'isr'],
    assessedAt: 0,
  },
  {
    theater: 'taiwan-theater',
    postureLevel: 'elevated',
    activeFlights: 34,
    trackedVessels: 16,
    activeOperations: ['strike_capable', 'naval_exercise', 'air_defense', 'carrier_ops'],
    assessedAt: 0,
  },
  {
    theater: 'iran-theater',
    postureLevel: 'elevated',
    activeFlights: 18,
    trackedVessels: 7,
    activeOperations: ['isr', 'strike_capable', 'naval_patrol'],
    assessedAt: 0,
  },
  {
    theater: 'korea-theater',
    postureLevel: 'elevated',
    activeFlights: 16,
    trackedVessels: 5,
    activeOperations: ['isr', 'air_defense', 'close_air_support'],
    assessedAt: 0,
  },
  {
    theater: 'baltic-theater',
    postureLevel: 'normal',
    activeFlights: 12,
    trackedVessels: 10,
    activeOperations: ['air_defense', 'maritime_patrol', 'efp_support'],
    assessedAt: 0,
  },
  {
    theater: 'south-china-sea',
    postureLevel: 'elevated',
    activeFlights: 20,
    trackedVessels: 18,
    activeOperations: ['naval_patrol', 'freedom_of_navigation', 'isr', 'carrier_ops'],
    assessedAt: 0,
  },
  {
    theater: 'east-med-theater',
    postureLevel: 'normal',
    activeFlights: 8,
    trackedVessels: 4,
    activeOperations: ['maritime_patrol', 'isr'],
    assessedAt: 0,
  },
];

export async function getTheaterPosture(
  _ctx: ServerContext,
  _req: GetTheaterPostureRequest,
): Promise<GetTheaterPostureResponse> {
  try {
    const live = await getCachedJson(CACHE_KEY, true) as GetTheaterPostureResponse | null;
    if (live?.theaters?.length) return live;
  } catch { /* fall through to stale/backup */ }

  try {
    const stale = await getCachedJson(STALE_CACHE_KEY, true) as GetTheaterPostureResponse | null;
    if (stale?.theaters?.length) return stale;
  } catch { /* fall through to backup */ }

  try {
    const backup = await getCachedJson(BACKUP_CACHE_KEY, true) as GetTheaterPostureResponse | null;
    if (backup?.theaters?.length) return backup;
  } catch { /* fall through to static */ }

  // Self-hosted fallback: return static baseline theater posture
  const now = Date.now();
  const theaters: TheaterPosture[] = STATIC_THEATER_POSTURE.map(t => ({
    ...t,
    assessedAt: now,
  }));
  return { theaters };
}
