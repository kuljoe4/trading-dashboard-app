import { Test, TestingModule } from "@nestjs/testing";
import { SessionController, LimitPipe, SessionIdPipe, ModePipe } from "./session.controller";
import { SessionService } from "./session.service";
import { BacktestService } from "../engine/backtest.service";
import { SmartOptimizerService } from "../engine/smart-optimizer.service";
import { ConfigService } from "@nestjs/config";
import { BadRequestException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { UpdateSessionDto } from "./dto/session.dto";

describe("SessionController", () => {
  let controller: SessionController;
  let sessionService: SessionService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [SessionController],
      providers: [
        {
          provide: SessionService,
          useValue: {
            startSession: jest.fn().mockResolvedValue({ id: 'test-session-id' }),
            updateSession: jest.fn().mockResolvedValue({ status: 'updated' }),
            pauseSession: jest.fn().mockResolvedValue({ success: true }),
            adoptPositionManually: jest.fn().mockResolvedValue({ success: true }),
            getTrade: jest.fn(),
            getHistory: jest.fn(),
            getLifetimeAnalytics: jest.fn(),
          },
        },
        {
          provide: BacktestService,
          useValue: {
            runBacktest: jest.fn().mockResolvedValue({ totalTrades: 0 }),
          },
        },
        {
          provide: SmartOptimizerService,
          useValue: {
            getTopRecommendations: jest.fn().mockReturnValue([]),
            clearRecommendations: jest.fn(),
            runOptimization: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue("test-key"),
          },
        },
        {
          provide: "AuditLogService",
          useValue: {},
        },
      ],
    }).compile();

    controller = module.get<SessionController>(SessionController);
    sessionService = module.get<SessionService>(SessionService);
    jest.clearAllMocks();
  });

  describe("startSession", () => {
    it("should instantiate SessionConfig with plainToInstance when sessionId is provided", async () => {
      const mockReq = { ip: "127.0.0.1", headers: {} } as any;
      const rawConfig = { strategy_label: "Custom Strategy", scan_interval: "15m" };
      const sessionId = "550e8400-e29b-41d4-a716-446655440000";

      await controller.startSession(
        { config: rawConfig as any, paper_mode: true, sessionId },
        mockReq,
      );

      expect(sessionService.startSession).toHaveBeenCalledTimes(1);
      const [passedConfig, passedPaperMode, passedSessionId, passedIp] = (
        sessionService.startSession as jest.Mock
      ).mock.calls[0];

      expect(passedConfig.constructor.name).toBe("SessionConfig");
      expect(passedConfig.strategy_label).toBe("Custom Strategy");
      expect(passedConfig.scan_interval).toBe("15m");
      expect(passedPaperMode).toBe(true);
      expect(passedSessionId).toBe(sessionId);
      expect(passedIp).toBe("127.0.0.1");
    });

    it("should instantiate SessionConfig with plainToInstance when sessionId is not provided", async () => {
      const mockReq = { ip: "127.0.0.1", headers: {} } as any;
      const rawConfig = { strategy_label: "Default Strategy" };

      await controller.startSession(
        { config: rawConfig as any, paper_mode: false },
        mockReq,
      );

      expect(sessionService.startSession).toHaveBeenCalledTimes(1);
      const [passedConfig, passedPaperMode, passedSessionId] = (
        sessionService.startSession as jest.Mock
      ).mock.calls[0];

      expect(passedConfig.constructor.name).toBe("SessionConfig");
      expect(passedConfig.strategy_label).toBe("Default Strategy");
      expect(passedPaperMode).toBe(false);
      expect(passedSessionId).toBeUndefined();
    });
  });

  describe("getHistory", () => {
    it("should allow undefined/no sessionId", async () => {
      await controller.getHistory(undefined);
      expect(sessionService.getHistory).toHaveBeenCalledWith(undefined, undefined, false, undefined, true);
    });

    it('should allow "all"', async () => {
      await controller.getHistory("all");
      expect(sessionService.getHistory).toHaveBeenCalledWith("all", undefined, false, undefined, true);
    });

    it("should allow valid UUID", async () => {
      const uuid = "550e8400-e29b-41d4-a716-446655440000";
      await controller.getHistory(uuid);
      expect(sessionService.getHistory).toHaveBeenCalledWith(uuid, undefined, false, undefined, true);
    });

    it("should reject invalid sessionId format", async () => {
      expect(() => new SessionIdPipe().transform("invalid_session_id", { type: 'query' } as any)).toThrow(
        BadRequestException,
      );
    });

    it("should parse and allow valid limit parameter up to 1000 and keyset cursor", async () => {
      await controller.getHistory(
        "all",
        new LimitPipe(1000).transform("500", { type: 'query' } as any) as any,
        undefined,
        "1797378814841:trade-abc",
      );
      expect(sessionService.getHistory).toHaveBeenCalledWith(
        "all",
        500,
        false,
        "1797378814841:trade-abc",
        true,
      );
      expect(new LimitPipe(1000).transform("1000", { type: 'query' } as any)).toBe(1000);
    });

    it("should reject invalid cursor format", async () => {
      await expect(controller.getHistory("all", 500, undefined, "invalid-cursor")).rejects.toThrow(
        BadRequestException,
      );
    });

    it("should reject invalid limit format (non-numeric, negative, or out-of-bounds)", async () => {
      expect(() => new LimitPipe(1000).transform("abc", { type: 'query' } as any)).toThrow(BadRequestException);
      expect(() => new LimitPipe(1000).transform("-10", { type: 'query' } as any)).toThrow(BadRequestException);
      expect(() => new LimitPipe(1000).transform("0", { type: 'query' } as any)).toThrow(BadRequestException);
      expect(() => new LimitPipe(1000).transform("1001", { type: 'query' } as any)).toThrow(BadRequestException);
      expect(() => new LimitPipe(1000).transform("123456789012", { type: 'query' } as any)).toThrow(BadRequestException);
    });
  });

  describe("getLifetimeAnalytics", () => {
    it("should allow valid modes", async () => {
      await controller.getLifetimeAnalytics(new ModePipe().transform("paper", { type: 'query' } as any) as any);
      expect(sessionService.getLifetimeAnalytics).toHaveBeenCalledWith("paper");

      await controller.getLifetimeAnalytics(new ModePipe().transform("testnet", { type: 'query' } as any) as any);
      expect(sessionService.getLifetimeAnalytics).toHaveBeenCalledWith(
        "testnet",
      );

      await controller.getLifetimeAnalytics(new ModePipe().transform("live", { type: 'query' } as any) as any);
      expect(sessionService.getLifetimeAnalytics).toHaveBeenCalledWith("live");
    });

    it("should allow undefined mode and fallback to paper", async () => {
      await controller.getLifetimeAnalytics(new ModePipe().transform(undefined, { type: 'query' } as any) as any);
      expect(sessionService.getLifetimeAnalytics).toHaveBeenCalledWith("paper");
    });

    it("should reject invalid mode", async () => {
      expect(() => new ModePipe().transform("invalid_mode" as any, { type: 'query' } as any)).toThrow(BadRequestException);
    });
  });

  describe("getTrade", () => {
    it("should allow valid UUID", async () => {
      const uuid = "550e8400-e29b-41d4-a716-446655440000";
      await controller.getTrade(uuid);
      expect(sessionService.getTrade).toHaveBeenCalledWith(uuid);
    });

    it("should allow UUID v7", async () => {
      const uuidV7 = "018f4a0a-6e3e-72c3-8e1a-56789abcdef0";
      await controller.getTrade(uuidV7);
      expect(sessionService.getTrade).toHaveBeenCalledWith(uuidV7);
    });

    it("should allow valid Binance symbol", async () => {
      const symbol = "BTCUSDT";
      await controller.getTrade(symbol);
      expect(sessionService.getTrade).toHaveBeenCalledWith(symbol);
    });

    it("should throw BadRequestException for invalid format", async () => {
      const invalid = "invalid_format!";
      await expect(controller.getTrade(invalid)).rejects.toThrow(
        BadRequestException,
      );
    });

    it("should throw BadRequestException for overly long input", async () => {
      const longInput = "A".repeat(50);
      await expect(controller.getTrade(longInput)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe("UpdateSessionDto Validation", () => {
    it("should pass validation for valid nested config", async () => {
      const dto = plainToInstance(UpdateSessionDto, {
        config: {
          strategy_label: "Safe Strategy",
          scan_interval: "5m",
        },
      });
      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it("should reject nested config containing XSS in strategy_label", async () => {
      const dto = plainToInstance(UpdateSessionDto, {
        config: {
          strategy_label: "<script>alert('xss')</script>",
        },
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(JSON.stringify(errors)).toContain("Strategy label");
    });

    it("should reject nested config containing invalid scan_interval", async () => {
      const dto = plainToInstance(UpdateSessionDto, {
        config: {
          scan_interval: "invalid_interval",
        },
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(JSON.stringify(errors)).toContain("scan_interval must be a valid Binance kline interval");
    });

    it("should not populate default strategy_label or strategy_variants on partial config updates", async () => {
      const mockReq = { ip: "127.0.0.1", headers: {} } as any;
      const sessionId = "550e8400-e29b-41d4-a716-446655440000";
      const dto = plainToInstance(UpdateSessionDto, {
        config: {
          hibernation_mode: "light",
          discovery_mode: "change_pct",
          log_retention_days: 14,
        },
      });
      const errors = await validate(dto);
      expect(errors.length).toBe(0);
      expect("strategy_label" in (dto.config as any)).toBe(false);
      expect("strategy_variants" in (dto.config as any)).toBe(false);

      await controller.updateSession(sessionId, dto, mockReq);
      expect(sessionService.updateSession).toHaveBeenCalledTimes(1);
      const [, passedConfig] = (sessionService.updateSession as jest.Mock).mock.calls[0];
      expect(passedConfig.hibernation_mode).toBe("light");
      expect(passedConfig.discovery_mode).toBe("change_pct");
      expect(passedConfig.log_retention_days).toBe(14);
      expect("strategy_label" in passedConfig).toBe(false);
      expect("strategy_variants" in passedConfig).toBe(false);
    });

    it("should forward patch and target_strategy_label options to sessionService.updateSession", async () => {
      const mockReq = {
        ip: "127.0.0.1",
        headers: {},
        body: {
          config: { sl_distance_pct: 3.2 },
          patch: true,
          target_strategy_label: "Variant A",
        },
      } as any;
      const sessionId = "550e8400-e29b-41d4-a716-446655440000";

      await controller.updateSession(sessionId, mockReq.body, mockReq);
      expect(sessionService.updateSession).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({ sl_distance_pct: 3.2 }),
        "127.0.0.1",
        undefined,
        { patch: true, targetStrategyLabel: "Variant A" },
      );
    });

    it("should reject HTML injection in target_strategy_label", async () => {
      const mockReq = {
        ip: "127.0.0.1",
        headers: {},
        body: {
          config: { sl_distance_pct: 3.2 },
          patch: true,
          target_strategy_label: "<script>alert(1)</script>",
        },
      } as any;
      const sessionId = "550e8400-e29b-41d4-a716-446655440000";

      await expect(
        controller.updateSession(sessionId, mockReq.body, mockReq),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("pauseSession DTO Whitelist Validation", () => {
    it("should accept valid PauseSessionDto payloads", async () => {
      const mockReq = { ip: "127.0.0.1", headers: {} } as any;
      const validPayload = { paused: true, strategyLabel: "Strategy_A" };

      await controller.pauseSession(validPayload as any, mockReq);

      expect(sessionService.pauseSession).toHaveBeenCalledWith(true, "Strategy_A", "127.0.0.1", undefined);
    });

    it("should throw BadRequestException when pauseSession receives non-whitelisted properties", async () => {
      const mockReq = { ip: "127.0.0.1", headers: {} } as any;
      const invalidPayload = { paused: true, maliciousProp: "injected" };

      await expect(controller.pauseSession(invalidPayload as any, mockReq)).rejects.toThrow(BadRequestException);
    });
  });

  describe("runSmartOptimization & runBacktest DTO Whitelist Validation", () => {
    it("should throw BadRequestException when runSmartOptimization receives non-whitelisted properties", async () => {
      const payload: any = {
        iterations: 10,
        unauthorizedProperty: "malicious_payload",
      };

      await expect(controller.runSmartOptimization(payload)).rejects.toThrow(BadRequestException);
    });

    it("should throw BadRequestException when runBacktest receives non-whitelisted properties", async () => {
      const payload: any = {
        days: 14,
        unauthorizedProperty: "malicious_payload",
      };

      await expect(controller.runBacktest(payload)).rejects.toThrow(BadRequestException);
    });
  });

  describe("adoptPosition DTO Whitelist Validation", () => {
    it("should accept valid AdoptPositionDto payloads", async () => {
      const mockReq = { ip: "127.0.0.1", headers: {} } as any;
      const validPayload = { symbol: "BTCUSDT", strategyLabel: "Strategy_A", initialSl: 50000, currentSl: 51000 };

      await controller.adoptPosition(validPayload as any, mockReq);

      expect(sessionService.adoptPositionManually).toHaveBeenCalledWith("BTCUSDT", "Strategy_A", 50000, 51000, "127.0.0.1", undefined);
    });

    it("should throw BadRequestException when adoptPosition receives non-whitelisted properties", async () => {
      const mockReq = { ip: "127.0.0.1", headers: {} } as any;
      const invalidPayload = { symbol: "BTCUSDT", strategyLabel: "Strategy_A", injectedField: "malicious" };

      await expect(controller.adoptPosition(invalidPayload as any, mockReq)).rejects.toThrow(BadRequestException);
    });
  });
});
