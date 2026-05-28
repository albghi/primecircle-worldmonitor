/**
 * RPC: getBisPolicyRates -- reads BIS policy rate data from Railway seed cache.
 * Self-hosted fallback: returns static illustrative central bank policy rates.
 */

import type {
  ServerContext,
  GetBisPolicyRatesRequest,
  GetBisPolicyRatesResponse,
  BisPolicyRate,
} from '../../../../src/generated/server/worldmonitor/economic/v1/service_server';

import { getCachedJson } from '../../../_shared/redis';

const SEED_CACHE_KEY = 'economic:bis:policy:v1';

/**
 * Static illustrative central bank policy rates (approximate May 2025 values).
 * Shown when Railway seed cache is empty (self-hosted mode).
 */
const STATIC_POLICY_RATES: BisPolicyRate[] = [
  { countryCode: 'US', countryName: 'United States',  rate: 4.50, previousRate: 4.75, date: '2025-05-01', centralBank: 'Federal Reserve' },
  { countryCode: 'EU', countryName: 'Euro Area',       rate: 2.50, previousRate: 3.00, date: '2025-05-01', centralBank: 'European Central Bank' },
  { countryCode: 'GB', countryName: 'United Kingdom',  rate: 4.25, previousRate: 4.50, date: '2025-05-01', centralBank: 'Bank of England' },
  { countryCode: 'JP', countryName: 'Japan',           rate: 0.50, previousRate: 0.25, date: '2025-05-01', centralBank: 'Bank of Japan' },
  { countryCode: 'CA', countryName: 'Canada',          rate: 2.75, previousRate: 3.00, date: '2025-05-01', centralBank: 'Bank of Canada' },
  { countryCode: 'AU', countryName: 'Australia',       rate: 4.10, previousRate: 4.35, date: '2025-05-01', centralBank: 'Reserve Bank of Australia' },
  { countryCode: 'NZ', countryName: 'New Zealand',     rate: 3.50, previousRate: 3.75, date: '2025-05-01', centralBank: 'Reserve Bank of New Zealand' },
  { countryCode: 'CH', countryName: 'Switzerland',     rate: 0.25, previousRate: 0.50, date: '2025-05-01', centralBank: 'Swiss National Bank' },
  { countryCode: 'SE', countryName: 'Sweden',          rate: 2.25, previousRate: 2.50, date: '2025-05-01', centralBank: 'Riksbank' },
  { countryCode: 'NO', countryName: 'Norway',          rate: 4.25, previousRate: 4.50, date: '2025-05-01', centralBank: 'Norges Bank' },
  { countryCode: 'CN', countryName: 'China',           rate: 3.10, previousRate: 3.45, date: '2025-05-01', centralBank: 'People\'s Bank of China' },
  { countryCode: 'BR', countryName: 'Brazil',          rate: 13.25, previousRate: 11.75, date: '2025-05-01', centralBank: 'Banco Central do Brasil' },
  { countryCode: 'IN', countryName: 'India',           rate: 6.25, previousRate: 6.50, date: '2025-05-01', centralBank: 'Reserve Bank of India' },
  { countryCode: 'ZA', countryName: 'South Africa',    rate: 7.50, previousRate: 8.00, date: '2025-05-01', centralBank: 'South African Reserve Bank' },
  { countryCode: 'KR', countryName: 'South Korea',     rate: 2.75, previousRate: 3.00, date: '2025-05-01', centralBank: 'Bank of Korea' },
];

export async function getBisPolicyRates(
  _ctx: ServerContext,
  _req: GetBisPolicyRatesRequest,
): Promise<GetBisPolicyRatesResponse> {
  // 1. Railway seed cache
  try {
    const result = await getCachedJson(SEED_CACHE_KEY, true) as GetBisPolicyRatesResponse | null;
    if (result?.rates?.length) return result;
  } catch { /* fall through */ }

  // 2. Static illustrative fallback for self-hosted mode
  return { rates: STATIC_POLICY_RATES };
}
