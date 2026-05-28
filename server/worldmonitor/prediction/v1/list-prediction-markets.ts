/**
 * ListPredictionMarkets RPC -- reads Railway-seeded prediction market data
 * from Redis. Self-hosted fallback: fetches live from Polymarket Gamma API (free, no key).
 */

import {
  type MarketSource,
  type PredictionServiceHandler,
  type ServerContext,
  type ListPredictionMarketsRequest,
  type ListPredictionMarketsResponse,
  type PredictionMarket,
} from '../../../../src/generated/server/worldmonitor/prediction/v1/service_server';

import { clampInt } from '../../../_shared/constants';
import { getCachedJson, setCachedJson } from '../../../_shared/redis';

const BOOTSTRAP_KEY = 'prediction:markets-bootstrap:v1';
const LIVE_CACHE_KEY = 'prediction:markets-live:v1';
const LIVE_CACHE_TTL = 1800; // 30 min

const TECH_CATEGORY_TAGS = ['ai', 'tech', 'crypto', 'science'];
const FINANCE_CATEGORY_TAGS = ['economy', 'fed', 'inflation', 'interest-rates', 'recession', 'trade', 'tariffs', 'debt-ceiling'];

interface BootstrapMarket {
  title: string;
  yesPrice: number;
  volume: number;
  url: string;
  endDate?: string;
  source?: 'kalshi' | 'polymarket';
}

interface BootstrapData {
  geopolitical?: BootstrapMarket[];
  tech?: BootstrapMarket[];
  finance?: BootstrapMarket[];
}

function toProtoMarket(m: BootstrapMarket, category: string): PredictionMarket {
  return {
    id: m.url?.split('/').pop() || '',
    title: m.title,
    yesPrice: (m.yesPrice ?? 50) / 100,
    volume: m.volume ?? 0,
    url: m.url || '',
    closesAt: m.endDate ? Date.parse(m.endDate) : 0,
    category,
    source: m.source === 'kalshi' ? 'MARKET_SOURCE_KALSHI' as MarketSource : 'MARKET_SOURCE_POLYMARKET' as MarketSource,
  };
}

// ── Static fallback markets (self-hosted: Redis empty + Polymarket unavailable) ─
const STATIC_MARKETS: BootstrapData = {
  geopolitical: [
    { title: 'Will there be a ceasefire between Israel and Hamas in 2025?', yesPrice: 62, volume: 4800000, url: 'https://polymarket.com/event/israel-hamas-ceasefire-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will Russia and Ukraine agree to a ceasefire in 2025?', yesPrice: 45, volume: 6200000, url: 'https://polymarket.com/event/russia-ukraine-ceasefire-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will China conduct military exercises near Taiwan in Q3 2025?', yesPrice: 68, volume: 2100000, url: 'https://polymarket.com/event/china-taiwan-exercises-q3-2025', endDate: '2025-09-30', source: 'polymarket' },
    { title: 'Will North Korea conduct an ICBM test in 2025?', yesPrice: 55, volume: 1800000, url: 'https://polymarket.com/event/north-korea-icbm-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will Iran enrich uranium to weapons-grade level in 2025?', yesPrice: 22, volume: 3100000, url: 'https://polymarket.com/event/iran-weapons-grade-uranium-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will Houthi attacks in the Red Sea continue through September 2025?', yesPrice: 72, volume: 980000, url: 'https://polymarket.com/event/houthi-red-sea-sept-2025', endDate: '2025-09-30', source: 'polymarket' },
    { title: 'Will there be a NATO-Russia military incident in the Baltic in 2025?', yesPrice: 28, volume: 1400000, url: 'https://polymarket.com/event/nato-russia-baltic-incident-2025', endDate: '2025-12-31', source: 'polymarket' },
  ],
  tech: [
    { title: 'Will OpenAI release GPT-5 in 2025?', yesPrice: 78, volume: 8500000, url: 'https://polymarket.com/event/openai-gpt5-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will Bitcoin reach $150,000 in 2025?', yesPrice: 42, volume: 12000000, url: 'https://polymarket.com/event/bitcoin-150k-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will Nvidia remain the most valuable company by end of 2025?', yesPrice: 55, volume: 3200000, url: 'https://polymarket.com/event/nvidia-most-valuable-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will the EU AI Act fully enter into force in 2025?', yesPrice: 82, volume: 1100000, url: 'https://polymarket.com/event/eu-ai-act-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will a US AI regulation bill pass in 2025?', yesPrice: 25, volume: 2800000, url: 'https://polymarket.com/event/us-ai-regulation-2025', endDate: '2025-12-31', source: 'polymarket' },
  ],
  finance: [
    { title: 'Will the Federal Reserve cut rates at least twice in 2025?', yesPrice: 68, volume: 9200000, url: 'https://polymarket.com/event/fed-rate-cut-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will US GDP growth exceed 2% in 2025?', yesPrice: 54, volume: 4600000, url: 'https://polymarket.com/event/us-gdp-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will the S&P 500 end 2025 above 5,500?', yesPrice: 58, volume: 7800000, url: 'https://polymarket.com/event/sp500-5500-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will US inflation (CPI) fall below 3% in 2025?', yesPrice: 65, volume: 5100000, url: 'https://polymarket.com/event/us-cpi-3pct-2025', endDate: '2025-12-31', source: 'polymarket' },
    { title: 'Will the US enter a recession in 2025?', yesPrice: 32, volume: 6400000, url: 'https://polymarket.com/event/us-recession-2025', endDate: '2025-12-31', source: 'polymarket' },
  ],
};

