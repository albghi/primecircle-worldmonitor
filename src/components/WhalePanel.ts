/**
 * WhalePanel — On-chain whale transaction feed for BTC, ETH, SOL.
 *
 * Shows real-time large transactions (>$500k), net exchange flows,
 * and stablecoin mint/burn signals.
 */

import { Panel } from './Panel';
import { escapeHtml } from '@/utils/sanitize';
import {
  fetchWhaleTransactions,
  subscribeWhaleWebSocket,
  getStablecoinSignal,
  type WhaleTransaction,
  type WhaleData,
  type WhaleAsset,
  type WhaleSignal,
} from '@/services/whale';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const ASSET_COLOR: Record<WhaleAsset, string> = {
  BTC:  '#f7931a',
  ETH:  '#627eea',
  SOL:  '#9945ff',
  USDT: '#26a17b',
  USDC: '#2775ca',
};

const ASSET_EMOJI: Record<WhaleAsset, string> = {
  BTC:  '₿',
  ETH:  'Ξ',
  SOL:  '◎',
  USDT: '₮',
  USDC: '$',
};

function formatUsd(value: number): string {
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000)     return `$${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000)         return `$${(value / 1_000).toFixed(0)}K`;
  return `$${value.toFixed(0)}`;
}

function formatAmount(amount: number, asset: WhaleAsset): string {
  if (asset === 'BTC') return `${amount.toLocaleString(undefined, { maximumFractionDigits: 2 })} BTC`;
  if (asset === 'ETH') return `${amount.toLocaleString(undefined, { maximumFractionDigits: 0 })} ETH`;
  if (asset === 'SOL') return `${amount.toLocaleString(undefined, { maximumFractionDigits: 0 })} SOL`;
  return `${amount.toLocaleString(undefined, { maximumFractionDigits: 0 })} ${asset}`;
}

function timeAgo(date: Date): string {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60)  return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h`;
}

function signalBadge(signal: WhaleSignal): string {
  if (signal === 'accumulation') {
    return `<span style="background:#27ae6022;color:#2ecc71;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;">ACCUM</span>`;
  }
  if (signal === 'sell_pressure') {
    return `<span style="background:#e74c3c22;color:#e74c3c;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;">SELL</span>`;
  }
  return `<span style="background:#ffffff11;color:#888;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;">MOVE</span>`;
}

function flowArrow(netFlow: number): string {
  if (netFlow > 5_000_000)  return `<span style="color:#e74c3c;font-size:14px;">↑</span>`;
  if (netFlow < -5_000_000) return `<span style="color:#2ecc71;font-size:14px;">↓</span>`;
  return `<span style="color:#888;font-size:14px;">→</span>`;
}

function flowLabel(netFlow: number): string {
  if (netFlow > 5_000_000)  return `<span style="color:#e74c3c;font-size:10px;">Exchange inflow — sell pressure</span>`;
  if (netFlow < -5_000_000) return `<span style="color:#2ecc71;font-size:10px;">Exchange outflow — accumulation</span>`;
  return `<span style="color:#888;font-size:10px;">Neutral</span>`;
}

function renderFlowBar(asset: WhaleAsset, netFlow: number): string {
  const color = ASSET_COLOR[asset];
  const emoji = ASSET_EMOJI[asset];
  return `
    <div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid #ffffff0a;">
      <span style="color:${color};font-size:13px;font-weight:700;min-width:28px;">${emoji}</span>
      <span style="color:#ccc;font-size:11px;min-width:36px;">${asset}</span>
      ${flowArrow(netFlow)}
      <span style="flex:1;">${flowLabel(netFlow)}</span>
      <span style="color:#aaa;font-size:10px;">${formatUsd(Math.abs(netFlow))}</span>
    </div>`;
}

function renderTx(tx: WhaleTransaction): string {
  const color = ASSET_COLOR[tx.asset] ?? '#888';
  const emoji = ASSET_EMOJI[tx.asset] ?? '?';
  const from  = tx.fromLabel ? escapeHtml(tx.fromLabel) : tx.fromAddress ? `${tx.fromAddress.slice(0, 6)}…` : 'Unknown';
  const to    = tx.toLabel   ? escapeHtml(tx.toLabel)   : tx.toAddress   ? `${tx.toAddress.slice(0, 6)}…`   : 'Unknown';
  const link  = tx.blockchainExplorerUrl
    ? `<a href="${tx.blockchainExplorerUrl}" target="_blank" rel="noopener noreferrer" style="color:#aaa;font-size:10px;text-decoration:none;">↗</a>`
    : '';

  return `
    <div style="padding:8px 0;border-bottom:1px solid #ffffff0a;display:grid;grid-template-columns:auto 1fr auto auto;gap:6px;align-items:start;">
      <span style="color:${color};font-size:16px;line-height:1;">${emoji}</span>
      <div>
        <div style="color:#eee;font-size:12px;font-weight:600;">${escapeHtml(formatAmount(tx.amount, tx.asset))}
          <span style="color:#aaa;font-weight:400;"> (${escapeHtml(formatUsd(tx.amountUsd))})</span>
        </div>
        <div style="color:#888;font-size:10px;margin-top:2px;">
          ${escapeHtml(from)} → ${escapeHtml(to)}
        </div>
      </div>
      <div style="text-align:right;">
        ${signalBadge(tx.signal)}
        <div style="color:#666;font-size:10px;margin-top:3px;">${escapeHtml(timeAgo(tx.timestamp))}</div>
      </div>
      <div style="padding-top:2px;">${link}</div>
    </div>`;
}

