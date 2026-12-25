import {
  Controller,
  Post,
  Get,
  Body,
  Patch,
  Delete,
  Param,
  ParseUUIDPipe,
  Query,
  BadRequestException,
  UseGuards,
  Req,
  Res,
  PipeTransform,
  Injectable,
  ArgumentMetadata,
} from "@nestjs/common";
import { Request, Response } from "express";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { SessionService } from "./session.service";
import { BacktestService, RunBacktestDto } from "../engine/backtest.service";
import { SmartOptimizerService, RunOptimizationDto } from "../engine/smart-optimizer.service";
import { ApiKeyGuard } from "../lib/api-key.guard";
import { SessionConfig, retainExplicitKeys } from "../models/SessionConfig";
import { StartSessionDto, UpdateSessionDto, UpdateTradeConfigDto, AdoptPositionDto, BackfillKlinesDto, CreatePromotionEventDto } from "./dto/session.dto";
import { PauseSessionDto } from "./dto/pause-session.dto";
import { extractIp } from "../lib/throttle";
import { formatValidationErrors } from "../lib/logger";

@Injectable()
export class LimitPipe implements PipeTransform<any, number | undefined> {
  constructor(private readonly maxLimit: number = 1000) {}
  transform(value: any, metadata: ArgumentMetadata): number | undefined {
    if (value === undefined || value === null || value === "") return undefined;

    // NestJS ValidationPipe with transform: true might convert query params to numbers BEFORE our custom pipe runs.
    const strValue = String(value);

    if (strValue.length > 10 || !/^\d+$/.test(strValue)) {
      throw new BadRequestException("Invalid limit format. Must be a positive integer.");
    }
    const parsed = parseInt(strValue, 10);
    if (isNaN(parsed) || parsed < 1 || parsed > this.maxLimit) {
      throw new BadRequestException(`Limit must be between 1 and ${this.maxLimit}`);
    }
    return parsed;
  }
}

@Injectable()
export class SessionIdPipe implements PipeTransform<any, string | undefined> {
  transform(value: any, metadata: ArgumentMetadata): string | undefined {
    if (value === undefined || value === null || value === "") return undefined;
    if (value === "all") return value;
    if (typeof value !== "string" || value.length > 50) {
      throw new BadRequestException("Invalid sessionId format");
    }
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
    if (!isUuid) {
      throw new BadRequestException("Invalid sessionId format");
    }
    return value;
  }
}

@Injectable()
export class ModePipe implements PipeTransform<any, string> {
  transform(value: any, metadata: ArgumentMetadata): string {
    const mode = value || "paper";
    if (typeof mode !== "string" || mode.length > 20 || !["paper", "testnet", "live"].includes(mode)) {
      throw new BadRequestException("Invalid mode. Must be one of: paper, testnet, live");
    }
    return mode;
  }
}

@Controller("session")
@UseGuards(ApiKeyGuard)
export class SessionController {
  constructor(
    private readonly sessionService: SessionService,
    private readonly backtestService: BacktestService,
    private readonly smartOptimizerService: SmartOptimizerService,
  ) {}

  @Post("backfill-klines")
  async backfillKlines(@Body() body: BackfillKlinesDto) {
    const dto = plainToInstance(BackfillKlinesDto, body || {});
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length > 0) {
      const detailedErrors = formatValidationErrors(errors);
      throw new BadRequestException({
        message: "Invalid backfill parameters",
        detail: detailedErrors,
      });
    }

