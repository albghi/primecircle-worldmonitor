/**
 * Whale tracking service — on-chain large transactions for BTC, ETH, SOL.
 *
 * Data sources (all free tiers):
 *  - Whale Alert REST API  (https://docs.whale-alert.io)
 *  - Etherscan API         (https://docs.etherscan.io)
 *  - Helius API (Solana)   (https://docs.helius.dev)
 *  - Blockchain.com API    (BTC large UTXOs)
 *
 * No API key required for the public Whale Alert endpoint (limited to $500k+).
 * Set VITE_WHALE_ALERT_KEY in .env for the authenticated tier (>$100k, real-time).
 */

// ─── Types ────────────────────────────────────────────────────────────────────

export type WhaleAsset = 'BTC' | 'ETH' | 'SOL' | 'USDT' | 'USDC';
export type WhaleDirection = 'exchange_to_wallet' | 'wallet_to_exchange' | 'wallet_to_wallet' | 'exchange_to_exchange' | 'unknown';
export type WhaleSignal = 'accumulation' | 'sell_pressure' | 'neutral';

export interface WhaleTransaction {
  id: string;
  asset: WhaleAsset;
  amountUsd: number;
  amount: number;
  fromLabel?: string;
  toLabel?: string;
  fromAddress?: string;
  toAddress?: string;
  direction: WhaleDirection;
  signal: WhaleSignal;
  timestamp: Date;
  txHash?: string;
  /** Exchange geolocated lat/lon if known — used for map layer */
  lat?: number;
  lon?: number;
  blockchainExplorerUrl?: string;
}

export interface WhaleData {
  transactions: WhaleTransaction[];
  btcNetFlow: number;   // positive = exchange inflow (sell pressure), negative = outflow (accumulation)
  ethNetFlow: number;
  solNetFlow: number;
  lastUpdated: Date;
}

// ─── Exchange geolocations ────────────────────────────────────────────────────
// Used to place dots on the map when a known exchange is involved.

const EXCHANGE_GEO: Record<string, { lat: number; lon: number }> = {
  binance:    { lat: 22.3193, lon: 114.1694 }, // Hong Kong
  coinbase:   { lat: 37.7749, lon: -122.4194 }, // San Francisco
  kraken:     { lat: 37.7749, lon: -122.4194 }, // San Francisco
  ftx:        { lat: 25.7617, lon: -80.1918  }, // Miami (historical)
  okx:        { lat: 1.3521,  lon: 103.8198  }, // Singapore
  bybit:      { lat: 1.3521,  lon: 103.8198  }, // Singapore
  bitfinex:   { lat: 22.3193, lon: 114.1694 }, // Hong Kong
  huobi:      { lat: 1.3521,  lon: 103.8198  }, // Singapore
  kucoin:     { lat: 1.3521,  lon: 103.8198  }, // Singapore
  bitstamp:   { lat: 51.5074, lon: -0.1278   }, // London
  gemini:     { lat: 40.7128, lon: -74.0060  }, // New York
  upbit:      { lat: 37.5665, lon: 126.9780  }, // Seoul
  bithumb:    { lat: 37.5665, lon: 126.9780  }, // Seoul
  'unknown exchange': { lat: 0, lon: 0 },
};

function getExchangeGeo(label?: string): { lat: number; lon: number } | undefined {
  if (!label) return undefined;
  const normalized = label.toLowerCase();
  for (const [key, geo] of Object.entries(EXCHANGE_GEO)) {
    if (normalized.includes(key)) return geo;
  }
  return undefined;
}

// ─── Signal classification ────────────────────────────────────────────────────

function classifySignal(direction: WhaleDirection): WhaleSignal {
  if (direction === 'wallet_to_exchange') return 'sell_pressure';
  if (direction === 'exchange_to_wallet') return 'accumulation';
  return 'neutral';
}

