import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  NotImplementedException,
  Optional,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard } from '../lib/api-key.guard';
import { ENGINE_MODE, EngineMode } from '../lib/engine-mode';
import { KlineStoreService } from '../engine/kline_store.service';
import { TickerCacheService } from '../engine/ticker_cache.service';
import { SessionStateService } from '../engine/session_state.service';
import {
  BnfMarketRegime,
  BnfVolatilityTier,
} from '../engine/bnf-mean-reversion.util';
import {
  BNF_CRYPTO_UNIVERSE,
  fetchLiveBnfCryptoScan,
} from '../engine/bnf-live-scanner.util';

const ALLOWED_SYMBOL_RE = /^[A-Z0-9]{2,20}$/;

@Controller('api/bnf')
@UseGuards(ApiKeyGuard)
export class BnfController {
  constructor(
    private readonly klineStore: KlineStoreService,
    private readonly tickerCache: TickerCacheService,
    private readonly sessionState: SessionStateService,
    @Optional() @Inject(ENGINE_MODE) private readonly engineMode?: EngineMode | null,
  ) {}

  @Get('scan')
  async scan(@Query() q: Record<string, string | undefined>) {
    const source = String(q?.source || 'demo').toLowerCase();

    // Zero outbound calls unless user explicitly opts into live market data
    if (source !== 'live') {
      return {
        summary: {
          totalScanned: 0,
          universeSize: BNF_CRYPTO_UNIVERSE.length,
          exhaustionReadyCount: 0,
          oversoldWaitCount: 0,
          approachingCount: 0,
          sectorLaggardCount: 0,
          activeSurgeSectors: 0,
          maPeriod: Math.max(5, Math.min(200, Math.round(Number(q?.maPeriod) || 25))),
          timeframe: ['1h', '4h', '1d'].includes(String(q?.timeframe)) ? String(q?.timeframe) : '1d',
          marketRegime: ['bull', 'neutral', 'bear', 'panic'].includes(String(q?.marketRegime))
            ? String(q?.marketRegime)
            : 'bull',
          baseThresholdPct: Math.max(2, Math.min(80, Math.abs(Number(q?.baseThresholdPct) || 20))),
          updatedAt: Date.now(),
          dataOrigin: 'synthetic' as const,
          sourceMode: 'demo' as const,
        },
        candidates: [],
        sectorGroups: [],
      };
    }

    try {
      return await fetchLiveBnfCryptoScan(
        {
          maPeriod: q?.maPeriod ? Number(q.maPeriod) : undefined,
          baseThresholdPct: q?.baseThresholdPct ? Number(q.baseThresholdPct) : undefined,
          marketRegime: typeof q?.marketRegime === 'string' ? (q.marketRegime as BnfMarketRegime) : undefined,
          volatilityTier: typeof q?.volatilityTier === 'string'
            ? (q.volatilityTier as BnfVolatilityTier | 'auto')
            : 'auto',
          useRegimeAdjustments: q?.useRegimeAdjustments !== 'false',
          minRvol: q?.minRvol ? Number(q.minRvol) : undefined,
          minLowerWickPct: q?.minLowerWickPct ? Number(q.minLowerWickPct) : undefined,
          slBufferPct: q?.slBufferPct !== undefined ? Number(q.slBufferPct) : undefined,
          exitTargetDevPct: q?.exitTargetDevPct !== undefined ? Number(q.exitTargetDevPct) : undefined,
          timeframe: typeof q?.timeframe === 'string' ? q.timeframe : '1d',
          leaderSurgePct: q?.leaderSurgePct ? Number(q.leaderSurgePct) : undefined,
          refresh: q?.refresh === 'true' || q?.refresh === '1',
        },
        {
          // Reuse engine RAM buffers first (0 REST weight)
          getBufferedCandles: (symbol, timeframe, minCount) => {
            const raw = this.klineStore.getRawCandles(symbol, timeframe);
            if (!Array.isArray(raw) || raw.length < minCount) return null;
            return raw;
          },
          getTickerMeta: (symbol) => {
            const ticker = this.tickerCache.getTicker(symbol);
            if (!ticker) return null;
            const refPrice = Number(ticker.mark_price ?? ticker.price ?? 0);
            const open24h = Number(ticker.open_24h ?? 0);
            const changePct = open24h > 0 && refPrice > 0
              ? Number((((refPrice - open24h) / open24h) * 100).toFixed(2))
              : undefined;
            return {
              volume24h: Number(ticker.volume_24h || 0) || undefined,
              changePct,
            };
          },
          shouldSkipRestFetch: () => {
            if (this.sessionState.isBanned()) {
              return 'Binance API is temporarily banned; paused BNF live scan to protect the account.';
            }
            if (this.sessionState.isGeoBlocked()) {
              return 'Binance API is geo-restricted from this server region.';
            }
            const rl = this.sessionState.getBinanceRateLimit();
            const limit = Math.max(1, Number(rl.weight_limit || rl.limit || 2400));
            const used = Number(rl.used_weight_1m || 0);
            if (used >= limit * 0.7) {
              return `Deferred live BNF scan because API weight is ${used}/${limit} (≥70%).`;
            }
            return null;
          },
        },
      );
    } catch (err: any) {
      const status = Number(err?.statusCode) === 503 ? HttpStatus.SERVICE_UNAVAILABLE : HttpStatus.INTERNAL_SERVER_ERROR;
      throw new HttpException(
        {
          error: err?.message || 'Failed to execute live BNF scan.',
          code: err?.code || 'BNF_SCAN_ERROR',
        },
        status,
      );
    }
  }

  @Post('paper-order')
  createPaperOrder(@Body() body: Record<string, unknown>) {
    if (this.engineMode && this.engineMode !== 'paper') {
      throw new BadRequestException('BNF paper orders are only allowed when the paper engine is active.');
    }

    const symbol = String(body?.symbol || '').trim().toUpperCase();
    const entryPrice = Number(body?.entryPrice);
    const stopLossPrice = Number(body?.stopLossPrice);
    const quantity = Number(body?.quantity);
    if (!ALLOWED_SYMBOL_RE.test(symbol)) {
      throw new BadRequestException('Invalid symbol format.');
    }
    if (
      !Number.isFinite(entryPrice) || entryPrice <= 0 ||
      !Number.isFinite(stopLossPrice) || stopLossPrice <= 0 ||
      stopLossPrice >= entryPrice ||
      !Number.isFinite(quantity) || quantity <= 0
    ) {
      throw new BadRequestException('Valid symbol, entryPrice > stopLossPrice > 0, and quantity > 0 are required.');
    }

    throw new NotImplementedException(
      'Direct BNF paper orders are not enabled on this backend engine. Use Apply Preset to trade BNF setups through the risk engine.',
    );
  }
}
