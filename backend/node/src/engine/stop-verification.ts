// Independent of the execution watchdog: never adopt, cancel or replace an order.
type Position = { symbol: string; amount: number };
type Order = Record<string, unknown>;
type Status = 'verified' | 'missing' | 'partial' | 'unknown';
export type StopResult = Position & { status: Status; trigger?: number; reason?: string };
export type StopReport = { checkedAt: number; positions: StopResult[]; accountWarning?: string; warning?: string };
const yes = (value: unknown) => value === true || value === 'true';

export function checkStop(position: Position, orders: Order[]): StopResult {
  const { symbol, amount } = position;
  const side = amount > 0 ? 'SELL' : 'BUY';
  let partial = false;
  let uncertain = false;
  for (const o of orders) {
    if (o.symbol !== symbol || o.side !== side) continue;
    const type = o.orderType ?? o.type;
    if (type !== 'STOP_MARKET' && type !== 'STOP') {
      if (!type || type === 'TRAILING_STOP_MARKET') uncertain = true;
      continue;
    }
    const status = o.algoStatus ?? o.status;
    if (status !== 'NEW' && status !== 'PARTIALLY_FILLED') {
      if (!['EXPIRED', 'CANCELED', 'FILLED', 'REJECTED'].includes(String(status))) uncertain = true;
      continue;
    }
    const trigger = Number(o.triggerPrice ?? o.stopPrice);
    if (o.positionSide !== 'BOTH' || !(o.algoId || o.orderId) || !Number.isFinite(trigger) || trigger <= 0) {
      uncertain = true;
      continue;
    }
    if (yes(o.closePosition)) return { ...position, trigger, status: 'verified' };
    if (!yes(o.reduceOnly)) continue;
    const remaining = Number(o.origQty ?? o.quantity) - Number(o.executedQty ?? (status === 'NEW' ? 0 : NaN));
    if (!Number.isFinite(remaining)) uncertain = true;
    else if (remaining >= Math.abs(amount)) return { ...position, trigger, status: 'verified' };
    else if (remaining > 0) partial = true;
  }
  // Do not sum overlapping stops at different triggers or infer protection from local IDs.
  return { ...position, status: uncertain ? 'unknown' : partial ? 'partial' : 'missing' };
}

export class StopVerification {
  private revision = 0;
  private due = 0;
  private nextAllowed = 0;
  private pending?: Promise<StopReport>;
  private previous = new Map<string, Status>();
  private lastWarning?: string;
  report?: StopReport;
  readonly amounts = new Map<string, number>();
  constructor(
    private readonly read: (symbol: string, amount: number) => Promise<Order[]>,
    private readonly unavailable: () => string | undefined,
    private readonly publish: (report: StopReport, alerts: string[]) => void,
  ) {}

  private accountWarning?: string;
  streamInterrupted() {
    this.accountWarning = 'Account stream interrupted. Check Binance for positions missed during the gap. Only known positions are listed.';
    this.changed();
  }

  changed() {
    this.revision++;
    this.report = undefined;
    // Allow a cancel/replace pair to settle without delaying emergency execution.
    if (!this.due) this.due = Date.now() + 3000;
  }

  update(symbol: string, amount: number) {
    if ((this.amounts.get(symbol) ?? 0) === amount) return;
    if (amount === 0) this.amounts.delete(symbol);
    else this.amounts.set(symbol, amount);
    this.changed();
  }

  tick(connected: boolean) {
    if (connected !== this.connected) {
      this.connected = connected;
      this.changed();
    }
    if (this.due && Date.now() >= Math.max(this.due, this.nextAllowed)) return this.verify();
  }
  private connected = false;

  verify(): Promise<StopReport> {
    if (this.pending) return this.pending;
    if (Date.now() < this.nextAllowed) {
      return Promise.resolve(this.report ?? { checkedAt: Date.now(), positions: [], warning: 'Positions or orders changed. Rechecking shortly.' });
    }
    this.due = 0;
    this.nextAllowed = Date.now() + 15000;
    this.pending = this.run().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async run() {
    const revision = this.revision;
    const positions: StopResult[] = [];
    let warning = this.unavailable();
    for (const [symbol, amount] of [...this.amounts]) {
      if (revision !== this.revision) break;
      const pos = { symbol, amount };
      if (warning || !Number.isFinite(amount)) {
        positions.push({ ...pos, status: 'unknown' });
        continue;
      }
      try {
        const orders = await this.read(symbol, amount);
        positions.push(checkStop(pos, orders));
      } catch {
        positions.push({ ...pos, status: 'unknown', reason: 'Order lookup unavailable' });
      }
    }
    warning = this.unavailable() || warning;
    if (revision !== this.revision) {
      return { checkedAt: Date.now(), positions: [], warning: 'Positions or orders changed. Rechecking shortly.' };
    }
    const alerts: string[] = [];
    const notice = warning || this.accountWarning;
    if (notice && notice !== this.lastWarning) alerts.push(notice);
    this.lastWarning = notice;
    const current = new Map<string, Status>();
    for (const row of positions) {
      if (warning) { row.status = 'unknown'; delete row.trigger; }
      current.set(row.symbol, row.status);
      if (!warning && row.status !== 'verified' && this.previous.get(row.symbol) !== row.status) {
        alerts.push(row.symbol + ': ' + ({ missing: 'No matching protective stop', partial: 'No single stop covers the full position', unknown: 'Stop could not be verified' })[row.status]);
      }
    }
    this.previous = current;
    const report = { checkedAt: Date.now(), positions, warning, accountWarning: this.accountWarning };
    this.report = report;
    this.publish(report, alerts);
    return report;
  }
}
