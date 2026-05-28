import type {
  Forecast,
  ForecastServiceHandler,
  ServerContext,
  GetForecastsRequest,
  GetForecastsResponse,
} from '../../../../src/generated/server/worldmonitor/forecast/v1/service_server';
import { getCachedJson } from '../../../_shared/redis';

const REDIS_KEY = 'forecast:predictions:v2';

// ── Static fallback forecasts (self-hosted mode: no Railway Redis) ─────────────
// Generated on-request so timestamps are always relative to "now" and not stale.
function buildStaticForecasts(): Forecast[] {
  const now = Date.now();
  const DAY = 24 * 3600 * 1000;

  return [
    {
      id: 'static-iran-escalation',
      domain: 'conflict',
      region: 'Middle East',
      title: 'Iran-Israel Direct Military Exchange (90 days)',
      scenario: 'Escalation to Direct Strikes',
      feedSummary: 'IRGC proxy network activity across Lebanon, Iraq and Yemen sustains elevated tension. Reciprocal Israeli strikes on Iranian assets in Syria add escalatory pressure.',
      probability: 0.28,
      confidence: 0.62,
      timeHorizon: '90d',
      signals: [
        { type: 'military', value: 'IRGC force posture exercise detected', weight: 0.7 },
        { type: 'diplomatic', value: 'US-Iran nuclear channel inactive', weight: 0.5 },
        { type: 'operational', value: 'Israeli air readiness sorties elevated', weight: 0.6 },
      ],
      cascades: [
        { domain: 'market', effect: 'Brent crude +15–25 % on Hormuz disruption scenario', probability: 0.65 },
        { domain: 'supply_chain', effect: 'Strait of Hormuz chokepoint risk materialises', probability: 0.34 },
      ],
      trend: 'stable',
      priorProbability: 0.25,
      createdAt: now - 7 * DAY,
      updatedAt: now - DAY,
      perspectives: {
        strategic: 'Both actors are deterrence-constrained; escalation likely stays sub-strategic.',
        regional: 'Gulf states face pressure to distance from Iran while maintaining hydrocarbon exports.',
        contrarian: 'Back-channel diplomacy via Oman has consistently defused prior peaks.',
      },
      projections: { h24: 0.28, d7: 0.30, d30: 0.33 },
      simulationAdjustment: 0,
      simPathConfidence: 0.55,
      demotedBySimulation: false,
    },
    {
      id: 'static-taiwan-blockade',
      domain: 'military',
      region: 'East Asia',
      title: 'PRC Taiwan Strait Coercive Action (12 months)',
      scenario: 'Coercive Blockade or Show of Force',
      feedSummary: 'PLA Eastern Theater Command exercises increased in tempo and scale. Cross-strait political tension remains elevated following ROC legislative developments.',
      probability: 0.22,
      confidence: 0.58,
      timeHorizon: '12mo',
      signals: [
        { type: 'military', value: 'PLA Navy carrier battle group sortie pattern increased', weight: 0.75 },
        { type: 'political', value: 'ROC presidential messaging diverges from 1992 consensus', weight: 0.6 },
        { type: 'economic', value: 'PRC restrictions on Taiwan semiconductor exports broadened', weight: 0.45 },
      ],
      cascades: [
        { domain: 'supply_chain', effect: 'TSMC fab output risk triggers global semiconductor shortage', probability: 0.72 },
        { domain: 'market', effect: 'USD/TWD volatility spike; regional equity selloff', probability: 0.68 },
      ],
      trend: 'elevated',
      priorProbability: 0.18,
      createdAt: now - 5 * DAY,
      updatedAt: now - 12 * 3600 * 1000,
      perspectives: {
        strategic: 'Blockade carries significant economic self-harm for PRC; full invasion timeline remains 2027+.',
        regional: 'Japan and Philippines military posture directly constrained by any PLA action.',
        contrarian: 'Trade interdependence and US deterrence credibility argue strongly against near-term action.',
      },
      projections: { h24: 0.22, d7: 0.23, d30: 0.25 },
      simulationAdjustment: 0,
      simPathConfidence: 0.50,
      demotedBySimulation: false,
    },
    {
      id: 'static-ukraine-ceasefire',
      domain: 'conflict',
      region: 'Eastern Europe',
      title: 'Ukraine-Russia Ceasefire Agreement (6 months)',
      scenario: 'Negotiated Ceasefire or Frozen Conflict',
      feedSummary: 'US-mediated back-channel contacts signal increased diplomatic activity. Both sides face battlefield exhaustion. European allies press for negotiated pause.',
      probability: 0.38,
      confidence: 0.55,
      timeHorizon: '6mo',
      signals: [
        { type: 'diplomatic', value: 'Backchannel Turkey–US contact on ceasefire parameters confirmed', weight: 0.65 },
        { type: 'military', value: 'Russian mobilisation wave-3 shows logistics strain', weight: 0.55 },
        { type: 'political', value: 'EU energy security pressure increases ceasefire incentive', weight: 0.50 },
      ],
      cascades: [
        { domain: 'market', effect: 'European gas prices fall 20–35 % on supply normalisation path', probability: 0.58 },
        { domain: 'supply_chain', effect: 'Black Sea grain corridor reopens partially', probability: 0.62 },
      ],
      trend: 'improving',
      priorProbability: 0.28,
      createdAt: now - 3 * DAY,
      updatedAt: now - 6 * 3600 * 1000,
      perspectives: {
        strategic: 'Ceasefire without territorial resolution leaves conflict frozen, not resolved.',
        regional: 'NATO eastern-flank states oppose any deal ceding Ukrainian territory.',
        contrarian: 'Ukrainian public opinion strongly rejects territorial concessions; domestic political barrier is high.',
      },
      projections: { h24: 0.38, d7: 0.40, d30: 0.42 },
      simulationAdjustment: 0,
      simPathConfidence: 0.52,
      demotedBySimulation: false,
    },
    {
      id: 'static-fed-rate-cut',
      domain: 'market',
      region: 'United States',
      title: 'Federal Reserve Rate Cut (2+ cuts in 12 months)',
      scenario: 'Monetary Easing Cycle Begins',
      feedSummary: 'Core PCE trending toward 2.5 %; labour market showing signs of softening. Fed communications signal data-dependence over pre-commitment to path.',
      probability: 0.62,
      confidence: 0.70,
      timeHorizon: '12mo',
      signals: [
        { type: 'economic', value: 'Core PCE at 2.6 %, YoY trend downward', weight: 0.80 },
        { type: 'labour', value: 'Non-farm payrolls 3-month average below 150k', weight: 0.65 },
        { type: 'financial', value: 'Credit spread widening signals tightening bite', weight: 0.55 },
      ],
      cascades: [
        { domain: 'market', effect: 'S&P 500 re-rates higher; growth equities outperform value', probability: 0.60 },
        { domain: 'supply_chain', effect: 'USD softening provides relief for EM debt-servicing costs', probability: 0.55 },
      ],
      trend: 'improving',
      priorProbability: 0.50,
      createdAt: now - 4 * DAY,
      updatedAt: now - 8 * 3600 * 1000,
      perspectives: {
        strategic: 'Easing cycle supports risk assets but raises stagflation risk if inflation re-accelerates.',
        regional: 'ECB and BoE rate paths remain independent; dollar depreciation path diverges.',
        contrarian: 'Renewed tariff-driven inflation could force the Fed to pause or reverse cuts mid-cycle.',
      },
      projections: { h24: 0.62, d7: 0.63, d30: 0.64 },
      simulationAdjustment: 0,
      simPathConfidence: 0.68,
      demotedBySimulation: false,
    },
    {
      id: 'static-china-slowdown',
      domain: 'market',
      region: 'Asia',
      title: 'China GDP Growth Below 4 % (2025)',
      scenario: 'Structural Slowdown Deepens',
      feedSummary: 'Property sector deleveraging, weak domestic consumption, and export headwinds from US tariffs constrain growth outlook.',
      probability: 0.42,
      confidence: 0.65,
      timeHorizon: '12mo',
      signals: [
        { type: 'economic', value: 'PMI manufacturing sub-50 for 3 consecutive months', weight: 0.70 },
        { type: 'financial', value: 'Property developer defaults accelerating', weight: 0.75 },
        { type: 'trade', value: 'US tariff effective rate on Chinese goods at 45 %+', weight: 0.65 },
      ],
      cascades: [
        { domain: 'supply_chain', effect: 'Commodity demand contraction: iron ore, copper -10–15 %', probability: 0.60 },
        { domain: 'market', effect: 'EM equity index underperformance 15–20 % vs DM', probability: 0.52 },
      ],
      trend: 'deteriorating',
      priorProbability: 0.35,
      createdAt: now - 6 * DAY,
      updatedAt: now - 2 * DAY,
      perspectives: {
        strategic: 'Beijing has fiscal and monetary tools but political constraints limit large-scale stimulus.',
        regional: 'Australia, Brazil, and SE Asia face secondary demand shock from China slowdown.',
        contrarian: 'Export re-routing through Vietnam and Mexico partially offsets US tariff hit.',
      },
      projections: { h24: 0.42, d7: 0.43, d30: 0.44 },
      simulationAdjustment: 0,
      simPathConfidence: 0.60,
      demotedBySimulation: false,
    },
    {
      id: 'static-nk-provocation',
      domain: 'military',
      region: 'East Asia',
      title: 'North Korea ICBM Test or Provocation (6 months)',
      scenario: 'Strategic Weapons Test or Border Incident',
      feedSummary: 'DPRK-Russia military technology transfer deepens. Kim Jong-un rhetoric escalatory ahead of expected US election cycle focus shift.',
      probability: 0.55,
      confidence: 0.60,
      timeHorizon: '6mo',
      signals: [
        { type: 'military', value: 'Sohae satellite launch facility activity elevated', weight: 0.70 },
        { type: 'diplomatic', value: 'Six-party talks framework inactive; no US-DPRK channel open', weight: 0.50 },
        { type: 'economic', value: 'Russia-DPRK arms-for-oil deal enables resource slack', weight: 0.60 },
      ],
      cascades: [
        { domain: 'political', effect: 'ROK-Japan-US trilateral exercises escalate further', probability: 0.75 },
        { domain: 'market', effect: 'KOSPI and JPY volatility spike on test day', probability: 0.50 },
      ],
      trend: 'elevated',
      priorProbability: 0.50,
      createdAt: now - 2 * DAY,
      updatedAt: now - 12 * 3600 * 1000,
      perspectives: {
        strategic: 'ICBM tests serve domestic legitimacy and strategic signalling functions simultaneously.',
        regional: 'Japan ballistic missile defence posture forces faster defence spending ramp.',
        contrarian: 'Xi-Kim talks have historically preceded test moratoriums; PRC incentive is stability.',
      },
      projections: { h24: 0.55, d7: 0.57, d30: 0.58 },
      simulationAdjustment: 0,
      simPathConfidence: 0.58,
      demotedBySimulation: false,
    },
    {
      id: 'static-houthi-redsea',
      domain: 'supply_chain',
      region: 'Middle East',
      title: 'Red Sea Shipping Disruption Continues (90 days)',
      scenario: 'Houthi Anti-Shipping Campaign Sustained',
      feedSummary: 'Houthi drone and missile attacks on commercial shipping continue despite Operation Prosperity Guardian interdiction. Re-routing around Cape of Good Hope adding 10–14 days and cost.',
      probability: 0.72,
      confidence: 0.78,
      timeHorizon: '90d',
      signals: [
        { type: 'military', value: 'Houthi anti-ship missile inventory not depleted', weight: 0.75 },
        { type: 'diplomatic', value: 'Yemen ceasefire talks make no progress on Houthi conditions', weight: 0.60 },
        { type: 'economic', value: 'Iranian weapons resupply pipeline through Oman confirmed', weight: 0.65 },
      ],
      cascades: [
        { domain: 'market', effect: 'Container freight rates 40–70 % above 2023 baseline', probability: 0.80 },
        { domain: 'supply_chain', effect: 'European manufacturing JIT disruption; LNG spot spread widens', probability: 0.65 },
      ],
      trend: 'stable',
      priorProbability: 0.70,
      createdAt: now - 4 * DAY,
      updatedAt: now - 18 * 3600 * 1000,
      perspectives: {
        strategic: 'Houthis gain regional legitimacy from campaign; ceasefire without Gaza deal is unlikely.',
        regional: 'Saudi Arabia constrained: intervening militarily risks Riyadh itself.',
        contrarian: 'Prolonged campaign risks fracturing Houthi coalition; tribal defections could weaken capacity.',
      },
      projections: { h24: 0.72, d7: 0.72, d30: 0.70 },
      simulationAdjustment: 0,
      simPathConfidence: 0.75,
      demotedBySimulation: false,
    },
    {
      id: 'static-cyber-critical-infra',
      domain: 'cyber',
      region: 'Global',
      title: 'State-Sponsored Cyberattack on Critical Infrastructure',
      scenario: 'Destructive Cyber Operation on Power or Finance Sector',
      feedSummary: 'CISA and NCSC warnings of elevated Russian and Chinese targeting of critical national infrastructure remain in effect. Volt Typhoon pre-positioning activity in US utilities is assessed as ongoing.',
      probability: 0.35,
      confidence: 0.55,
      timeHorizon: '12mo',
      signals: [
        { type: 'cyber', value: 'Volt Typhoon TTPs observed in multiple US utility SCADA systems', weight: 0.80 },
        { type: 'political', value: 'US-China tech decoupling increasing offensive cyber tempo', weight: 0.60 },
        { type: 'operational', value: 'SANDWORM activity against European energy grid sustained', weight: 0.65 },
      ],
      cascades: [
        { domain: 'infrastructure', effect: 'Regional power outage > 72 hours; cascading economic loss', probability: 0.40 },
        { domain: 'political', effect: 'NATO Article 5 cyber threshold debate re-opened', probability: 0.35 },
      ],
      trend: 'elevated',
      priorProbability: 0.28,
      createdAt: now - 8 * DAY,
      updatedAt: now - 3 * DAY,
      perspectives: {
        strategic: 'Pre-positioned access provides coercive leverage without triggering kinetic response threshold.',
        regional: 'European NATO members more exposed given energy infrastructure interdependencies.',
        contrarian: 'Attribution retaliation risk constrains actors from crossing destructive threshold.',
      },
      projections: { h24: 0.35, d7: 0.36, d30: 0.36 },
      simulationAdjustment: 0,
      simPathConfidence: 0.50,
      demotedBySimulation: false,
    },
    {
      id: 'static-us-recession',
      domain: 'market',
      region: 'United States',
      title: 'US Recession (2 consecutive quarters negative GDP)',
      scenario: 'Mild Recession in H2 2025',
      feedSummary: 'Yield curve inversion persistence, tightening consumer credit conditions, and tariff-induced supply shock raise recession probability above historical base rates.',
      probability: 0.32,
      confidence: 0.58,
      timeHorizon: '12mo',
      signals: [
        { type: 'economic', value: 'Leading Economic Index declining 6 consecutive months', weight: 0.75 },
        { type: 'financial', value: 'Credit card delinquency rate at post-2009 high', weight: 0.65 },
        { type: 'trade', value: 'Import tariffs reduce real household purchasing power ~1.2 %', weight: 0.70 },
      ],
      cascades: [
        { domain: 'political', effect: 'Fed forced into emergency cuts; fiscal stimulus debate restarted', probability: 0.60 },
        { domain: 'market', effect: 'S&P 500 drawdown 15–25 %; credit spreads widen 150–250 bps', probability: 0.55 },
      ],
      trend: 'deteriorating',
      priorProbability: 0.25,
      createdAt: now - 5 * DAY,
      updatedAt: now - DAY,
      perspectives: {
        strategic: 'Mild recession likely; severe depression scenario remains low probability given intact household balance sheets.',
        regional: 'Canada and Mexico most exposed via supply-chain linkages; European growth hit via trade.',
        contrarian: 'AI-driven productivity tailwind and labour market resilience could sustain above-trend growth.',
      },
      projections: { h24: 0.32, d7: 0.33, d30: 0.34 },
      simulationAdjustment: 0,
      simPathConfidence: 0.55,
      demotedBySimulation: false,
    },
    {
      id: 'static-russia-nato-incident',
      domain: 'military',
      region: 'Eastern Europe',
      title: 'Russia-NATO Unintended Military Incident',
      scenario: 'Border Skirmish or Aircraft Incident',
      feedSummary: 'Russian provocations in Baltic airspace and maritime zone have increased. Drone incursions into NATO territory continue. Risk of miscalculation remains elevated.',
      probability: 0.20,
      confidence: 0.50,
      timeHorizon: '12mo',
      signals: [
        { type: 'military', value: 'Baltic Sea undersea cable sabotage incidents attributed to Russia', weight: 0.65 },
        { type: 'operational', value: 'Russian electronic warfare jamming of GPS in Baltic states', weight: 0.60 },
        { type: 'political', value: 'No direct NATO-Russia conflict escalation hotline active', weight: 0.55 },
      ],
      cascades: [
        { domain: 'political', effect: 'NATO Article 5 invocation debate; emergency SACEUR convening', probability: 0.45 },
        { domain: 'market', effect: 'EUR/USD and European equity selloff on Article 5 speculation', probability: 0.40 },
      ],
      trend: 'elevated',
      priorProbability: 0.18,
      createdAt: now - 6 * DAY,
      updatedAt: now - 2 * DAY,
      perspectives: {
        strategic: 'Both parties have strong de-escalation incentives; risk is miscalculation, not deliberate war.',
        regional: 'Finland and Estonia most exposed to grey-zone provocations given long border with Russia.',
        contrarian: 'NATO enhanced forward presence has successfully deterred escalation since 2022.',
      },
      projections: { h24: 0.20, d7: 0.21, d30: 0.22 },
      simulationAdjustment: 0,
      simPathConfidence: 0.45,
      demotedBySimulation: false,
    },
  ];
}

export const getForecasts: ForecastServiceHandler['getForecasts'] = async (
  _ctx: ServerContext,
  req: GetForecastsRequest,
): Promise<GetForecastsResponse> => {
  try {
    const data = await getCachedJson(REDIS_KEY) as { predictions: Forecast[]; generatedAt: number } | null;
    if (data?.predictions?.length) {
      let forecasts = data.predictions;
      if (req.domain) forecasts = forecasts.filter(f => f.domain === req.domain);
      if (req.region) forecasts = forecasts.filter(f => f.region.toLowerCase().includes(req.region.toLowerCase()));
      return { forecasts, generatedAt: data.generatedAt || 0 };
    }
  } catch { /* fall through to static */ }

  // Self-hosted fallback: return static curated forecasts
  const staticForecasts = buildStaticForecasts();
  let forecasts = staticForecasts;
  if (req.domain) forecasts = forecasts.filter(f => f.domain === req.domain);
  if (req.region) forecasts = forecasts.filter(f => f.region.toLowerCase().includes(req.region.toLowerCase()));

  return { forecasts, generatedAt: Date.now() };
};