    try {
      return await this.sessionService.forceBackfillKlines(dto.symbol, dto.interval);
    } catch (err: any) {
      throw new BadRequestException(err.message || "Failed to backfill candles");
    }
  }

  @Get("klines")
  async getKlines(
    @Query("symbol") symbol?: string,
    @Query("interval") interval?: string,
    @Query("limit") limit?: string,
    @Query("startTime") startTime?: string,
    @Query("endTime") endTime?: string,
  ) {
    const cleanSymbol = String(symbol || "").trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,24}$/.test(cleanSymbol)) {
      throw new BadRequestException("Invalid symbol parameter");
    }
    const ALLOWED_INTERVALS = new Set([
      "1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "8h", "12h", "1d",
    ]);
    const cleanInterval = String(interval || "15m").trim();
    if (!ALLOWED_INTERVALS.has(cleanInterval)) {
      throw new BadRequestException("Invalid kline interval");
    }
    const parsedLimit = limit !== undefined ? Number(limit) : 120;
    const boundedLimit = Number.isFinite(parsedLimit)
      ? Math.min(250, Math.max(20, Math.floor(parsedLimit)))
      : 120;
    const parsedStart = startTime !== undefined && startTime !== "" ? Number(startTime) : undefined;
    const parsedEnd = endTime !== undefined && endTime !== "" ? Number(endTime) : undefined;
    if (parsedStart !== undefined && (!Number.isFinite(parsedStart) || parsedStart <= 0)) {
      throw new BadRequestException("Invalid startTime parameter");
    }
    if (parsedEnd !== undefined && (!Number.isFinite(parsedEnd) || parsedEnd <= 0)) {
      throw new BadRequestException("Invalid endTime parameter");
    }
    return this.sessionService.getKlinesOnDemand({
      symbol: cleanSymbol,
      interval: cleanInterval,
      limit: boundedLimit,
      startTime: parsedStart,
      endTime: parsedEnd,
    });
  }

  @Get("macd-ranks")
  getMacdRanks(
    @Query("interval") interval?: string,
    @Query("mode") mode?: string,
    @Query("minScore") minScore?: string,
    @Query("pivotWindow") pivotWindow?: string,
    @Query("limit") limit?: string,
    @Query("symbols") symbols?: string,
    @Query("direction") direction?: string,
  ) {
    const ALLOWED_INTERVALS = new Set([
      "1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "8h", "12h", "1d",
    ]);
    const cleanInterval = String(interval || "15m").trim();
    if (!ALLOWED_INTERVALS.has(cleanInterval)) {
      throw new BadRequestException("Invalid kline interval");
    }

    const ALLOWED_MODES = new Set(["all", "both", "regular", "hidden", "convergence"]);
    const cleanMode = String(mode || "all").trim().toLowerCase();
    if (!ALLOWED_MODES.has(cleanMode)) {
      throw new BadRequestException("Invalid MACD pattern mode");
    }

    const dirRaw = String(direction || "all").trim().toLowerCase();
    const ALLOWED_DIRS = new Set(["all", "both", "long", "short"]);
    if (!ALLOWED_DIRS.has(dirRaw)) {
      throw new BadRequestException("Invalid direction parameter (must be all, long, or short)");
    }
    const cleanDirection = dirRaw === "long" ? "LONG" : dirRaw === "short" ? "SHORT" : "all";

    const parsedMinScore = minScore !== undefined && minScore !== "" ? Number(minScore) : 50;
    if (!Number.isFinite(parsedMinScore) || parsedMinScore < 0 || parsedMinScore > 100) {
      throw new BadRequestException("Invalid minScore parameter (must be 0..100)");
    }

    const parsedPivot = pivotWindow !== undefined && pivotWindow !== "" ? Number(pivotWindow) : 3;
    if (!Number.isFinite(parsedPivot) || parsedPivot < 2 || parsedPivot > 5) {
      throw new BadRequestException("Invalid pivotWindow parameter (must be 2..5)");
    }

    const parsedLimit = limit !== undefined && limit !== "" ? Number(limit) : 25;
    if (!Number.isFinite(parsedLimit) || parsedLimit < 1) {
      throw new BadRequestException("Invalid limit parameter");
    }
    const boundedLimit = Math.min(50, Math.max(1, Math.floor(parsedLimit)));

    let cleanSymbols: string[] | undefined;
    if (symbols !== undefined && String(symbols).trim() !== "") {
      const parts = String(symbols)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      if (parts.length > 50) {
        throw new BadRequestException("Too many symbols requested (max 50)");
      }
      for (const s of parts) {
        if (!/^[A-Z0-9_-]{3,24}$/.test(s)) {
          throw new BadRequestException(`Invalid symbol parameter: ${s}`);
        }
      }
      cleanSymbols = Array.from(new Set(parts));
    }

    return this.sessionService.getMacdRanksOnDemand({
      interval: cleanInterval,
      mode: cleanMode,
      direction: cleanDirection,
      minScore: Math.round(parsedMinScore),
      pivotWindow: Math.floor(parsedPivot),
      limit: boundedLimit,
      symbols: cleanSymbols,
    });
  }

  @Get("mtf-correlation")
  getMtfCorrelation(
    @Query("lookback") lookback?: string,
    @Query("limit") limit?: string,
    @Query("symbols") symbols?: string,
  ) {
    const parsedLookback = lookback !== undefined && lookback !== "" ? Number(lookback) : 36;
    if (!Number.isFinite(parsedLookback) || parsedLookback < 12 || parsedLookback > 100) {
      throw new BadRequestException("Invalid lookback parameter (must be 12..100)");
    }

    const parsedLimit = limit !== undefined && limit !== "" ? Number(limit) : 12;
    if (!Number.isFinite(parsedLimit) || parsedLimit < 2) {
      throw new BadRequestException("Invalid limit parameter (must be >= 2)");
    }
    const boundedLimit = Math.min(25, Math.max(2, Math.floor(parsedLimit)));

    let cleanSymbols: string[] | undefined;
    if (symbols !== undefined && String(symbols).trim() !== "") {
      const parts = String(symbols)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      if (parts.length > 25) {
        throw new BadRequestException("Too many symbols requested (max 25)");
      }
      for (const s of parts) {
        if (!/^[A-Z0-9_-]{3,24}$/.test(s)) {
          throw new BadRequestException(`Invalid symbol parameter: ${s}`);
        }
      }
      cleanSymbols = Array.from(new Set(parts));
    }

    return this.sessionService.getMtfCorrelationOnDemand({
      lookback: Math.floor(parsedLookback),
      limit: boundedLimit,
      symbols: cleanSymbols,
    });
  }

  @Post("smart-optimizer/run")
  async runSmartOptimization(@Body() body: RunOptimizationDto) {
    // SEC-SENTINEL: Defense-in-depth validation of outer RunOptimizationDto payload
    const optDto = plainToInstance(RunOptimizationDto, body || {});
    const dtoErrors = await validate(optDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: "Invalid smart optimizer parameters",
        detail: detailedErrors,
      });
    }

    const baseConfig = plainToInstance(SessionConfig, optDto.baseConfig || {});
    // SEC-SENTINEL: Defense-in-depth whitelist and type validation on strategy configuration instance
    const errors = await validate(baseConfig, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length > 0) {
      const detailedErrors = formatValidationErrors(errors);
      throw new BadRequestException({
        message: "Invalid base strategy configuration in smart optimizer",
        detail: detailedErrors,
      });
    }
    return this.smartOptimizerService.runOptimization({
      ...optDto,
      baseConfig,
    });
  }

  @Post("smart-optimizer/run/stream")
  async runSmartOptimizationStream(@Body() body: RunOptimizationDto, @Req() req: Request, @Res() res: Response) {
    const optDto = plainToInstance(RunOptimizationDto, body || {});
    const dtoErrors = await validate(optDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: "Invalid smart optimizer parameters",
        detail: detailedErrors,
      });
    }

    const baseConfig = plainToInstance(SessionConfig, optDto.baseConfig || {});
    const errors = await validate(baseConfig, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length > 0) {
      const detailedErrors = formatValidationErrors(errors);
      throw new BadRequestException({
        message: "Invalid base strategy configuration in smart optimizer",
        detail: detailedErrors,
      });
    }

    res.status(200);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on("close", onClose);

    const writeFrame = (frame: Record<string, unknown>) => {
      if (res.writableEnded || res.destroyed || abortController.signal.aborted) return;
      try {
        res.write(`${JSON.stringify(frame)}\n`);
        (res as any).flush?.();
      } catch {
        abortController.abort();
      }
    };

    try {
      const result = await this.smartOptimizerService.runOptimization(
        { ...optDto, baseConfig },
        {
          signal: abortController.signal,
          onProgress: (progress) => writeFrame({ type: "progress", ...progress }),
        },
      );
      writeFrame({ type: "result", data: result });
    } catch (err: any) {
      if (err?.name !== "AbortError" && !abortController.signal.aborted) {
        const resp = typeof err?.getResponse === "function" ? err.getResponse() : null;
        const msg = (typeof resp === "object" && resp?.message) || err?.message || "Smart optimization failed";
        writeFrame({ type: "error", message: Array.isArray(msg) ? msg.join("; ") : String(msg) });
      }
    } finally {
      res.off("close", onClose);
      if (!res.writableEnded) {
        res.end();
      }
    }
  }

  @Get("smart-optimizer/recommendations")
  async getSmartRecommendations() {
    return {
      recommendations: this.smartOptimizerService.getTopRecommendations(),
    };
  }

  @Delete("smart-optimizer/recommendations")
  async clearSmartRecommendations() {
    this.smartOptimizerService.clearRecommendations();
    return { success: true };
  }

  @Post("clear-ban")
  async clearBan() {
    this.sessionService.clearBan();
    return { success: true };
  }

  @Post("backtest")
  async runBacktest(@Body() body: RunBacktestDto) {
    // SEC-SENTINEL: Defense-in-depth validation of outer RunBacktestDto payload
    const backtestDto = plainToInstance(RunBacktestDto, body || {});
    const dtoErrors = await validate(backtestDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: "Invalid backtest parameters",
        detail: detailedErrors,
      });
    }

    let validatedConfig: SessionConfig | undefined = undefined;
    if (backtestDto.config && Object.keys(backtestDto.config).length > 0) {
      const config = plainToInstance(SessionConfig, backtestDto.config);
      // SEC-SENTINEL: Defense-in-depth whitelist and type validation on strategy configuration instance
      const errors = await validate(config, { whitelist: true, forbidNonWhitelisted: true });
      if (errors.length > 0) {
        const detailedErrors = formatValidationErrors(errors);
        throw new BadRequestException({
          message: "Invalid strategy configuration in backtest",
          detail: detailedErrors,
        });
      }
      validatedConfig = config;
    }

    return this.backtestService.runBacktest({
      ...backtestDto,
      config: validatedConfig,
    });
  }

  @Post("backtest/stream")
  async runBacktestStream(@Body() body: RunBacktestDto, @Req() req: Request, @Res() res: Response) {
    const backtestDto = plainToInstance(RunBacktestDto, body || {});
    const dtoErrors = await validate(backtestDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: "Invalid backtest parameters",
        detail: detailedErrors,
      });
    }

    let validatedConfig: SessionConfig | undefined = undefined;
    if (backtestDto.config && Object.keys(backtestDto.config).length > 0) {
      const config = plainToInstance(SessionConfig, backtestDto.config);
      const errors = await validate(config, { whitelist: true, forbidNonWhitelisted: true });
      if (errors.length > 0) {
        const detailedErrors = formatValidationErrors(errors);
        throw new BadRequestException({
          message: "Invalid strategy configuration in backtest",
          detail: detailedErrors,
        });
      }
      validatedConfig = config;
    }

    res.status(200);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on("close", onClose);

    const writeFrame = (frame: Record<string, unknown>) => {
      if (res.writableEnded || res.destroyed || abortController.signal.aborted) return;
      try {
        res.write(`${JSON.stringify(frame)}\n`);
        (res as any).flush?.();
      } catch {
        abortController.abort();
      }
    };

    // Keep reverse proxies (Railway / Cloud Run / Nginx) from dropping idle streams during long 180d-730d candle fetches or rate-limit waits
    const heartbeatTimer = setInterval(() => {
      writeFrame({ type: "ping", ts: Date.now() });
    }, 12_000);
    heartbeatTimer.unref?.();

    try {
      const result = await this.backtestService.runBacktest(
        { ...backtestDto, config: validatedConfig },
        {
          signal: abortController.signal,
          onProgress: (progress) => writeFrame({ type: "progress", ...progress }),
        },
      );
      writeFrame({ type: "result", data: result });
    } catch (err: any) {
      if (err?.name !== "AbortError" && !abortController.signal.aborted) {
        const resp = typeof err?.getResponse === "function" ? err.getResponse() : null;
        const msg = (typeof resp === "object" && resp?.message) || err?.message || "Backtest execution failed";
        writeFrame({ type: "error", message: Array.isArray(msg) ? msg.join("; ") : String(msg) });
      }
    } finally {
      clearInterval(heartbeatTimer);
      res.off("close", onClose);
      if (!res.writableEnded) {
        res.end();
      }
    }
  }

  @Post("start")
  async startSession(@Body() body: StartSessionDto, @Req() req: Request) {
    // SEC-SENTINEL: Defense-in-depth validation of outer StartSessionDto payload
    const startDto = plainToInstance(StartSessionDto, body || {});
    const dtoErrors = await validate(startDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: "Invalid start session parameters",
        detail: detailedErrors,
      });
    }

    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];

    const config = plainToInstance(SessionConfig, startDto.config || {});
    // SEC-SENTINEL: Defense-in-depth whitelist and type validation on strategy configuration instance
    const errors = await validate(config, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length > 0) {
      const detailedErrors = formatValidationErrors(errors);
      throw new BadRequestException({
        message: "Invalid strategy configuration",
        detail: detailedErrors,
      });
    }
    return this.sessionService.startSession(
      config,
      startDto.paper_mode ?? true,
      startDto.sessionId,
      clientIp,
      userAgent,
    );
  }

  @Get("list")
  async listSessions(
    @Query("limit", new LimitPipe(500)) limit?: number,
    @Query("withCounts") withCounts?: string,
    @Query("compact") compact?: string,
  ) {
    const includeCounts = withCounts === "1" || withCounts === "true";
    const isCompact = compact === "1" || compact === "true";
    if (isCompact) {
      return this.sessionService.listSessions(limit, includeCounts, true);
    }
    return this.sessionService.listSessions(limit, includeCounts);
  }

  @Get(":id/config")
  async getSessionConfig(@Param("id", ParseUUIDPipe) id: string) {
    return this.sessionService.getSessionConfig(id);
  }

  @Post("stop")
  async stopSession(@Req() req: Request) {
    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];
    return this.sessionService.stopSession(clientIp, userAgent);
  }

  @Patch(":id")
  async updateSession(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: UpdateSessionDto,
    @Req() req: Request,
  ) {
    // SEC-SENTINEL: Defense-in-depth validation of UpdateSessionDto outer payload
    const sessionDto = plainToInstance(UpdateSessionDto, body || {});
    const dtoErrors = await validate(sessionDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: "Invalid update session parameters",
        detail: detailedErrors,
      });
    }

    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];

    const rawConfig =
      req?.body && typeof req.body === "object" && req.body.config && typeof req.body.config === "object"
        ? req.body.config
        : body?.config && typeof body.config === "object"
          ? body.config
          : {};
    const configInstance = retainExplicitKeys(
      plainToInstance(SessionConfig, sessionDto.config || {}),
      rawConfig,
    );
    // SEC-SENTINEL: Defense-in-depth whitelist and type validation on partial session configuration instance
    const errors = await validate(configInstance, { whitelist: true, forbidNonWhitelisted: true, skipMissingProperties: true });
    if (errors.length > 0) {
      const detailedErrors = formatValidationErrors(errors);
      throw new BadRequestException({
        message: "Invalid configuration parameters in update session",
        detail: detailedErrors,
      });
    }

    const updateOptions =
      sessionDto.patch !== undefined || sessionDto.target_strategy_label !== undefined
        ? {
            patch: sessionDto.patch,
            targetStrategyLabel: sessionDto.target_strategy_label,
          }
        : undefined;

    return updateOptions
      ? this.sessionService.updateSession(
          id,
          configInstance,
          clientIp,
          userAgent,
          updateOptions,
        )
      : this.sessionService.updateSession(
          id,
          configInstance,
          clientIp,
          userAgent,
        );
  }

  @Post("pause")
  async pauseSession(@Body() body: PauseSessionDto, @Req() req: Request) {
    // SEC-SENTINEL: Defense-in-depth validation of PauseSessionDto payload
    const pauseDto = plainToInstance(PauseSessionDto, body || {});
    const dtoErrors = await validate(pauseDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: "Invalid pause session parameters",
        detail: detailedErrors,
      });
    }

    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];
    return this.sessionService.pauseSession(pauseDto.paused, pauseDto.strategyLabel, clientIp, userAgent);
  }

  @Delete("trades/orphans")
  async deleteOrphanedTrades(@Req() req: Request) {
    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];
    return this.sessionService.deleteOrphanedTrades(clientIp, userAgent);
  }

  @Delete(":id")
  async deleteSession(
    @Param("id", ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];
    return this.sessionService.deleteSession(id, clientIp, userAgent);
  }

  @Get("untracked-positions")
  async getUntrackedPositions() {
    return this.sessionService.getUntrackedPositions();
  }

  @Post("adopt-position")
  async adoptPosition(@Body() body: AdoptPositionDto, @Req() req: Request) {
    // SEC-SENTINEL: Defense-in-depth validation of AdoptPositionDto payload
    const adoptDto = plainToInstance(AdoptPositionDto, body || {});
    const dtoErrors = await validate(adoptDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: "Invalid adopt position parameters",
        detail: detailedErrors,
      });
    }

    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];
    return this.sessionService.adoptPositionManually(
      adoptDto.symbol,
      adoptDto.strategyLabel,
      adoptDto.initialSl,
      adoptDto.currentSl,
      clientIp,
      userAgent,
    );
  }

  @Get("symbols")
  async getAvailableSymbols(
    @Query("includeNonUsdt") includeNonUsdt?: string,
    @Query("htfCross") htfCross?: string,
  ) {
    return this.sessionService.getAvailableSymbols(
      includeNonUsdt === "1" || includeNonUsdt === "true",
      htfCross === "1" || htfCross === "true",
    );
  }

  @Get("stop-verification")
  getStopVerification() {
    return this.sessionService.stopVerification(false);
  }

  @Post("stop-verification")
  verifyStops() {
    return this.sessionService.stopVerification(true);
  }

  @Get("engine-status")
  async getEngineStatus() {
    return {
      mode: this.sessionService.getEngineMode(),
      running: this.sessionService.isSessionRunning(),
    };
  }

  @Get("status")
  async getStatus() {
    return this.sessionService.getStatus(false);
  }

  @Get("logs")
  async getLogs(@Query("limit", new LimitPipe(1000)) limit?: number) {
    return this.sessionService.getLogs(limit ?? 50);
  }

  @Get("trade/:id")
  async getTrade(@Param("id") id: string) {
    // SENTINEL: Input validation to ensure 'id' is a valid UUID or Binance symbol format.
    // Prevents potential probing attacks or malformed input issues.
    // SENTINEL: Enforce explicit string type assertion and maximum length constraint before any regex evaluation to prevent ReDoS/CPU abuse and HPP type confusion.
    if (!id || typeof id !== "string" || id.length > 50) {
      throw new BadRequestException("Invalid trade ID or symbol format");
    }
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      );
    const isSymbol = /^[A-Z0-9_-]{3,24}$/.test(id);

    if (!isUuid && !isSymbol) {
      throw new BadRequestException("Invalid trade ID or symbol format");
    }
    return this.sessionService.getTrade(id);
  }

  @Patch("trade/:id/config")
  async updateTradeConfig(
    @Param("id") id: string,
    @Body() body: UpdateTradeConfigDto,
    @Req() req: Request,
  ) {
    // SENTINEL: Enforce explicit string type assertion and maximum length constraint before any regex evaluation to prevent ReDoS/CPU abuse and HPP type confusion.
    if (!id || typeof id !== "string" || id.length > 50) {
      throw new BadRequestException("Invalid trade ID or symbol format");
    }
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      );
    const isSymbol = /^[A-Z0-9_-]{3,24}$/.test(id);

    if (!isUuid && !isSymbol) {
      throw new BadRequestException("Invalid trade ID or symbol format");
    }

    // SEC-SENTINEL: Defense-in-depth validation of UpdateTradeConfigDto outer payload
    const tradeConfigDto = plainToInstance(UpdateTradeConfigDto, body || {});
    const dtoErrors = await validate(tradeConfigDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: "Invalid update trade config parameters",
        detail: detailedErrors,
      });
    }

    if (tradeConfigDto.strategy_config) {
      const rawStrategyConfig =
        req?.body && typeof req.body === "object" && req.body.strategy_config && typeof req.body.strategy_config === "object"
          ? req.body.strategy_config
          : body?.strategy_config && typeof body.strategy_config === "object"
            ? body.strategy_config
            : tradeConfigDto.strategy_config;
      const configInstance = retainExplicitKeys(
        plainToInstance(SessionConfig, tradeConfigDto.strategy_config),
        rawStrategyConfig,
      );
      // SEC-SENTINEL: Defense-in-depth whitelist and type validation on trade strategy configuration overrides
      const errors = await validate(configInstance, { whitelist: true, forbidNonWhitelisted: true, skipMissingProperties: true });
      if (errors.length > 0) {
        const detailedErrors = formatValidationErrors(errors);
        throw new BadRequestException({
          message: "Invalid strategy_config parameters in update trade config",
          detail: detailedErrors,
        });
      }
    }

    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];

    return this.sessionService.updateTradeConfig(
      id,
      tradeConfigDto,
      clientIp,
      userAgent,
    );
  }

  @Get("binance/rate-limit")
  async getBinanceRateLimit() {
    return this.sessionService.getBinanceRateLimit();
  }

  @Get("history")
  async getHistory(
    @Query("sessionId", new SessionIdPipe()) sessionId?: string,
    @Query("limit", new LimitPipe(1000)) limit?: number,
    @Query("includeSnapshot") includeSnapshot?: string,
    @Query("cursor") cursor?: string,
    @Query("includeCounts") includeCounts?: string,
  ) {
    // Exclude heavy entry_signal_snapshot JSONB from list queries by default (loaded on-demand via GET /session/trade/:id)
    const includeEntrySnapshot =
      includeSnapshot === "true" || includeSnapshot === "1";
    const shouldIncludeCounts =
      includeCounts === "false" || includeCounts === "0" ? false : true;
    let sanitizedCursor: string | undefined;
    if (cursor !== undefined && cursor !== "") {
      if (
        typeof cursor !== "string" ||
        cursor.length > 96 ||
        !/^\d{10,16}:[A-Za-z0-9_-]{1,64}$/.test(cursor)
      ) {
        throw new BadRequestException("Invalid history cursor format");
      }
      sanitizedCursor = cursor;
    }
    return this.sessionService.getHistory(
      sessionId as string,
      limit,
      includeEntrySnapshot,
      sanitizedCursor,
      shouldIncludeCounts,
    );
  }

  @Post("trade/:symbol/close")
  async closeTradeManually(
    @Param("symbol") symbol: string,
    @Req() req: Request,
  ) {
    // Basic input hardening: ensure symbol matches expected Binance format
    // SENTINEL: Enforce explicit string type assertion and maximum length constraint before any regex evaluation to prevent ReDoS/CPU abuse and HPP type confusion.
    if (!symbol || typeof symbol !== "string" || symbol.length > 50 || !/^[A-Z0-9_-]{3,24}$/.test(symbol)) {
      throw new BadRequestException("Invalid symbol format");
    }
    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];
    return this.sessionService.closeTradeManually(symbol, clientIp, userAgent);
  }

  @Get("analytics")
  async getAnalytics() {
    return this.sessionService.getAnalytics();
  }

  @Get("lifetime-analytics")
  async getLifetimeAnalytics(
    @Query("mode", new ModePipe()) mode: "paper" | "testnet" | "live",
  ) {
    return this.sessionService.getLifetimeAnalytics(mode);
  }

  @Get("agreement/status")
  async getTradFiAgreementStatus() {
    return this.sessionService.checkTradFiAgreementStatus();
  }

  @Post("agreement/sign-tradfi")
  async signTradFiAgreement(@Req() req: Request) {
    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];
    return this.sessionService.signTradFiAgreement(clientIp, userAgent);
  }

  @Post("agreement/reset")
  async resetAgreementRequirement() {
    return this.sessionService.resetAgreementRequirement();
  }

  @Post("reset-paper-balance")
  async resetPaperBalance(@Req() req: Request) {
    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];
    return this.sessionService.resetPaperBalance(clientIp, userAgent);
  }

  @Get("promotion-events")
  async getPromotionEvents(
    @Query("mode") mode?: string,
    @Query("strategyLabel") strategyLabel?: string,
    @Query("action") action?: string,
    @Query("limit", new LimitPipe(500)) limit?: number,
  ) {
    const normalizedMode = mode ? String(mode).toLowerCase() : undefined;
    if (
      normalizedMode &&
      !["paper", "testnet", "live", "all"].includes(normalizedMode)
    ) {
      throw new BadRequestException("Invalid mode. Must be one of: paper, testnet, live, all");
    }

    const normalizedAction = action ? String(action).toLowerCase() : undefined;
    if (
      normalizedAction &&
      !["promote", "demote", "config_change", "all"].includes(normalizedAction)
    ) {
      throw new BadRequestException("Invalid action. Must be one of: promote, demote, config_change, all");
    }

    if (strategyLabel !== undefined && strategyLabel !== "") {
      if (
        typeof strategyLabel !== "string" ||
        strategyLabel.length > 100 ||
        /<[a-zA-Z!/]/.test(strategyLabel)
      ) {
        throw new BadRequestException("Invalid strategyLabel parameter");
      }
    }

    return this.sessionService.getPromotionEvents({
      mode: normalizedMode === "all" ? undefined : normalizedMode,
      strategyLabel: strategyLabel?.trim() || undefined,
      action:
        normalizedAction === "promote" ||
        normalizedAction === "demote" ||
        normalizedAction === "config_change"
          ? normalizedAction
          : undefined,
      limit: limit ?? 200,
    });
  }

  @Post("promotion-events")
  async recordPromotionEvent(
    @Body() body: CreatePromotionEventDto,
    @Req() req: Request,
  ) {
    const dto = plainToInstance(CreatePromotionEventDto, body || {});
    const dtoErrors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: "Invalid promotion event payload",
        detail: detailedErrors,
      });
    }

    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");
    const userAgent = req.headers["user-agent"];
    return this.sessionService.recordPromotionEvent(dto, clientIp, userAgent);
  }
}
