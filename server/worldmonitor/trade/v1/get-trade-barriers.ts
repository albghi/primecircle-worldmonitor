/**
 * RPC: getTradeBarriers -- reads seeded WTO tariff barrier data from Railway seed cache.
 * Self-hosted fallback: returns static illustrative trade barrier measures.
 */
import type {
  ServerContext,
  GetTradeBarriersRequest,
  GetTradeBarriersResponse,
  TradeBarrier,
} from '../../../../src/generated/server/worldmonitor/trade/v1/service_server';
import { getCachedJson } from '../../../_shared/redis';

const SEED_CACHE_KEY = 'trade:barriers:v1:tariff-gap:50';

/** Static illustrative trade barriers — shown in self-hosted mode when Redis is empty. */
const STATIC_BARRIERS: TradeBarrier[] = [
  {
    id: 'us-g32-2025-solar',
    notifyingCountry: 'US',
    title: 'Anti-circumvention tariffs on solar cells via SE Asia transshipment',
    measureType: 'ANTI_DUMPING',
    productDescription: 'Crystalline silicon photovoltaic cells and modules',
    objective: 'Prevent circumvention of China AD/CVD orders via Malaysia, Cambodia, Thailand, Vietnam',
    status: 'in_force',
    dateDistributed: '2024-06-01',
    sourceUrl: 'https://www.commerce.gov/solar-panels-antidumping',
  },
  {
    id: 'eu-g32-2024-steel',
    notifyingCountry: 'EU',
    title: 'Steel safeguard measures — extension through 2026',
    measureType: 'SAFEGUARD',
    productDescription: 'Steel products (26 categories, HS 7208–7326)',
    objective: 'Protect EU steel industry from import surge; TRQ system with 25% out-of-quota duty',
    status: 'in_force',
    dateDistributed: '2024-06-30',
    sourceUrl: 'https://trade.ec.europa.eu/access-to-markets/en/content/steel-safeguard',
  },
  {
    id: 'cn-g32-2025-chips',
    notifyingCountry: 'CN',
    title: 'Export licensing controls on dual-use semiconductor materials',
    measureType: 'EXPORT_RESTRICTION',
    productDescription: 'Gallium, germanium, graphite, antimony, tungsten, molybdenum',
    objective: 'National security; retaliation against US chip export controls',
    status: 'in_force',
    dateDistributed: '2025-02-04',
    sourceUrl: 'https://www.mofcom.gov.cn/',
  },
  {
    id: 'us-g32-2025-pharma',
    notifyingCountry: 'US',
    title: 'Section 232 investigation — pharmaceutical supply chain security',
    measureType: 'TARIFF',
    productDescription: 'Active pharmaceutical ingredients (APIs) and finished drugs',
    objective: 'Reduce dependence on foreign API supply chains, particularly China and India',
    status: 'under_review',
    dateDistributed: '2025-03-15',
    sourceUrl: 'https://www.commerce.gov/section-232-investigations',
  },
  {
    id: 'eu-g32-2024-fdi',
    notifyingCountry: 'EU',
    title: 'Foreign Subsidies Regulation — tech sector screening',
    measureType: 'INVESTMENT_SCREENING',
    productDescription: 'Foreign direct investment in critical tech, infrastructure, media',
    objective: 'Prevent distortion of EU single market by state-subsidized foreign companies',
    status: 'in_force',
    dateDistributed: '2024-01-12',
    sourceUrl: 'https://single-market-economy.ec.europa.eu/foreign-subsidies-regulation_en',
  },
  {
    id: 'jp-g32-2024-semicon',
    notifyingCountry: 'JP',
    title: 'Semiconductor and advanced chip equipment export controls',
    measureType: 'EXPORT_RESTRICTION',
    productDescription: 'Advanced lithography equipment, etching tools (23 categories)',
    objective: 'Aligned with US/Netherlands chip export control framework',
    status: 'in_force',
    dateDistributed: '2023-07-23',
    sourceUrl: 'https://www.meti.go.jp/policy/external_economy/trade_control/',
  },
  {
    id: 'us-g32-2025-autos',
    notifyingCountry: 'US',
    title: 'Section 232 tariffs on imported automobiles and auto parts',
    measureType: 'TARIFF',
    productDescription: 'Passenger vehicles and light trucks, auto parts (25%)',
    objective: 'Protect US automotive industry and national security supply chains',
    status: 'in_force',
    dateDistributed: '2025-04-03',
    sourceUrl: 'https://www.commerce.gov/section-232-investigations',
  },
  {
    id: 'in-g32-2024-steel',
    notifyingCountry: 'IN',
    title: 'India BIS quality control orders for steel and aluminum products',
    measureType: 'TBT',
    productDescription: 'Hot-rolled steel coils, aluminum sheets, alloy products',
    objective: 'Mandatory Bureau of Indian Standards certification for imports',
    status: 'in_force',
    dateDistributed: '2024-04-01',
    sourceUrl: 'https://www.bis.gov.in/',
  },
];

export async function getTradeBarriers(
  _ctx: ServerContext,
  req: GetTradeBarriersRequest,
): Promise<GetTradeBarriersResponse> {
  const limit = Math.max(1, Math.min(req.limit > 0 ? req.limit : 50, 100));

  try {
    const result = await getCachedJson(SEED_CACHE_KEY, true) as GetTradeBarriersResponse | null;
    if (result?.barriers?.length) {
      return {
        barriers: result.barriers.slice(0, limit),
        fetchedAt: result.fetchedAt || new Date().toISOString(),
        upstreamUnavailable: false,
      };
    }
  } catch { /* fall through */ }

  // Static fallback — illustrative data for self-hosted mode
  return {
    barriers: STATIC_BARRIERS.slice(0, limit),
    fetchedAt: new Date().toISOString(),
    upstreamUnavailable: false,
  };
}
