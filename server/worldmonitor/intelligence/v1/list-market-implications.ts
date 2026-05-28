import type {
  IntelligenceServiceHandler,
  ServerContext,
  ListMarketImplicationsRequest,
  ListMarketImplicationsResponse,
  MarketImplicationCard,
} from '../../../../src/generated/server/worldmonitor/intelligence/v1/service_server';
import { getCachedJson } from '../../../_shared/redis';

const BASE_KEY = 'intelligence:market-implications:v1';
// Allowed framework IDs — prevents arbitrary Redis key injection
const ALLOWED_FRAMEWORK_IDS = new Set([
  'dalio-macro', 'buffett-value', 'pmesii-pt', 'doomsday-prepper',
]);

interface CachedTransmissionNode {
  node?: string;
  impact_type?: string;
  logic?: string;
}

interface CachedMarketImplication {
  ticker?: string;
  name?: string;
  direction?: string;
  timeframe?: string;
  confidence?: string;
  title?: string;
  narrative?: string;
  risk_caveat?: string;
  driver?: string;
  transmission_chain?: CachedTransmissionNode[];
}

interface CachedMarketImplicationsData {
  cards?: CachedMarketImplication[];
  generatedAt?: string;
}

function toCard(raw: CachedMarketImplication): MarketImplicationCard {
  return {
    ticker: raw.ticker ?? '',
    name: raw.name ?? '',
    direction: raw.direction ?? '',
    timeframe: raw.timeframe ?? '',
    confidence: raw.confidence ?? '',
    title: raw.title ?? '',
    narrative: raw.narrative ?? '',
    riskCaveat: raw.risk_caveat ?? '',
    driver: raw.driver ?? '',
    transmissionChain: Array.isArray(raw.transmission_chain)
      ? raw.transmission_chain.map(n => ({
          node: n.node ?? '',
          impactType: n.impact_type ?? '',
          logic: n.logic ?? '',
        }))
      : [],
  };
}

/** Static illustrative cards — shown in self-hosted mode when Redis cache is empty. */
function buildStaticFallback(): ListMarketImplicationsResponse {
  const cards: MarketImplicationCard[] = [
    {
      ticker: 'NVDA',
      name: 'NVIDIA Corp',
      direction: 'LONG',
      timeframe: '3-6M',
      confidence: 'HIGH',
      title: 'AI Capex Supercycle Drives Persistent Compute Demand',
      narrative: 'Hyperscaler AI infrastructure investment remains structurally elevated. GPU demand continues to outpace supply across all major cloud providers, sustaining pricing power.',
      riskCaveat: 'Valuation stretched at current multiples; any demand guidance miss could trigger sharp repricing.',
      driver: 'AI infrastructure spending',
      transmissionChain: [
        { node: 'Hyperscaler capex', impactType: 'demand_pull', logic: 'Microsoft, Google, Meta all guiding >$50B AI infrastructure spend' },
        { node: 'GPU shortages', impactType: 'pricing_power', logic: 'Lead times remain 6-9 months for H100/H200 clusters' },
        { node: 'NVDA EPS', impactType: 'earnings_beat', logic: 'Data center segment growing >200% YoY' },
      ],
    },
    {
      ticker: 'GLD',
      name: 'Gold ETF',
      direction: 'LONG',
      timeframe: '6-12M',
      confidence: 'MEDIUM',
      title: 'Central Bank Gold Accumulation + Geopolitical Hedging',
      narrative: 'EM central bank gold purchases at multi-decade highs. Geopolitical fragmentation accelerating reserve diversification away from USD-denominated assets.',
      riskCaveat: 'Gold underperforms in a prolonged risk-on rally with rising real rates.',
      driver: 'De-dollarization + reserve diversification',
      transmissionChain: [
        { node: 'Central bank demand', impactType: 'structural_bid', logic: 'China, India, Poland adding reserves' },
        { node: 'USD reserve share declining', impactType: 'allocation_shift', logic: 'From 59% to 58% in two years' },
        { node: 'Gold spot', impactType: 'price_support', logic: 'Physical demand offsets ETF outflows' },
      ],
    },
    {
      ticker: 'XLE',
      name: 'Energy Select SPDR',
      direction: 'HEDGE',
      timeframe: '1-3M',
      confidence: 'MEDIUM',
      title: 'Middle East Risk Premium Sustains Energy Volatility',
      narrative: 'Hormuz Strait war-zone designation and Houthi activity in Bab el-Mandeb create persistent supply uncertainty. OPEC+ production discipline limiting downside.',
      riskCaveat: 'US shale response and demand weakness from China could cap upside.',
      driver: 'Supply disruption risk + OPEC+ coordination',
      transmissionChain: [
        { node: 'Strait of Hormuz risk', impactType: 'supply_risk', logic: 'Iran-Israel tensions; 20% of global oil flows through strait' },
        { node: 'Shipping rerouting', impactType: 'cost_increase', logic: 'Cape of Good Hope adds 14 days + insurance premium' },
        { node: 'Brent crude premium', impactType: 'price_floor', logic: 'Risk premium of $5-10/bbl over fundamentals' },
      ],
    },
    {
      ticker: 'LMT',
      name: 'Lockheed Martin',
      direction: 'LONG',
      timeframe: '12M+',
      confidence: 'HIGH',
      title: 'NATO 2% GDP Defense Target Drives Structural Order Growth',
      narrative: 'European rearmament accelerating post-Ukraine conflict. NATO members increasing defense budgets across the board; US defense export approvals at record pace.',
      riskCaveat: 'Program delays and supply chain constraints could push revenue recognition into outer years.',
      driver: 'Geopolitical rearmament cycle',
      transmissionChain: [
        { node: 'NATO budget commitments', impactType: 'order_backlog', logic: 'European orders up 40% in 2024' },
        { node: 'F-35, HIMARS demand', impactType: 'unit_economics', logic: 'Multi-year delivery commitments locking in revenue' },
        { node: 'LMT backlog', impactType: 'earnings_visibility', logic: '$160B+ backlog provides 3-year revenue visibility' },
      ],
    },
  ];
  return {
    cards,
    degraded: true,
    emptyReason: 'self_hosted_static',
    generatedAt: new Date().toISOString(),
  };
}

export const listMarketImplications: IntelligenceServiceHandler['listMarketImplications'] = async (
  _ctx: ServerContext,
  req: ListMarketImplicationsRequest,
): Promise<ListMarketImplicationsResponse> => {
  const fwId = req.frameworkId && ALLOWED_FRAMEWORK_IDS.has(req.frameworkId) ? req.frameworkId : null;
  const redisKey = fwId ? `${BASE_KEY}:${fwId}` : BASE_KEY;
  // If framework-specific key misses, fall back to default (generated by cron)
  const data = (await getCachedJson(redisKey, true).catch(() => null) ??
    (fwId ? await getCachedJson(BASE_KEY, true).catch(() => null) : null)) as CachedMarketImplicationsData | null;

  if (!data || !Array.isArray(data.cards) || data.cards.length === 0) {
    // Self-hosted fallback: return illustrative static cards when cache is empty
    return buildStaticFallback();
  }

  return {
    cards: data.cards.map(toCard),
    degraded: false,
    emptyReason: '',
    generatedAt: data.generatedAt ?? '',
  };
};
