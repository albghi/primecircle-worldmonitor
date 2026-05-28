/**
 * RPC: listArxivPapers -- reads seeded arXiv data from Railway seed cache.
 * Self-hosted fallback: fetches directly from arXiv API (free, no key needed).
 */

import type {
  ServerContext,
  ListArxivPapersRequest,
  ListArxivPapersResponse,
  ArxivPaper,
} from '../../../../src/generated/server/worldmonitor/research/v1/service_server';

import { clampInt } from '../../../_shared/constants';
import { getCachedJson, setCachedJson } from '../../../_shared/redis';

const SEED_KEY_PREFIX = 'research:arxiv:v1';
const LIVE_CACHE_KEY_PREFIX = 'research:arxiv-live:v1';
const LIVE_CACHE_TTL = 3600; // 1 hour

async function fetchArxivDirect(category: string, maxResults: number): Promise<ArxivPaper[]> {
  try {
    const url = `https://export.arxiv.org/api/query?search_query=cat:${encodeURIComponent(category)}&sortBy=submittedDate&sortOrder=descending&max_results=${maxResults}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!resp.ok) return [];
    const xml = await resp.text();

    const papers: ArxivPaper[] = [];
    // Parse Atom XML with regex (no DOM parser in server context)
    const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
    let match: RegExpExecArray | null;
    while ((match = entryRe.exec(xml)) !== null) {
      const entry = match[1]!;
      const id = (/<id>([\s\S]*?)<\/id>/.exec(entry)?.[1] ?? '').trim().replace('http://arxiv.org/abs/', '');
      const title = (/<title>([\s\S]*?)<\/title>/.exec(entry)?.[1] ?? '').trim().replace(/\s+/g, ' ');
      const summary = (/<summary>([\s\S]*?)<\/summary>/.exec(entry)?.[1] ?? '').trim().replace(/\s+/g, ' ').slice(0, 400);
      const published = (/<published>([\s\S]*?)<\/published>/.exec(entry)?.[1] ?? '').trim();
      const url = `https://arxiv.org/abs/${id}`;

      const authorRe = /<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/g;
      const authors: string[] = [];
      let aMatch: RegExpExecArray | null;
      while ((aMatch = authorRe.exec(entry)) !== null) {
        authors.push(aMatch[1]!.trim());
      }

      const catRe = /<category term="([^"]+)"/g;
      const categories: string[] = [];
      let cMatch: RegExpExecArray | null;
      while ((cMatch = catRe.exec(entry)) !== null) {
        categories.push(cMatch[1]!);
      }

      if (!id || !title) continue;
      papers.push({
        id,
        title,
        summary,
        authors: authors.slice(0, 5),
        categories,
        publishedAt: published ? Date.parse(published) : 0,
        url,
      });
    }
    return papers;
  } catch {
    return [];
  }
}

export async function listArxivPapers(
  _ctx: ServerContext,
  req: ListArxivPapersRequest,
): Promise<ListArxivPapersResponse> {
  const category = req.category || 'cs.AI';
  const pageSize = clampInt(req.pageSize, 50, 1, 100);

  // 1. Railway seed cache
  try {
    const seedKey = `${SEED_KEY_PREFIX}:${category}::50`;
    const result = await getCachedJson(seedKey, true) as ListArxivPapersResponse | null;
    if (result?.papers?.length) return { papers: result.papers.slice(0, pageSize), pagination: undefined };
  } catch { /* fall through */ }

  // 2. Live cache (from previous direct fetch)
  const liveKey = `${LIVE_CACHE_KEY_PREFIX}:${category}`;
  try {
    const live = await getCachedJson(liveKey, true) as ListArxivPapersResponse | null;
    if (live?.papers?.length) return { papers: live.papers.slice(0, pageSize), pagination: undefined };
  } catch { /* fall through */ }

  // 3. Direct arXiv API fetch
  console.log('[arxiv] Fetching directly from arXiv for category', category);
  const papers = await fetchArxivDirect(category, 25);
  if (papers.length > 0) {
    const response: ListArxivPapersResponse = { papers, pagination: undefined };
    void setCachedJson(liveKey, response, LIVE_CACHE_TTL, true);
    return { papers: papers.slice(0, pageSize), pagination: undefined };
  }

  return { papers: [], pagination: undefined };
}
