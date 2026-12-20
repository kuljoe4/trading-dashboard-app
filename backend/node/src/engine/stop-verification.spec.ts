import { checkStop, StopVerification } from './stop-verification';

const pos = { symbol: 'BTCUSDT', amount: 2 };
const algo = { symbol: pos.symbol, algoId: '123', algoStatus: 'NEW', orderType: 'STOP_MARKET',
  algoType: 'CONDITIONAL', triggerPrice: '90', side: 'SELL', positionSide: 'BOTH', closePosition: true };
const standard = { symbol: pos.symbol, orderId: '456', status: 'NEW', type: 'STOP_MARKET',
  stopPrice: '110', side: 'BUY', positionSide: 'BOTH', reduceOnly: 'true', origQty: '2' };

describe('Live stop verification', () => {
  it('checks algorithmic close-all stops and standard short stops', () => {
    expect(checkStop(pos, [algo])).toMatchObject({ status: 'verified', trigger: 90 });
    expect(checkStop({ ...pos, amount: -2 }, [standard])).toMatchObject({ status: 'verified', trigger: 110 });
  });
  it.each([{ side: 'BUY' }, { symbol: 'OTHER' }, { algoStatus: 'CANCELED' },
    { orderType: 'TAKE_PROFIT_MARKET' }, { closePosition: false }])('rejects %j', override => {
    expect(checkStop(pos, [{ ...algo, ...override }]).status).toBe('missing');
  });
  it('does not certify missing triggers, untyped conditionals or hedge mode', () => {
    for (const override of [{ triggerPrice: '0' }, { orderType: undefined }, { positionSide: 'LONG' }]) {
      expect(checkStop(pos, [{ ...algo, ...override }]).status).toBe('unknown');
    }
  });
  it('requires full remaining quantity on a single order', () => {
    const part = { ...standard, side: 'SELL', executedQty: '1' };
    expect(checkStop(pos, [part, part]).status).toBe('partial');
  });
  it('coalesces callers, deduplicates alerts and never polls a quiet account', async () => {
    jest.useFakeTimers();
    try {
      const read = jest.fn().mockResolvedValue([]);
      const publish = jest.fn();
      const audit = new StopVerification(read, () => undefined, publish);
      audit.update(pos.symbol, 2);
      audit.tick(true);
      jest.advanceTimersByTime(3100);
      await Promise.all([audit.tick(true), audit.verify(), audit.verify()]);
      expect(read).toHaveBeenCalledTimes(1);
      expect(publish.mock.calls[0][1][0]).toContain('BTCUSDT');
      jest.advanceTimersByTime(60000);
      await audit.tick(true);
      expect(read).toHaveBeenCalledTimes(1);
      await audit.verify();
      expect(publish.mock.calls[1][1]).toEqual([]);
      audit.update(pos.symbol, 0);
      jest.advanceTimersByTime(16000);
      await audit.tick(true);
      expect(audit.report?.positions).toEqual([]);
    } finally { jest.useRealTimers(); }
  });
  it('keeps failed reads unknown and checks the next symbol', async () => {
    const audit = new StopVerification(jest.fn().mockRejectedValueOnce(new Error()).mockResolvedValue([algo]), () => undefined, jest.fn());
    audit.update('OTHER', -3);
    audit.update(pos.symbol, 2);
    expect((await audit.verify()).positions.map(row => row.status)).toEqual(['unknown', 'verified']);
  });
  it('suppresses stale results on a change during a lookup', async () => {
    const publish = jest.fn();
    const audit = new StopVerification(async () => { audit.changed(); return [algo]; }, () => undefined, publish);
    audit.update(pos.symbol, 2);
    expect((await audit.verify()).warning).toBeTruthy();
    expect(publish).not.toHaveBeenCalled();
  });
  it('warns about missed positions after reconnect while checking known stops', async () => {
    const publish = jest.fn();
    const audit = new StopVerification(async () => [], () => undefined, publish);
    audit.update(pos.symbol, 2);
    audit.streamInterrupted();
    const result = await audit.verify();
    expect(result.accountWarning).toContain('interrupted');
    expect(result.positions[0].status).toBe('missing');
    expect(publish.mock.calls[0][1]).toHaveLength(2);
  });
  it('does not issue requests on a disconnected stream', async () => {
    const read = jest.fn();
    const audit = new StopVerification(read, () => 'offline', jest.fn());
    audit.update(pos.symbol, 2);
    expect((await audit.verify()).positions[0].status).toBe('unknown');
    expect(read).not.toHaveBeenCalled();
  });
});