function renderStablecoinSignal(signal: string): string {
  const map: Record<string, { color: string; label: string; desc: string }> = {
    bullish: { color: '#2ecc71', label: '🟢 BULLISH', desc: 'Stablecoins leaving exchanges — dry powder entering market' },
    bearish: { color: '#e74c3c', label: '🔴 BEARISH', desc: 'Stablecoins entering exchanges — possible sell-off' },
    neutral: { color: '#888',    label: '⚪ NEUTRAL',  desc: 'Stablecoin flows balanced' },
  };
  const entry = map[signal] ?? map['neutral'];
  const { color, label, desc } = entry!;
  return `
    <div style="background:#ffffff08;border-radius:6px;padding:8px 10px;margin-bottom:10px;">
      <div style="color:${color};font-size:11px;font-weight:700;">${label}</div>
      <div style="color:#888;font-size:10px;margin-top:3px;">${desc}</div>
    </div>`;
}

// ─── Panel class ──────────────────────────────────────────────────────────────

export class WhalePanel extends Panel {
  private data: WhaleData | null = null;
  private unsubscribe: (() => void) | null = null;
  /** Most recent transactions received via WebSocket, prepended to feed */
  private liveQueue: WhaleTransaction[] = [];

  constructor() {
    super({
      id: 'whale',
      title: '🐋 Whale Tracker',
      showCount: true,
      infoTooltip:
        'Real-time on-chain large transactions (>$500k) for BTC, ETH and SOL. ' +
        'Shows exchange net flows, accumulation vs sell-pressure signals, ' +
        'and stablecoin mint/burn indicators. Data: Whale Alert API.',
    });
  }

  public async fetchData(): Promise<boolean> {
    this.showLoading();
    try {
      this.data = await fetchWhaleTransactions(['BTC', 'ETH', 'SOL', 'USDT', 'USDC']);
      this.renderPanel();
      this.startLiveFeed();
      return true;
    } catch (e) {
      this.showError(
        e instanceof Error ? e.message : 'Failed to load whale data',
        () => void this.fetchData(),
      );
      return false;
    }
  }

  private startLiveFeed(): void {
    if (this.unsubscribe) this.unsubscribe();
    this.unsubscribe = subscribeWhaleWebSocket((tx) => {
      this.liveQueue.unshift(tx);
      // Keep queue bounded
      if (this.liveQueue.length > 50) this.liveQueue.pop();
      this.renderPanel();
    });
  }

  /** Called when this panel is removed from the layout */
  public destroy(): void {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
  }

  private renderPanel(): void {
    if (!this.data) return;

    const stableSignal = getStablecoinSignal(this.data);

    // Merge live queue with fetched data, deduplicate by id
    const seen = new Set<string>();
    const combined: WhaleTransaction[] = [];
    for (const tx of [...this.liveQueue, ...this.data.transactions]) {
      if (!seen.has(tx.id)) {
        seen.add(tx.id);
        combined.push(tx);
      }
    }

    const btcTxs = combined.filter(t => t.asset === 'BTC');
    const ethTxs = combined.filter(t => t.asset === 'ETH');
    const solTxs = combined.filter(t => t.asset === 'SOL');
    const total  = combined.length;

    this.setCount(total);

    const html = `
      <div style="padding:0 2px;">

        <!-- Net flow summary -->
        <div style="margin-bottom:12px;">
          <div style="color:#aaa;font-size:10px;text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px;">Exchange Net Flows (1h)</div>
          ${renderFlowBar('BTC', this.data.btcNetFlow)}
          ${renderFlowBar('ETH', this.data.ethNetFlow)}
          ${renderFlowBar('SOL', this.data.solNetFlow)}
        </div>

        <!-- Stablecoin signal -->
        <div style="color:#aaa;font-size:10px;text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px;">Stablecoin Signal</div>
        ${renderStablecoinSignal(stableSignal)}

        <!-- BTC feed -->
        ${btcTxs.length > 0 ? `
          <div style="color:#f7931a;font-size:10px;text-transform:uppercase;letter-spacing:.5px;margin:10px 0 4px;">
            ₿ Bitcoin — ${btcTxs.length} tx
          </div>
          ${btcTxs.slice(0, 8).map(renderTx).join('')}
        ` : ''}

        <!-- ETH feed -->
        ${ethTxs.length > 0 ? `
          <div style="color:#627eea;font-size:10px;text-transform:uppercase;letter-spacing:.5px;margin:10px 0 4px;">
            Ξ Ethereum — ${ethTxs.length} tx
          </div>
          ${ethTxs.slice(0, 8).map(renderTx).join('')}
        ` : ''}

        <!-- SOL feed -->
        ${solTxs.length > 0 ? `
          <div style="color:#9945ff;font-size:10px;text-transform:uppercase;letter-spacing:.5px;margin:10px 0 4px;">
            ◎ Solana — ${solTxs.length} tx
          </div>
          ${solTxs.slice(0, 8).map(renderTx).join('')}
        ` : ''}

        ${combined.length === 0 ? `
          <div style="color:#888;font-size:12px;text-align:center;padding:20px 0;">
            No large transactions in the last hour.<br>
            <span style="font-size:10px;">Threshold: >$500k</span>
          </div>
        ` : ''}

        <!-- Footer -->
        <div style="color:#555;font-size:9px;text-align:right;margin-top:12px;padding-top:6px;border-top:1px solid #ffffff0a;">
          Updated ${this.data.lastUpdated.toLocaleTimeString()} · Whale Alert API
        </div>
      </div>`;

    this.setContent(html);
  }
}