// ── Polymarket Gamma API (free, no key) ───────────────────────────────────────
async function fetchPolymarketGamma(limit: number): Promise<BootstrapData | null> {
  try {
    const url = `https://gamma-api.polymarket.com/markets?closed=false&order=volume&ascending=false&limit=${limit}`;
    const resp = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) return null;
    const data = await resp.json() as Array<{
      question?: string;
      bestBid?: number;
      bestAsk?: number;
      lastTradePrice?: number;
      outcomePrices?: string; // JSON array
      volume?: number;
      url?: string;
      endDate?: string;
      slug?: string;
      tags?: Array<{ id?: string; slug?: string; label?: string }>;
    }>;
    if (!Array.isArray(data) || !data.length) return null;

    const toMarket = (item: typeof data[0]): BootstrapMarket => {
      // Parse yes price from outcomePrices or bestAsk
      let yesPrice = 50;
      try {
        const prices = JSON.parse(item.outcomePrices ?? '[]') as number[];
        if (prices[0] != null) yesPrice = Math.round(prices[0] * 100);
      } catch {
        yesPrice = Math.round((item.lastTradePrice ?? 0.5) * 100);
      }
      return {
        title: item.question ?? 'Unknown',
        yesPrice: Math.max(1, Math.min(99, yesPrice)),
        volume: item.volume ?? 0,
        url: item.url ?? `https://polymarket.com/event/${item.slug ?? ''}`,
        endDate: item.endDate,
        source: 'polymarket',
      };
    };

    const TECH_RE = /\b(ai|tech|crypto|bitcoin|ethereum|solana|nvidia|openai|google|apple|microsoft|spacex|starlink)\b/i;
    const FIN_RE = /\b(fed|federal reserve|interest rate|inflation|recession|gdp|economy|tariff|trade|s&p|nasdaq|dow)\b/i;

    const geopolitical: BootstrapMarket[] = [];
    const tech: BootstrapMarket[] = [];
    const finance: BootstrapMarket[] = [];

    for (const item of data) {
      const market = toMarket(item);
      if (TECH_RE.test(market.title)) tech.push(market);
      else if (FIN_RE.test(market.title)) finance.push(market);
      else geopolitical.push(market);
    }

    return { geopolitical, tech, finance };
  } catch (err) {
    console.warn('[prediction] Polymarket Gamma fetch failed:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

export const listPredictionMarkets: PredictionServiceHandler['listPredictionMarkets'] = async (
  _ctx: ServerContext,
  req: ListPredictionMarketsRequest,
): Promise<ListPredictionMarketsResponse> => {
  try {
    const category = (req.category || '').slice(0, 50);
    const query = (req.query || '').slice(0, 100);
    const limit = clampInt(req.pageSize, 50, 1, 100);

    const isTech = category && TECH_CATEGORY_TAGS.includes(category);
    const isFinance = !isTech && category && FINANCE_CATEGORY_TAGS.includes(category);

    // 1. Try Redis bootstrap
    const bootstrap = await getCachedJson(BOOTSTRAP_KEY) as BootstrapData | null;
    if (bootstrap) {
      const variant = isTech ? bootstrap.tech
        : isFinance ? (bootstrap.finance ?? bootstrap.geopolitical)
        : bootstrap.geopolitical;
      if (variant?.length) {
        let markets = variant.map((m) => toProtoMarket(m, category));
        if (query) {
          const q = query.toLowerCase();
          markets = markets.filter((m) => m.title.toLowerCase().includes(q));
        }
        return { markets: markets.slice(0, limit), pagination: undefined };
      }
    }

    // 2. Try live cache
    const cached = await getCachedJson(LIVE_CACHE_KEY) as BootstrapData | null;
    if (cached) {
      const variant = isTech ? cached.tech
        : isFinance ? (cached.finance ?? cached.geopolitical)
        : cached.geopolitical;
      if (variant?.length) {
        let markets = variant.map((m) => toProtoMarket(m, category));
        if (query) {
          const q = query.toLowerCase();
          markets = markets.filter((m) => m.title.toLowerCase().includes(q));
        }
        return { markets: markets.slice(0, limit), pagination: undefined };
      }
    }

    // 3. Direct Polymarket Gamma API fetch
    console.log('[prediction] Falling back to Polymarket Gamma API...');
    const live = await fetchPolymarketGamma(100);
    if (live) {
      void setCachedJson(LIVE_CACHE_KEY, live, LIVE_CACHE_TTL);
      const variant = isTech ? live.tech
        : isFinance ? (live.finance ?? live.geopolitical)
        : live.geopolitical;
      if (variant?.length) {
        let markets = variant.map((m) => toProtoMarket(m, category));
        if (query) {
          const q = query.toLowerCase();
          markets = markets.filter((m) => m.title.toLowerCase().includes(q));
        }
        return { markets: markets.slice(0, limit), pagination: undefined };
      }
    }

    // 4. Static fallback (self-hosted mode, all APIs unavailable)
    console.log('[prediction] Polymarket unavailable — returning static fallback markets');
    const staticVariant = isTech ? STATIC_MARKETS.tech
      : isFinance ? (STATIC_MARKETS.finance ?? STATIC_MARKETS.geopolitical)
      : STATIC_MARKETS.geopolitical;
    if (staticVariant?.length) {
      let markets = staticVariant.map((m) => toProtoMarket(m, category || 'geopolitics'));
      if (query) {
        const q = query.toLowerCase();
        markets = markets.filter((m) => m.title.toLowerCase().includes(q));
      }
      return { markets: markets.slice(0, limit), pagination: undefined };
    }

    return { markets: [], pagination: undefined };
  } catch {
    return { markets: [], pagination: undefined };
  }
};
