import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Optional,
  UseGuards,
  Req,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { Request } from "express";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { StrategyPreset } from "../models/entities/StrategyPreset.entity";
import { Session as SessionEntity } from "../models/entities/Session.entity";
import {
  CreateStrategyPresetDto,
  PatchStrategyPresetDto,
} from "./dto/strategy-preset.dto";
import { SessionConfig, retainExplicitKeys } from "../models/SessionConfig";
import { ApiKeyGuard } from "../lib/api-key.guard";
import { AuditLogService } from "./audit-log.service";
import { extractIp } from "../lib/throttle";
import { formatValidationErrors } from "../lib/logger";
import { applyConfigPatch } from "../lib/configPatch";

@Controller("presets")
@UseGuards(ApiKeyGuard)
export class PresetsController {
  private readonly logger = new Logger(PresetsController.name);

  constructor(
    @InjectRepository(StrategyPreset)
    private readonly presetRepository: Repository<StrategyPreset>,
    private readonly auditLog: AuditLogService,
    @Optional()
    @InjectRepository(SessionEntity)
    private readonly sessionRepository?: Repository<SessionEntity>,
  ) {}

  private validatePresetName(name: string): void {
    if (
      !name ||
      typeof name !== "string" ||
      name.trim() === "" ||
      name.length > 100
    ) {
      throw new BadRequestException("Invalid preset name format or length");
    }
    // SEC-SENTINEL: Validate input pattern to prevent directory traversal, SQL injection, null-bytes, or malicious attacks
    if (
      name.startsWith('/') ||
      name.includes('//') ||
      name.includes('\\') ||
      name.includes('..') ||
      name.includes(';') ||
      name.includes('\0')
    ) {
      throw new BadRequestException("Invalid characters or path traversal attempt in preset name");
    }
    // SEC-SENTINEL: Prevent HTML tag injection or XSS payloads
    if (/<[a-zA-Z!/]/.test(name)) {
      throw new BadRequestException("Preset name cannot contain HTML tags or tag-like structures");
    }
    // SEC-SENTINEL: Enforce strict character whitelist matching CreateStrategyPresetDto to prevent injection vectors
    if (!/^[a-zA-Z0-9_\s.\-()><=%+,\[\]/]+$/.test(name)) {
      throw new BadRequestException("Preset name contains invalid characters");
    }
  }

  @Get()
  async listPresets() {
    return this.presetRepository.find({
      order: { name: "ASC" },
    });
  }

  @Post()
  async savePreset(@Body() body: CreateStrategyPresetDto, @Req() req: Request) {
    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");

    // SEC-SENTINEL: Defense-in-depth validation of the outer preset DTO and strategy configuration
    // SENTINEL: Enforce whitelist and forbidNonWhitelisted to prevent arbitrary parameter injection/pollution in preset configuration
    const presetDto = plainToInstance(CreateStrategyPresetDto, body || {});
    const dtoErrors = await validate(presetDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      this.logger.warn(
        `Preset DTO validation failed: ${JSON.stringify(detailedErrors)}`,
      );
      throw new BadRequestException({
        message: "Invalid strategy preset parameters",
        detail: detailedErrors,
      });
    }

    const normalizedName = typeof presetDto.name === "string" ? presetDto.name.trim() : "";
    if (!normalizedName) {
      throw new BadRequestException("Preset name cannot be empty");
    }

    const configInstance = plainToInstance(SessionConfig, presetDto.config || {});
    const errors = await validate(configInstance, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length > 0) {
      const detailedErrors = formatValidationErrors(errors);
      this.logger.warn(
        `Preset validation failed for "${normalizedName}": ${JSON.stringify(detailedErrors)}`,
      );
      throw new BadRequestException({
        message: "Invalid strategy configuration in preset",
        detail: detailedErrors,
      });
    }

    let preset = await this.presetRepository.findOne({
      where: { name: normalizedName },
    });

    if (preset && presetDto.overwrite === false) {
      this.logger.warn(
        `Preset save blocked (overwrite=false): "${normalizedName}" already exists (requested by ${clientIp})`,
      );
      throw new ConflictException(
        `A preset named "${normalizedName}" already exists. Choose a different name or confirm overwrite.`,
      );
    }

    const action = preset ? "UPDATE_PRESET" : "CREATE_PRESET";
    if (preset) {
      preset.config = presetDto.config;
      await this.presetRepository.save(preset);
      this.logger.log(`Preset updated: ${normalizedName} by ${clientIp}`);
    } else {
      preset = this.presetRepository.create({
        name: normalizedName,
        config: presetDto.config,
      });
      await this.presetRepository.save(preset);
      this.logger.log(`New preset created: ${normalizedName} by ${clientIp}`);
    }

    await this.auditLog.log({
      action,
      actor: clientIp,
      ip: clientIp,
      userAgent: req.headers["user-agent"],
      details: { name: normalizedName },
    });

    return preset;
  }

  @Patch()
  async patchPresetByQuery(
    @Query("name") name: string,
    @Body() body: PatchStrategyPresetDto,
    @Req() req: Request,
  ) {
    return this.patchPreset(name, body, req);
  }