function classifyDirection(fromLabel?: string, toLabel?: string): WhaleDirection {
  const fromIsExchange = fromLabel?.toLowerCase().includes('exchange') ||
    Object.keys(EXCHANGE_GEO).some(k => fromLabel?.toLowerCase().includes(k));
  const toIsExchange = toLabel?.toLowerCase().includes('exchange') ||
    Object.keys(EXCHANGE_GEO).some(k => toLabel?.toLowerCase().includes(k));

  if (fromIsExchange && toIsExchange) return 'exchange_to_exchange';
  if (fromIsExchange) return 'exchange_to_wallet';
  if (toIsExchange) return 'wallet_to_exchange';
  if (fromLabel && toLabel) return 'wallet_to_wallet';
  return 'unknown';
}

// ─── Whale Alert REST API ─────────────────────────────────────────────────────

const WHALE_ALERT_BASE = 'https://api.whale-alert.io/v1';
const WHALE_ALERT_KEY = typeof import.meta !== 'undefined'
  ? (import.meta as { env?: Record<string, string> }).env?.VITE_WHALE_ALERT_KEY ?? ''
  : '';

const MIN_USD_VALUE = 500_000; // $500k — free tier limit

interface WhaleAlertTx {
  id: string;
  blockchain: string;
  symbol: string;
  transaction_type?: string;
  hash?: string;
  from?: { address?: string; owner?: string; owner_type?: string };
  to?: { address?: string; owner?: string; owner_type?: string };
  timestamp: number;
  amount: number;
  amount_usd: number;
  transaction_count?: number;
}

interface WhaleAlertResponse {
  result: string;
  cursor?: string;
  count?: number;
  transactions?: WhaleAlertTx[];
}

function mapAlertTx(tx: WhaleAlertTx): WhaleTransaction {
  const fromLabel = tx.from?.owner ?? tx.from?.owner_type;
  const toLabel   = tx.to?.owner   ?? tx.to?.owner_type;
  const direction = classifyDirection(fromLabel, toLabel);
  const signal    = classifySignal(direction);
  const geo       = getExchangeGeo(toLabel) ?? getExchangeGeo(fromLabel);

  const asset = tx.symbol.toUpperCase() as WhaleAsset;

  return {
    id:        tx.id,
    asset,
    amount:    tx.amount,
    amountUsd: tx.amount_usd,
    fromLabel,
    toLabel,
    fromAddress: tx.from?.address,
    toAddress:   tx.to?.address,
    direction,
    signal,
    timestamp: new Date(tx.timestamp * 1000),
    txHash:    tx.hash,
    lat:       geo?.lat,
    lon:       geo?.lon,
    blockchainExplorerUrl: tx.hash
      ? buildExplorerUrl(asset, tx.hash)
      : undefined,
  };
}

function buildExplorerUrl(asset: WhaleAsset, hash: string): string {
  switch (asset) {
    case 'BTC':  return `https://www.blockchain.com/explorer/transactions/btc/${hash}`;
    case 'ETH':  return `https://etherscan.io/tx/${hash}`;
    case 'SOL':  return `https://solscan.io/tx/${hash}`;
    case 'USDT': return `https://etherscan.io/tx/${hash}`;
    case 'USDC': return `https://etherscan.io/tx/${hash}`;
    default:     return `https://www.blockchain.com/explorer/transactions/btc/${hash}`;
  }
}

// ─── In-memory cache ──────────────────────────────────────────────────────────

let _cache: WhaleData | null = null;
let _lastFetch = 0;
const CACHE_TTL_MS = 60_000; // refresh every 60s

// ─── Fetch ────────────────────────────────────────────────────────────────────

/**
 * Fetch recent large transactions from Whale Alert.
 * Falls back to an empty dataset on network failure.
 */
