/**
 * RPC: getEnergyPrices -- reads seeded energy price data from Railway seed cache.
 * Self-hosted fallback: fetches live energy futures directly from Yahoo Finance (no key).
 */

import type {
  ServerContext,
  GetEnergyPricesRequest,
  GetEnergyPricesResponse,
  EnergyPrice,
} from '../../../../src/generated/server/worldmonitor/economic/v1/service_server';

import { getCachedJson, setCachedJson } from '../../../_shared/redis';
import { fetchYahooFinanceBatch } from '../../market/v1/_yahoo-finance';

const SEED_CACHE_KEY = 'economic:energy:v1:all';
const LIVE_CACHE_KEY = 'economic:energy-live:v1';
const LIVE_CACHE_TTL = 600; // 10 min

// Yahoo Finance futures symbols → energy commodity mapping
const ENERGY_SYMBOLS: Array<{ symbol: string; commodity: string; name: string; unit: string }> = [
  { symbol: 'CL=F',  commodity: 'WTI',    name: 'WTI Crude Oil',    unit: 'USD/bbl' },
  { symbol: 'BZ=F',  commodity: 'BRENT',  name: 'Brent Crude',      unit: 'USD/bbl' },
  { symbol: 'NG=F',  commodity: 'NG',     name: 'Natural Gas',      unit: 'USD/MMBtu' },
  { symbol: 'RB=F',  commodity: 'GASOLINE', name: 'RBOB Gasoline',  unit: 'USD/gal' },
  { symbol: 'HO=F',  commodity: 'HEATING_OIL', name: 'Heating Oil', unit: 'USD/gal' },
  { symbol: 'TTF=F', commodity: 'TTF',    name: 'TTF Natural Gas',   unit: 'EUR/MWh' },
];

async function fetchEnergyFromYahoo(): Promise<EnergyPrice[]> {
  const symbols = ENERGY_SYMBOLS.map(e => e.symbol);
  const yahooResults = await fetchYahooFinanceBatch(symbols, 6);
  if (!yahooResults.length) return [];

  const priceMap = new Map(yahooResults.map(q => [q.symbol, q]));
  const prices: EnergyPrice[] = [];
  for (const meta of ENERGY_SYMBOLS) {
    const q = priceMap.get(meta.symbol);
    if (!q) continue;
    prices.push({
      commodity: meta.commodity,
      name: meta.name,
      price: q.price,
      unit: meta.unit,
      change: q.change,
      priceAt: Date.now(),
    });
  }
  return prices;
}

export async function getEnergyPrices(
  _ctx: ServerContext,
  req: GetEnergyPricesRequest,
): Promise<GetEnergyPricesResponse> {
  // 1. Try Redis seed cache (Railway data)
  try {
    const result = await getCachedJson(SEED_CACHE_KEY, true) as GetEnergyPricesResponse | null;
    if (result?.prices?.length) {
      if (req.commodities.length > 0) {
        return { prices: result.prices.filter(p => req.commodities.includes(p.commodity)) };
      }
      return result;
    }
  } catch { /* fall through */ }

  // 2. Try live cache
  try {
    const live = await getCachedJson(LIVE_CACHE_KEY, true) as GetEnergyPricesResponse | null;
    if (live?.prices?.length) {
      if (req.commodities.length > 0) {
        return { prices: live.prices.filter(p => req.commodities.includes(p.commodity)) };
      }
      return live;
    }
  } catch { /* fall through */ }

  // 3. Direct Yahoo Finance fetch
  console.log('[energy] Falling back to Yahoo Finance energy futures...');
  const prices = await fetchEnergyFromYahoo();
  if (prices.length > 0) {
    const response: GetEnergyPricesResponse = { prices };
    void setCachedJson(LIVE_CACHE_KEY, response, LIVE_CACHE_TTL, true);
    if (req.commodities.length > 0) {
      return { prices: prices.filter(p => req.commodities.includes(p.commodity)) };
    }
    return response;
  }

  return { prices: [] };
}
