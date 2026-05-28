/**
 * RPC: listHackernewsItems -- reads seeded HN data from Railway seed cache.
 * Self-hosted fallback: fetches directly from HN Firebase API (free, no key needed).
 */

import type {
  ServerContext,
  ListHackernewsItemsRequest,
  ListHackernewsItemsResponse,
  HackernewsItem,
} from '../../../../src/generated/server/worldmonitor/research/v1/service_server';

import { clampInt } from '../../../_shared/constants';
import { getCachedJson, setCachedJson } from '../../../_shared/redis';

const SEED_KEY_PREFIX = 'research:hackernews:v1';
const LIVE_CACHE_KEY_PREFIX = 'research:hackernews-live:v1';
const LIVE_CACHE_TTL = 1800; // 30 min
const ALLOWED_HN_FEEDS = new Set(['top', 'new', 'best', 'ask', 'show', 'job']);
const HN_BASE = 'https://hacker-news.firebaseio.com/v0';

async function fetchHnDirect(feedType: string, limit: number): Promise<HackernewsItem[]> {
  try {
    const storyResp = await fetch(`${HN_BASE}/${feedType}stories.json`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!storyResp.ok) return [];
    const ids = (await storyResp.json() as number[]).slice(0, limit);
    if (!ids.length) return [];

    const items = await Promise.allSettled(
      ids.map(id =>
        fetch(`${HN_BASE}/item/${id}.json`, { signal: AbortSignal.timeout(4000) })
          .then(r => r.ok ? r.json() : null) as Promise<{
            id: number; title: string; url?: string; score?: number; descendants?: number;
            by?: string; time?: number; type?: string;
          } | null>
      ),
    );

    const result: HackernewsItem[] = [];
    for (const r of items) {
      if (r.status !== 'fulfilled' || !r.value?.title) continue;
      const item = r.value;
      result.push({
        id: item.id,
        title: item.title,
        url: item.url ?? `https://news.ycombinator.com/item?id=${item.id}`,
        score: item.score ?? 0,
        commentCount: item.descendants ?? 0,
        by: item.by ?? '',
        submittedAt: (item.time ?? 0) * 1000,
      });
    }
    return result;
  } catch {
    return [];
  }
}

export async function listHackernewsItems(
  _ctx: ServerContext,
  req: ListHackernewsItemsRequest,
): Promise<ListHackernewsItemsResponse> {
  const feedType = ALLOWED_HN_FEEDS.has(req.feedType) ? req.feedType : 'top';
  const pageSize = clampInt(req.pageSize, 30, 1, 100);

  // 1. Railway seed cache
  try {
    const seedKey = `${SEED_KEY_PREFIX}:${feedType}:30`;
    const result = await getCachedJson(seedKey, true) as ListHackernewsItemsResponse | null;
    if (result?.items?.length) return { items: result.items.slice(0, pageSize), pagination: undefined };
  } catch { /* fall through */ }

  // 2. Live cache
  const liveKey = `${LIVE_CACHE_KEY_PREFIX}:${feedType}`;
  try {
    const live = await getCachedJson(liveKey, true) as ListHackernewsItemsResponse | null;
    if (live?.items?.length) return { items: live.items.slice(0, pageSize), pagination: undefined };
  } catch { /* fall through */ }

  // 3. Direct HN Firebase API
  console.log('[hackernews] Fetching directly from HN Firebase for feed', feedType);
  const items = await fetchHnDirect(feedType, Math.min(pageSize + 5, 30));
  if (items.length > 0) {
    const response: ListHackernewsItemsResponse = { items, pagination: undefined };
    void setCachedJson(liveKey, response, LIVE_CACHE_TTL, true);
    return { items: items.slice(0, pageSize), pagination: undefined };
  }

  return { items: [], pagination: undefined };
}