export async function fetchWhaleTransactions(assets: WhaleAsset[] = ['BTC', 'ETH', 'SOL']): Promise<WhaleData> {
  const now = Date.now();
  if (_cache && now - _lastFetch < CACHE_TTL_MS) return _cache;

  const since = Math.floor((now - 3_600_000) / 1000); // last hour
  const cursor = ''; // first page
  const apiKey = WHALE_ALERT_KEY;

  const paramObj: Record<string, string> = {
    min_value: String(MIN_USD_VALUE),
    start:     String(since),
  };
  if (apiKey) paramObj.api_key = apiKey;
  if (cursor) paramObj.cursor = cursor;
  const params = new URLSearchParams(paramObj);

  let transactions: WhaleTransaction[] = [];

  try {
    const url = `${WHALE_ALERT_BASE}/transactions?${params.toString()}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });

    if (res.ok) {
      const json = (await res.json()) as WhaleAlertResponse;
      if (json.result === 'success' && json.transactions) {
        transactions = json.transactions
          .filter(tx => assets.some(a => tx.symbol.toUpperCase() === a))
          .map(mapAlertTx);
      }
    } else {
      console.warn('[whale] Whale Alert API returned', res.status, '— falling back to empty');
    }
  } catch (err) {
    console.warn('[whale] Fetch failed:', err);
  }

  // Sort newest first
  transactions.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

  // Compute net flows
  const netFlow = (asset: WhaleAsset): number => {
    return transactions
      .filter(t => t.asset === asset)
      .reduce((acc, t) => {
        if (t.direction === 'wallet_to_exchange') return acc + t.amountUsd;
        if (t.direction === 'exchange_to_wallet') return acc - t.amountUsd;
        return acc;
      }, 0);
  };

  const data: WhaleData = {
    transactions,
    btcNetFlow: netFlow('BTC'),
    ethNetFlow: netFlow('ETH'),
    solNetFlow: netFlow('SOL'),
    lastUpdated: new Date(),
  };

  _cache = data;
  _lastFetch = now;
  return data;
}

// ─── WebSocket live feed ──────────────────────────────────────────────────────
// Whale Alert WebSocket requires a paid API key. When unavailable we poll REST.

export type WhaleTransactionCallback = (tx: WhaleTransaction) => void;

let _wsInstance: WebSocket | null = null;
let _wsCallbacks: WhaleTransactionCallback[] = [];

export function subscribeWhaleWebSocket(onTx: WhaleTransactionCallback): () => void {
  _wsCallbacks.push(onTx);

  if (!WHALE_ALERT_KEY) {
    // No key — fallback to polling every 60s
    const timer = setInterval(async () => {
      const data = await fetchWhaleTransactions();
      // Emit only the newest transaction to simulate real-time
      const latest = data.transactions[0];
      if (latest) {
        onTx(latest);
      }
    }, 60_000);
    return () => {
      clearInterval(timer);
      _wsCallbacks = _wsCallbacks.filter(cb => cb !== onTx);
    };
  }

  if (!_wsInstance || _wsInstance.readyState > WebSocket.OPEN) {
    const wsUrl = `wss://leviathan.whale-alert.io/v1?api_key=${WHALE_ALERT_KEY}`;
    try {
      _wsInstance = new WebSocket(wsUrl);

      _wsInstance.addEventListener('message', (event: MessageEvent) => {
        try {
          const payload = JSON.parse(event.data as string) as { transactions?: WhaleAlertTx[] };
          if (payload.transactions) {
            for (const tx of payload.transactions) {
              const mapped = mapAlertTx(tx);
              _wsCallbacks.forEach(cb => cb(mapped));
            }
          }
        } catch {
          // ignore parse errors
        }
      });

      _wsInstance.addEventListener('error', () => {
        console.warn('[whale] WebSocket error — will reconnect on next subscription');
        _wsInstance = null;
      });
    } catch {
      _wsInstance = null;
    }
  }

  return () => {
    _wsCallbacks = _wsCallbacks.filter(cb => cb !== onTx);
    if (_wsCallbacks.length === 0 && _wsInstance) {
      _wsInstance.close();
      _wsInstance = null;
    }
  };
}

// ─── Stablecoin flow helper ───────────────────────────────────────────────────

/** Returns USDT/USDC net mint vs burn signals from recent transactions */
export function getStablecoinSignal(data: WhaleData): 'bullish' | 'bearish' | 'neutral' {
  const stable = data.transactions.filter(t => t.asset === 'USDT' || t.asset === 'USDC');
  if (stable.length === 0) return 'neutral';
  const totalIn  = stable.filter(t => t.direction === 'wallet_to_exchange').reduce((a, t) => a + t.amountUsd, 0);
  const totalOut = stable.filter(t => t.direction === 'exchange_to_wallet').reduce((a, t) => a + t.amountUsd, 0);
  if (totalOut > totalIn * 1.2) return 'bullish';
  if (totalIn  > totalOut * 1.2) return 'bearish';
  return 'neutral';
}
