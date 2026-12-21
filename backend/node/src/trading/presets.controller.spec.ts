import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import { PresetsController } from "./presets.controller";
import { StrategyPreset } from "../models/entities/StrategyPreset.entity";
import { AuditLogService } from "./audit-log.service";
import { NotFoundException, BadRequestException, ConflictException } from "@nestjs/common";
import { SessionConfig } from "../models/SessionConfig";

describe("PresetsController", () => {
  let controller: PresetsController;
  let repo: any;
  let auditLog: any;

  const mockRepo = {
    find: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    remove: jest.fn(),
  };

  const mockAuditLog = {
    log: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PresetsController],
      providers: [
        {
          provide: getRepositoryToken(StrategyPreset),
          useValue: mockRepo,
        },
        {
          provide: AuditLogService,
          useValue: mockAuditLog,
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn() },
        },
      ],
    }).compile();

    controller = module.get<PresetsController>(PresetsController);
    repo = module.get(getRepositoryToken(StrategyPreset));
    auditLog = module.get(AuditLogService);
  });

  it("should be defined", () => {
    expect(controller).toBeDefined();
  });

  describe("listPresets", () => {
    it("should return an array of presets", async () => {
      const result = [{ name: "test" }];
      repo.find.mockResolvedValue(result);
      expect(await controller.listPresets()).toBe(result);
      expect(repo.find).toHaveBeenCalledWith({ order: { name: "ASC" } });
    });
  });

  describe("savePreset", () => {
    it("should update existing preset", async () => {
      const dto = { name: "test", config: new SessionConfig() };
      const existing = { name: "test", config: {} };
      repo.findOne.mockResolvedValue(existing);

      const req = { ip: "127.0.0.1", headers: {} } as any;
      await controller.savePreset(dto as any, req);

      expect(existing.config).toEqual(dto.config);
      expect(repo.save).toHaveBeenCalledWith(existing);
    });

    it("should create new preset if not exists", async () => {
      const dto = { name: "new", config: new SessionConfig() };
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(dto);

      const req = { ip: "127.0.0.1", headers: {} } as any;
      await controller.savePreset(dto as any, req);

      expect(repo.create).toHaveBeenCalledWith({
        name: dto.name,
        config: dto.config,
      });
      expect(repo.save).toHaveBeenCalled();
    });

    it("should throw BadRequestException if config is invalid", async () => {
      const dto = { name: "invalid", config: { scan_pct_threshold: -10 } }; // Violated Min(0)
      repo.findOne.mockResolvedValue(null);

      const req = { ip: "127.0.0.1", headers: {} } as any;
      await expect(controller.savePreset(dto as any, req)).rejects.toThrow(
        BadRequestException,
      );
    });

    it("should throw ConflictException when overwrite is false and preset already exists", async () => {
      const dto = { name: "existing-preset", config: new SessionConfig(), overwrite: false };
      const existing = { name: "existing-preset", config: {} };
      repo.findOne.mockResolvedValue(existing);
      repo.save.mockClear();

      const req = { ip: "127.0.0.1", headers: {} } as any;
      await expect(controller.savePreset(dto as any, req)).rejects.toThrow(
        ConflictException,
      );
      expect(repo.save).not.toHaveBeenCalled();
    });

    it("should trim whitespace from preset name before lookup and save", async () => {
      const dto = { name: "  Trimmed Preset  ", config: new SessionConfig(), overwrite: false };
      repo.findOne.mockResolvedValue(null);
      repo.create.mockImplementation((arg: any) => arg);

      const req = { ip: "127.0.0.1", headers: {} } as any;
      await controller.savePreset(dto as any, req);

      expect(repo.findOne).toHaveBeenCalledWith({ where: { name: "Trimmed Preset" } });
      expect(repo.create).toHaveBeenCalledWith({
        name: "Trimmed Preset",
        config: dto.config,
      });
    });

    it("should reject whitespace-only preset names", async () => {
      const dto = { name: "   ", config: new SessionConfig() };
      const req = { ip: "127.0.0.1", headers: {} } as any;
      await expect(controller.savePreset(dto as any, req)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe("deletePreset", () => {
    it("should remove preset", async () => {
      const existing = { name: "test" };
      repo.findOne.mockResolvedValue(existing);

      const req = { ip: "127.0.0.1", headers: {} } as any;
      await controller.deletePreset("test", req);

      expect(repo.remove).toHaveBeenCalledWith(existing);
    });

    it("should throw NotFoundException if preset not found", async () => {
      repo.findOne.mockResolvedValue(null);
      const req = { ip: "127.0.0.1", headers: {} } as any;
      await expect(controller.deletePreset("test", req)).rejects.toThrow(
        NotFoundException,
      );
    });

    it("should throw BadRequestException if preset name is too long", async () => {
      const tooLongName = "A".repeat(101);
      const req = { ip: "127.0.0.1", headers: {} } as any;
      await expect(controller.deletePreset(tooLongName, req)).rejects.toThrow(
        BadRequestException,
      );
    });

    it("should throw BadRequestException if preset name is empty", async () => {
      const req = { ip: "127.0.0.1", headers: {} } as any;
      await expect(controller.deletePreset("", req)).rejects.toThrow(
        BadRequestException,
      );
      await expect(controller.deletePreset("   ", req)).rejects.toThrow(
        BadRequestException,
      );
    });

    it("should throw BadRequestException if preset name contains invalid characters", async () => {
      const req = { ip: "127.0.0.1", headers: {} } as any;
      const maliciousNames = [
        "../test",
        "/etc/passwd",
        "foo//bar",
        "test; DROP TABLE StrategyPreset;",
        "test<script>alert(1)</script>",
        "test\0",
        "test/../../",
        "preset{invalid}",
        "preset#1",
        "preset$test",
        "preset@admin"
      ];
      for (const name of maliciousNames) {
        await expect(controller.deletePreset(name, req)).rejects.toThrow(
          BadRequestException,
        );
      }
    });

    it("should allow deleting presets with timeframe slashes via query-param route", async () => {
      const slashName = "LLN Low-Risk Impulse 1h/5m";
      const existing = { name: slashName, config: { strategy_label: slashName } };
      repo.findOne.mockResolvedValue(existing);
      repo.remove.mockClear();

      const req = { ip: "127.0.0.1", headers: {} } as any;
      const res = await controller.deletePresetByQuery(slashName, req);
      expect(res).toEqual({ success: true });
      expect(repo.remove).toHaveBeenCalledWith(existing);
    });

    it("should reject deleting a preset attached to an active session with ConflictException", async () => {
      const mockSessionRepo = {
        find: jest.fn().mockResolvedValue([
          {
            id: "sess-1",
            running: true,
            strategyLabel: "RunningBase",
            config: {
              strategy_label: "RunningBase",
              strategy_variants: [{ strategy_label: "RunningVar" }],
            },
          },
        ]),
      };
      const guardedController = new PresetsController(
        repo,
        auditLog,
        mockSessionRepo as any,
      );
      const req = { ip: "127.0.0.1", headers: {} } as any;

      repo.findOne.mockResolvedValue({ name: "RunningBase", config: {} });
      await expect(
        guardedController.deletePreset("RunningBase", req),
      ).rejects.toThrow(ConflictException);
      expect(mockSessionRepo.find).toHaveBeenCalledWith({
        where: { running: true },
      });

      repo.findOne.mockResolvedValue({ name: "RunningVar", config: {} });
      await expect(
        guardedController.deletePreset("RunningVar", req),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe("patchPreset", () => {
    it("should deep-merge partial config into existing preset without wiping omitted keys", async () => {
      const existing = {
        name: "Top 0.1% 1h 2.7sl",
        config: {
          strategy_label: "Top 0.1% 1h 2.7sl",
          scan_interval: "1h",
          sl_distance_pct: 2.7,
          risk_pct_per_trade: 1.5,
          signal_params: {
            ema_dual: { fast_period: 9, slow_period: 21 },
            rsi: { period: 14 },
          },
          strategy_variants: [
            { strategy_label: "Variant A", sl_distance_pct: 2.0 },
          ],
        },
      };
      repo.findOne.mockResolvedValue(existing);
      repo.save.mockClear();

      const body = {
        config: {
          sl_distance_pct: 3.0,
          signal_params: {
            ema_dual: { fast_period: 12 },
          },
        },
      };
      const req = { ip: "127.0.0.1", headers: {}, body } as any;

      const updated = await controller.patchPreset("Top 0.1% 1h 2.7sl", body as any, req);

      expect(repo.save).toHaveBeenCalledTimes(1);
      expect(updated.config.sl_distance_pct).toBe(3.0);
      expect(updated.config.risk_pct_per_trade).toBe(1.5);
      expect(updated.config.signal_params).toEqual({
        ema_dual: { fast_period: 12, slow_period: 21 },
        rsi: { period: 14 },
      });
      expect(updated.config.strategy_variants).toHaveLength(1);
      expect(auditLog.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "PATCH_PRESET",
          details: expect.objectContaining({ name: "Top 0.1% 1h 2.7sl" }),
        }),
      );
    });

    it("should patch a targeted variant inside a preset when target_strategy_label is provided", async () => {
      const existing = {
        name: "Portfolio Preset",
        config: {
          strategy_label: "Portfolio Preset",
          sl_distance_pct: 2.5,
          strategy_variants: [
            { strategy_label: "Variant A", sl_distance_pct: 2.0, risk_pct_per_trade: 1.0 },
          ],
        },
      };
      repo.findOne.mockResolvedValue(existing);

      const body = {
        config: { sl_distance_pct: 3.5 },
        target_strategy_label: "Variant A",
      };
      const req = { ip: "127.0.0.1", headers: {}, body } as any;

      const updated = await controller.patchPreset("Portfolio Preset", body as any, req);
      expect(updated.config.sl_distance_pct).toBe(2.5);
      expect(updated.config.strategy_variants[0].sl_distance_pct).toBe(3.5);
      expect(updated.config.strategy_variants[0].risk_pct_per_trade).toBe(1.0);
    });

    it("should reject unknown keys in preset patch config", async () => {
      const body = { config: { unauthorized_key: 123 } };
      const req = { ip: "127.0.0.1", headers: {}, body } as any;

      await expect(
        controller.patchPreset("Valid Preset", body as any, req),
      ).rejects.toThrow(BadRequestException);
    });

    it("should throw NotFoundException when patching a missing preset", async () => {
      repo.findOne.mockResolvedValue(null);
      const body = { config: { sl_distance_pct: 2.0 } };
      const req = { ip: "127.0.0.1", headers: {}, body } as any;

      await expect(
        controller.patchPreset("Nonexistent Preset", body as any, req),
      ).rejects.toThrow(NotFoundException);
    });

    it("should reject malicious preset names in patchPreset", async () => {
      const body = { config: { sl_distance_pct: 2.0 } };
      const req = { ip: "127.0.0.1", headers: {}, body } as any;

      await expect(
        controller.patchPreset("../etc/passwd", body as any, req),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("CreateStrategyPresetDto Validation", () => {
    const { validate } = require("class-validator");
    const { CreateStrategyPresetDto } = require("./dto/strategy-preset.dto");

    it("should fail validation if preset name has invalid characters", async () => {
      const dto = new CreateStrategyPresetDto();
      dto.name = "malicious<script>";
      dto.config = new SessionConfig();

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors[0].constraints).toHaveProperty("matches");
    });

    it("should pass validation if preset name is valid", async () => {
      const dto = new CreateStrategyPresetDto();
      dto.name = "Valid Preset Name - 1.2";
      dto.config = new SessionConfig();

      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it("should pass validation for descriptive mathematical and logical characters", async () => {
      const dto = new CreateStrategyPresetDto();
      dto.name = "EMA Cross [9,21] > 2.5% (Long+Short)";
      dto.config = new SessionConfig();

      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it("should fail validation for SQL injection attempt or dangerous characters", async () => {
      const dto = new CreateStrategyPresetDto();
      dto.name = "Preset; DROP TABLE StrategyPreset;";
      dto.config = new SessionConfig();

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
    });

    it("should pass validation for descriptive slashes like timeframe ratios (1h/5m)", async () => {
      const { plainToInstance } = require("class-transformer");
      const dto = plainToInstance(CreateStrategyPresetDto, {
        name: "LLN Low-Risk Impulse 1h/5m",
        config: {
          strategy_label: "LLN Low-Risk Impulse 1h/5m",
          paused_strategies: ["Previous Day Breakout (1h/1d)"],
        },
      });

      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it("should fail validation for path traversal or leading/double slashes in preset name", async () => {
      for (const badName of ["/leading/slash", "double//slash", "../escape", "sub/../escape"]) {
        const dto = new CreateStrategyPresetDto();
        dto.name = badName;
        dto.config = new SessionConfig();
        const errors = await validate(dto);
        expect(errors.length).toBeGreaterThan(0);
      }
    });

    it("should fail validation for HTML tag structures (Stored XSS mitigation)", async () => {
      const dto = new CreateStrategyPresetDto();
      dto.name = "<img src=x onerror=alert(1)>";
      dto.config = new SessionConfig();

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
    });
  });
});
