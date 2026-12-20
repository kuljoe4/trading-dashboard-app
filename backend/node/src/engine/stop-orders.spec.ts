import { OrderManagerService } from './orderManager';
import { checkStop } from './stop-verification';

describe('Binance stop-only reads', () => {
  const position = { symbol: 'TESTUSDT', amount: -5 };
  const algo = { symbol: position.symbol, side: 'BUY', orderType: 'STOP_MARKET', algoId: 42,
    positionSide: 'BOTH', algoStatus: 'NEW', closePosition: true, triggerPrice: '55' };
  function fixture() {
    const restAPI = {
      currentAllAlgoOpenOrders: jest.fn().mockResolvedValue({ data: async () => ({ orders: [algo] }) }),
      currentAllOpenOrders: jest.fn().mockResolvedValue({ data: async () => [] }),
    };
    const state = { isRateLimited: jest.fn().mockReturnValue(false), realTimeOrders: new Map() };
    const service = Object.assign(Object.create(OrderManagerService.prototype), {
      sessionState: state, binanceClient: { restAPI }, paperMode: false,
    });
    const read = () => service.readStopOrders(position.symbol, position.amount);
    return { restAPI, state, service, read };
  }

  it('uses one symbol-scoped query when a full Algo stop exists and leaves the trading cache alone', async () => {
    const { restAPI, read, state } = fixture();
    expect(checkStop(position, await read()).status).toBe('verified');
    expect(restAPI.currentAllAlgoOpenOrders).toHaveBeenCalledWith({ symbol: position.symbol });
    expect(restAPI.currentAllOpenOrders).not.toHaveBeenCalled();
    expect(state.realTimeOrders.size).toBe(0);
  });

  it('checks the standard endpoint before reporting missing protection', async () => {
    const { restAPI, read } = fixture();
    restAPI.currentAllAlgoOpenOrders.mockResolvedValue({ data: async () => [] });
    expect(checkStop(position, await read()).status).toBe('missing');
    expect(restAPI.currentAllOpenOrders).toHaveBeenCalledWith({ symbol: position.symbol });
  });

  it('refuses incomplete responses, throttled calls and paper sessions', async () => {
    const { restAPI, read, state, service } = fixture();
    restAPI.currentAllAlgoOpenOrders.mockResolvedValue({ data: async () => ({}) });
    await expect(read()).rejects.toThrow();
    state.isRateLimited.mockReturnValueOnce(true);
    await expect(read()).rejects.toThrow();
    service.paperMode = true;
    await expect(read()).rejects.toThrow();
    expect(restAPI.currentAllAlgoOpenOrders).toHaveBeenCalledTimes(1);
  });
});
