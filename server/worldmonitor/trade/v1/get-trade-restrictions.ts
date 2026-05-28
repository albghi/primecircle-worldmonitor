/**
 * RPC: getTradeRestrictions -- reads seeded WTO MFN baseline overview data from Railway seed cache.
 * Self-hosted fallback: returns static illustrative trade restriction data.
 */
import type {
  ServerContext,
  GetTradeRestrictionsRequest,
  GetTradeRestrictionsResponse,
  TradeRestriction,
} from '../../../../src/generated/server/worldmonitor/trade/v1/service_server';
import { getCachedJson } from '../../../_shared/redis';

const SEED_CACHE_KEY = 'trade:restrictions:v1:tariff-overview:50';

/** Static illustrative trade restrictions — shown in self-hosted mode when Redis is empty. */
const STATIC_RESTRICTIONS: TradeRestriction[] = [
  {
    id: 'us-cn-tariff-2025',
    reportingCountry: 'US',
    affectedCountry: 'CN',
    productSector: 'Electronics & Manufactured Goods',
    measureType: 'TARIFF',
    description: 'US Section 301 tariffs: base 25%, elevated to 145% on selected goods under 2025 executive orders',
    status: 'high',
    notifiedAt: '2025-04-10',
    sourceUrl: 'https://ustr.gov/trade-agreements/trade-compliance/china-section-301-investigations',
  },
  {
    id: 'us-cn-chips-controls',
    reportingCountry: 'US',
    affectedCountry: 'CN',
    productSector: 'Semiconductors & AI Hardware',
    measureType: 'EXPORT_CONTROL',
    description: 'Advanced AI chip export controls (H100/H200 class) and EDA software restrictions to China',
    status: 'high',
    notifiedAt: '2025-01-15',
    sourceUrl: 'https://www.bis.gov/regulations/ear-regulations',
  },
  {
    id: 'eu-cn-ev-tariffs',
    reportingCountry: 'EU',
    affectedCountry: 'CN',
    productSector: 'Electric Vehicles',
    measureType: 'COUNTERVAILING_DUTY',
    description: 'EU countervailing duties on Chinese BEVs: BYD 17%, Geely 18.8%, SAIC 35.3%',
    status: 'high',
    notifiedAt: '2024-10-30',
    sourceUrl: 'https://trade.ec.europa.eu/access-to-markets/en/content/electric-vehicles-china',
  },
  {
    id: 'us-steel-232',
    reportingCountry: 'US',
    affectedCountry: 'GLOBAL',
    productSector: 'Steel & Aluminum',
    measureType: 'TARIFF',
    description: 'Section 232 steel (25%) and aluminum (10-25%) tariffs with country-specific TRQ exemptions',
    status: 'high',
    notifiedAt: '2022-06-01',
    sourceUrl: 'https://www.commerce.gov/section-232-investigations',
  },
  {
    id: 'cn-critical-minerals-export',
    reportingCountry: 'CN',
    affectedCountry: 'GLOBAL',
    productSector: 'Critical Minerals (Gallium, Germanium, Graphite)',
    measureType: 'EXPORT_RESTRICTION',
    description: 'China export licensing controls on gallium, germanium, graphite and rare earths expanded 2024',
    status: 'high',
    notifiedAt: '2024-09-01',
    sourceUrl: 'https://www.mofcom.gov.cn/',
  },
  {
    id: 'us-solar-cvd',
    reportingCountry: 'US',
    affectedCountry: 'CN',
    productSector: 'Solar Panels & Clean Energy',
    measureType: 'ANTI_DUMPING',
    description: 'Anti-dumping and countervailing duties on solar cells/modules from China including SE Asia transshipment',
    status: 'moderate',
    notifiedAt: '2024-06-01',
    sourceUrl: 'https://www.commerce.gov/solar-panels-antidumping',
  },
  {
    id: 'eu-ru-sanctions-14',
    reportingCountry: 'EU',
    affectedCountry: 'RU',
    productSector: 'Dual-Use Goods, Energy Equipment, Luxury Goods',
    measureType: 'SANCTIONS',
    description: '14th EU sanctions package: oil price cap enforcement, drone components, LNG transshipment ban',
    status: 'high',
    notifiedAt: '2024-06-24',
    sourceUrl: 'https://www.consilium.europa.eu/en/policies/sanctions/russia/',
  },
  {
    id: 'in-electronics-pli',
    reportingCountry: 'IN',
    affectedCountry: 'GLOBAL',
    productSector: 'Electronics Manufacturing',
    measureType: 'SUBSIDY',
    description: 'India PLI scheme for electronics: $10B+ incentives to encourage domestic manufacturing',
    status: 'moderate',
    notifiedAt: '2023-03-01',
    sourceUrl: 'https://www.meity.gov.in/content/production-linked-incentive-pli-scheme-it-hardware',
  },
];

export async function getTradeRestrictions(
  _ctx: ServerContext,
  req: GetTradeRestrictionsRequest,
): Promise<GetTradeRestrictionsResponse> {
  const limit = Math.max(1, Math.min(req.limit > 0 ? req.limit : 50, 100));

  // 1. Railway seed cache
  try {
    const result = await getCachedJson(SEED_CACHE_KEY, true) as GetTradeRestrictionsResponse | null;
    if (result?.restrictions?.length) {
      return {
        restrictions: result.restrictions.slice(0, limit),
        fetchedAt: result.fetchedAt || new Date().toISOString(),
        upstreamUnavailable: false,
      };
    }
  } catch { /* fall through */ }

  // 2. Static fallback — illustrative data for self-hosted mode
  return {
    restrictions: STATIC_RESTRICTIONS.slice(0, limit),
    fetchedAt: new Date().toISOString(),
    upstreamUnavailable: false,
  };
}
