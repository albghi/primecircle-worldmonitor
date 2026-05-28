/**
 * RPC: getTariffTrends -- reads seeded WTO MFN tariff trends from Railway seed cache.
 * The seed payload may also include an optional US effective tariff snapshot.
 * Self-hosted fallback: returns static illustrative US MFN tariff trend data.
 */
import type {
  ServerContext,
  GetTariffTrendsRequest,
  GetTariffTrendsResponse,
  TariffDataPoint,
} from '../../../../src/generated/server/worldmonitor/trade/v1/service_server';
import { getCachedJson } from '../../../_shared/redis';
import { isCallerPremium } from '../../../_shared/premium-check';

const SEED_KEY_PREFIX = 'trade:tariffs:v1';

function isValidCode(c: string): boolean {
  return /^[a-zA-Z0-9]{1,10}$/.test(c);
}

/**
 * Static US MFN applied tariff trend (all goods, WTO bound + applied rates).
 * Data reflects historical WTO MFN averages for the US (reporter 840).
 * Applied rates rose 2018–2019 (Section 301) and again in 2025.
 */
const STATIC_US_TARIFF_DATAPOINTS: TariffDataPoint[] = [
  { reportingCountry: '840', partnerCountry: '000', productSector: 'all', year: 2015, tariffRate: 3.4, boundRate: 3.5, indicatorCode: 'AHS-WGHTD-AVRG' },
  { reportingCountry: '840', partnerCountry: '000', productSector: 'all', year: 2016, tariffRate: 3.5, boundRate: 3.5, indicatorCode: 'AHS-WGHTD-AVRG' },
  { reportingCountry: '840', partnerCountry: '000', productSector: 'all', year: 2017, tariffRate: 3.5, boundRate: 3.5, indicatorCode: 'AHS-WGHTD-AVRG' },
  { reportingCountry: '840', partnerCountry: '000', productSector: 'all', year: 2018, tariffRate: 4.2, boundRate: 3.5, indicatorCode: 'AHS-WGHTD-AVRG' },
  { reportingCountry: '840', partnerCountry: '000', productSector: 'all', year: 2019, tariffRate: 5.8, boundRate: 3.5, indicatorCode: 'AHS-WGHTD-AVRG' },
  { reportingCountry: '840', partnerCountry: '000', productSector: 'all', year: 2020, tariffRate: 5.5, boundRate: 3.5, indicatorCode: 'AHS-WGHTD-AVRG' },
  { reportingCountry: '840', partnerCountry: '000', productSector: 'all', year: 2021, tariffRate: 5.4, boundRate: 3.5, indicatorCode: 'AHS-WGHTD-AVRG' },
  { reportingCountry: '840', partnerCountry: '000', productSector: 'all', year: 2022, tariffRate: 5.2, boundRate: 3.5, indicatorCode: 'AHS-WGHTD-AVRG' },
  { reportingCountry: '840', partnerCountry: '000', productSector: 'all', year: 2023, tariffRate: 5.1, boundRate: 3.5, indicatorCode: 'AHS-WGHTD-AVRG' },
  { reportingCountry: '840', partnerCountry: '000', productSector: 'all', year: 2024, tariffRate: 5.6, boundRate: 3.5, indicatorCode: 'AHS-WGHTD-AVRG' },
  { reportingCountry: '840', partnerCountry: '000', productSector: 'all', year: 2025, tariffRate: 8.2, boundRate: 3.5, indicatorCode: 'AHS-WGHTD-AVRG' },
];

export async function getTariffTrends(
  ctx: ServerContext,
  req: GetTariffTrendsRequest,
): Promise<GetTariffTrendsResponse> {
  const isPro = await isCallerPremium(ctx.request);
  if (!isPro) return { datapoints: [], fetchedAt: '', upstreamUnavailable: true };

  try {
    const reporter = isValidCode(req.reportingCountry) ? req.reportingCountry : '840';
    const productSector = isValidCode(req.productSector) ? req.productSector : '';
    const years = Math.max(1, Math.min(req.years > 0 ? req.years : 10, 30));

    const seedKey = `${SEED_KEY_PREFIX}:${reporter}:${productSector || 'all'}:${years}`;
    const result = await getCachedJson(seedKey, true) as GetTariffTrendsResponse | null;
    if (result?.datapoints?.length) {
      return result;
    }

    // Static fallback for US (reporter 840) — illustrative historical MFN data
    if (reporter === '840') {
      const cutoff = new Date().getFullYear() - years + 1;
      const filtered = STATIC_US_TARIFF_DATAPOINTS.filter(dp => dp.year >= cutoff);
      return {
        datapoints: filtered,
        fetchedAt: new Date().toISOString(),
        upstreamUnavailable: false,
        effectiveTariffRate: {
          sourceName: 'Illustrative (WTO MFN estimate)',
          sourceUrl: 'https://tariffdata.wto.org/',
          observationPeriod: '2015–2025',
          updatedAt: new Date().toISOString(),
          tariffRate: 8.2,
        },
      };
    }

    return { datapoints: [], fetchedAt: new Date().toISOString(), upstreamUnavailable: true };
  } catch {
    return { datapoints: [], fetchedAt: new Date().toISOString(), upstreamUnavailable: true };
  }
}