  @Patch(":name")
  async patchPreset(
    @Param("name") name: string,
    @Body() body: PatchStrategyPresetDto,
    @Req() req: Request,
  ) {
    this.validatePresetName(name);
    const normalizedName = name.trim();
    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");

    const patchDto = plainToInstance(PatchStrategyPresetDto, body || {});
    const dtoErrors = await validate(patchDto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      this.logger.warn(
        `Preset patch DTO validation failed for "${normalizedName}": ${JSON.stringify(detailedErrors)}`,
      );
      throw new BadRequestException({
        message: "Invalid strategy preset patch parameters",
        detail: detailedErrors,
      });
    }

    const rawConfig =
      req?.body && typeof req.body === "object" && req.body.config && typeof req.body.config === "object"
        ? req.body.config
        : body?.config && typeof body.config === "object"
          ? body.config
          : {};

    const partialConfig = retainExplicitKeys(
      plainToInstance(SessionConfig, patchDto.config || {}),
      rawConfig,
    );
    const partialErrors = await validate(partialConfig, {
      whitelist: true,
      forbidNonWhitelisted: true,
      skipMissingProperties: true,
    });
    if (partialErrors.length > 0) {
      const detailedErrors = formatValidationErrors(partialErrors);
      this.logger.warn(
        `Preset partial config validation failed for "${normalizedName}": ${JSON.stringify(detailedErrors)}`,
      );
      throw new BadRequestException({
        message: "Invalid configuration parameters in preset patch",
        detail: detailedErrors,
      });
    }

    const preset = await this.presetRepository.findOne({
      where: { name: normalizedName },
    });
    if (!preset) {
      throw new NotFoundException(`Preset with name "${normalizedName}" not found`);
    }

    const mergedConfig = applyConfigPatch(
      preset.config || {},
      partialConfig,
      { targetStrategyLabel: patchDto.target_strategy_label },
    );

    const mergedInstance = plainToInstance(SessionConfig, mergedConfig);
    const mergedErrors = await validate(mergedInstance, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (mergedErrors.length > 0) {
      const detailedErrors = formatValidationErrors(mergedErrors);
      this.logger.warn(
        `Merged preset config validation failed for "${normalizedName}": ${JSON.stringify(detailedErrors)}`,
      );
      throw new BadRequestException({
        message: "Invalid merged strategy configuration in preset",
        detail: detailedErrors,
      });
    }

    preset.config = mergedConfig;
    await this.presetRepository.save(preset);
    this.logger.log(
      `Preset patched: ${normalizedName}${patchDto.target_strategy_label ? ` (target: ${patchDto.target_strategy_label})` : ""} by ${clientIp}`,
    );

    await this.auditLog.log({
      action: "PATCH_PRESET",
      actor: clientIp,
      ip: clientIp,
      userAgent: req.headers["user-agent"],
      details: {
        name: normalizedName,
        targetStrategyLabel: patchDto.target_strategy_label || null,
        patchedKeys: Object.keys(partialConfig || {}),
      },
    });

    return preset;
  }

  @Delete()
  async deletePresetByQuery(@Query("name") name: string, @Req() req: Request) {
    return this.deletePreset(name, req);
  }

  @Delete(":name")
  async deletePreset(@Param("name") name: string, @Req() req: Request) {
    this.validatePresetName(name);
    const normalizedName = name.trim();
    const clientIp =
      req.ip || extractIp(req.headers, req.socket?.remoteAddress || "unknown");

    const preset = await this.presetRepository.findOne({
      where: { name: normalizedName },
    });

    if (!preset) {
      throw new NotFoundException(`Preset with name "${normalizedName}" not found`);
    }

    // Guard: prevent deleting a preset that is actively attached to a running session
    if (this.sessionRepository) {
      const activeSessions = await this.sessionRepository.find({
        where: { running: true },
      });
      const presetInnerLabel =
        typeof (preset.config as any)?.strategy_label === "string"
          ? (preset.config as any).strategy_label.trim()
          : "";
      const labelsToCheck = new Set(
        [normalizedName, presetInnerLabel].filter(Boolean),
      );
      for (const s of activeSessions) {
        const cfg = (s?.config || {}) as Record<string, any>;
        const baseLabel = String(
          cfg.strategy_label || s?.strategyLabel || "",
        ).trim();
        const variantLabels: string[] = Array.isArray(cfg.strategy_variants)
          ? cfg.strategy_variants
              .map((v: any) => String(v?.strategy_label || "").trim())
              .filter(Boolean)
          : [];
        const isBase = Boolean(baseLabel && labelsToCheck.has(baseLabel));
        const isVariant = variantLabels.some((lbl) => labelsToCheck.has(lbl));
        if (isBase || isVariant) {
          throw new ConflictException(
            `Preset "${normalizedName}" is currently attached to an active session as a ${isBase ? "base strategy" : "variant"}. Stop or remove it from the running session first.`,
          );
        }
      }
    }

    await this.presetRepository.remove(preset);
    this.logger.log(`Preset deleted: ${normalizedName} by ${clientIp}`);

    await this.auditLog.log({
      action: "DELETE_PRESET",
      actor: clientIp,
      ip: clientIp,
      userAgent: req.headers["user-agent"],
      details: { name: normalizedName },
    });

    return { success: true };
  }
}
