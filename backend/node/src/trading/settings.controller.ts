import { Body, Controller, Get, Post, UseGuards, Logger, Req, BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Request } from 'express';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Settings as SettingsEntity } from '../models/entities/Settings.entity';
import { UpdateKeysDto } from './dto/update-keys.dto';
import { ValidateKeysDto } from './dto/validate-keys.dto';
import { UpdateUiPreferencesDto } from './dto/update-ui-preferences.dto';
import {
  extractStoredConfigSectionOrder,
  validateAndNormalizeConfigSectionOrder,
} from './ui-preferences.util';
import { encrypt, decrypt } from '../lib/crypto';
import { ApiKeyGuard } from '../lib/api-key.guard';
import { extractIp, isAuthRateLimited } from '../lib/throttle';
import { AuditLogService } from './audit-log.service';
import { BinanceClientFactory } from '../lib/binanceClientFactory';
import { formatValidationErrors, sanitize } from '../lib/logger';

/**
 * Securely masks API keys and secrets.
 * If the key is shorter than 16 characters, it is fully masked to prevent leakage of short or test credentials.
 * If the key is 16 characters or longer, only the first 4 and last 4 characters are shown, with '...' in between.
 */
export function maskApiKey(key: any): string {
  if (!key || typeof key !== 'string') return '';
  const trimmed = key.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.length < 16) {
    return '*'.repeat(Math.min(trimmed.length, 8));
  }
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

@Controller('settings')
@UseGuards(ApiKeyGuard)
export class SettingsController {
  private readonly logger = new Logger(SettingsController.name);

  constructor(
    @InjectRepository(SettingsEntity)
    private settingsRepository: Repository<SettingsEntity>,
    private readonly auditLog: AuditLogService,
    private readonly binanceClientFactory: BinanceClientFactory,
  ) {}

  @Get('keys')
  async getKeys(@Req() req: Request) {
    const settings = await this.settingsRepository.findOne({
      where: { id: 'default' },
      select: ['id', 'binance_api_key', 'binance_testnet_api_key', 'proxy_url'] as any
    });

    const clientIp = req.ip || extractIp(req.headers, req.socket?.remoteAddress || 'unknown');
    const userAgent = req.headers['user-agent'];

    await this.auditLog.log({
      action: 'VIEW_EXCHANGE_KEYS',
      actor: clientIp,
      ip: clientIp,
      userAgent,
      level: 'INFO'
    });

    const apiKey = decrypt(settings?.binance_api_key);
    const testnetApiKey = decrypt(settings?.binance_testnet_api_key);

    return {
      api_key: maskApiKey(apiKey),
      testnet_api_key: maskApiKey(testnetApiKey),
      proxy_url: settings?.proxy_url || '',
    };
  }

  @Post('keys/validate')
  async validateKeys(@Body() body: ValidateKeysDto, @Req() req: Request) {
    const clientIp = req.ip || extractIp(req.headers, req.socket?.remoteAddress || 'unknown');
    if (isAuthRateLimited(clientIp)) {
      throw new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS);
    }
    // SEC-SENTINEL: Defense-in-depth validation of ValidateKeysDto payload
    const keysDto = plainToInstance(ValidateKeysDto, body || {});
    const dtoErrors = await validate(keysDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: 'Invalid key validation parameters',
        detail: detailedErrors,
      });
    }

    const results: any = {
      valid: true,
      checks: []
    };

    const settings = await this.settingsRepository.findOne({
      where: { id: 'default' },
    });

    const savedApiKey = decrypt(settings?.binance_api_key);
    const savedApiSecret = decrypt(settings?.binance_api_secret);
    const savedTestnetKey = decrypt(settings?.binance_testnet_api_key);
    const savedTestnetSecret = decrypt(settings?.binance_testnet_api_secret);

    // Test live key and secret using signed futuresAccountBalanceV3 endpoint
    let liveKeyToTest = body.api_key;
    let liveSecretToTest = body.api_secret;

    const isLiveMaskedOrEmpty = !liveKeyToTest || liveKeyToTest.includes('...') || liveKeyToTest.trim() === '';
    if (isLiveMaskedOrEmpty) {
      liveKeyToTest = savedApiKey;
      liveSecretToTest = savedApiSecret;
    }

    if (liveKeyToTest && liveSecretToTest) {
      try {
        const proxyToUse = body.proxy_url !== undefined ? body.proxy_url : settings?.proxy_url;
        const client = this.binanceClientFactory.createClient(liveKeyToTest.trim(), liveSecretToTest.trim(), false, proxyToUse || undefined);
        const res = await client.restAPI.futuresAccountBalanceV3({ asset: 'USDT' } as any);
        if (res && (res.status === 200 || res.status === 201)) {
          results.checks.push({
            type: 'live',
            status: 'valid',
            message: 'Live API key & secret are valid and can access Binance'
          });
        } else {
          throw new Error(`Unexpected status ${res ? res.status : 'unknown'}`);
        }
      } catch (err: any) {
        results.valid = false;
        const code = err.code || (err.data ? err.data.code : null);
        const rawMsg = err.data?.msg || err.message || 'Verification failed';
        // SENTINEL: Sanitize error messages to mask sensitive credentials (e.g. API keys, secrets) before returning to response or logging
        const errMsg = sanitize(rawMsg);
        results.checks.push({
          type: 'live',
          status: 'invalid',
          message: `Live key failed: ${errMsg}`,
          code: code
        });
        // SENTINEL: Only log safe fields to prevent leakage of credentials in full error objects
        this.logger.error(`Live API key validation failed: ${JSON.stringify({ msg: errMsg, code })}`);
      }
    } else if (body.api_key && !isLiveMaskedOrEmpty && !liveSecretToTest) {
      results.valid = false;
      results.checks.push({
        type: 'live',
        status: 'invalid',
        message: 'Secret key is required to validate the API key'
      });
    }

    // Test testnet key and secret using signed futuresAccountBalanceV3 endpoint
    let testnetKeyToTest = body.testnet_api_key;
    let testnetSecretToTest = body.testnet_api_secret;

    const isTestnetMaskedOrEmpty = !testnetKeyToTest || testnetKeyToTest.includes('...') || testnetKeyToTest.trim() === '';
    if (isTestnetMaskedOrEmpty) {
      testnetKeyToTest = savedTestnetKey;
      testnetSecretToTest = savedTestnetSecret;
    }

    if (testnetKeyToTest && testnetSecretToTest) {
      try {
        const proxyToUse = body.proxy_url !== undefined ? body.proxy_url : settings?.proxy_url;
        const client = this.binanceClientFactory.createClient(testnetKeyToTest.trim(), testnetSecretToTest.trim(), true, proxyToUse || undefined);
        const res = await client.restAPI.futuresAccountBalanceV3({ asset: 'USDT' } as any);
        if (res && (res.status === 200 || res.status === 201)) {
          results.checks.push({
            type: 'testnet',
            status: 'valid',
            message: 'Testnet API key & secret are valid and can access Binance Testnet'
          });
        } else {
          throw new Error(`Unexpected status ${res ? res.status : 'unknown'}`);
        }
      } catch (err: any) {
        results.valid = false;
        const code = err.code || (err.data ? err.data.code : null);
        const rawMsg = err.data?.msg || err.message || 'Verification failed';
        // SENTINEL: Sanitize error messages to mask sensitive credentials (e.g. API keys, secrets) before returning to response or logging
        const errMsg = sanitize(rawMsg);
        results.checks.push({
          type: 'testnet',
          status: 'invalid',
          message: `Testnet key failed: ${errMsg}`,
          code: code
        });
        // SENTINEL: Only log safe fields to prevent leakage of credentials in full error objects
        this.logger.error(`Testnet API key validation failed: ${JSON.stringify({ msg: errMsg, code })}`);
      }
    } else if (body.testnet_api_key && !isTestnetMaskedOrEmpty && !testnetSecretToTest) {
      results.valid = false;
      results.checks.push({
        type: 'testnet',
        status: 'invalid',
        message: 'Testnet secret key is required to validate the API key'
      });
    }

    return results;
  }

  @Post('keys')
  async updateKeys(@Body() body: UpdateKeysDto, @Req() req: Request) {
    const clientIp = req.ip || extractIp(req.headers, req.socket?.remoteAddress || 'unknown');
    if (isAuthRateLimited(clientIp)) {
      throw new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS);
    }
    // SEC-SENTINEL: Defense-in-depth validation of UpdateKeysDto payload
    const keysDto = plainToInstance(UpdateKeysDto, body || {});
    const dtoErrors = await validate(keysDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      const detailedErrors = formatValidationErrors(dtoErrors);
      throw new BadRequestException({
        message: 'Invalid API key parameters',
        detail: detailedErrors,
      });
    }

    try {
      let settings = await this.settingsRepository.findOne({
        where: { id: 'default' },
        select: ['id', 'binance_api_key', 'binance_api_secret', 'binance_testnet_api_key', 'binance_testnet_api_secret', 'proxy_url'] as any
      });
      
      if (!settings) {
        this.logger.log('Settings record not found, creating new one with id=default');
        settings = this.settingsRepository.create({ id: 'default' });
      }

      const updatedFields: string[] = [];
      const clientIp = req.ip || extractIp(req.headers, req.socket?.remoteAddress || 'unknown');
      const userAgent = req.headers['user-agent'];

      // Security: Only update if explicitly provided to prevent accidental deletion
      // Also trim whitespace to prevent common copy-paste issues
      // SENTINEL: Ignore any updates containing the masked representation "..." to prevent credential corruption
      if (body.api_key !== undefined) {
        const trimmedKey = body.api_key.trim();
        if (trimmedKey) {
          if (trimmedKey.includes('...')) {
            this.logger.warn(`Skipped updating live API key as it contains masked characters (...)`);
          } else {
            settings.binance_api_key = encrypt(trimmedKey);
            updatedFields.push('binance_api_key');
          }
        }
      }
      if (body.api_secret !== undefined) {
        const trimmedSecret = body.api_secret.trim();
        if (trimmedSecret) {
          if (trimmedSecret.includes('...')) {
            this.logger.warn(`Skipped updating live API secret as it contains masked characters (...)`);
          } else {
            settings.binance_api_secret = encrypt(trimmedSecret);
            updatedFields.push('binance_api_secret');
          }
        }
      }

      if (body.testnet_api_key !== undefined) {
        const trimmedKey = body.testnet_api_key.trim();
        if (trimmedKey) {
          if (trimmedKey.includes('...')) {
            this.logger.warn(`Skipped updating testnet API key as it contains masked characters (...)`);
          } else {
            settings.binance_testnet_api_key = encrypt(trimmedKey);
            updatedFields.push('binance_testnet_api_key');
          }
        }
      }
      if (body.testnet_api_secret !== undefined) {
        const trimmedSecret = body.testnet_api_secret.trim();
        if (trimmedSecret) {
          if (trimmedSecret.includes('...')) {
            this.logger.warn(`Skipped updating testnet API secret as it contains masked characters (...)`);
          } else {
            settings.binance_testnet_api_secret = encrypt(trimmedSecret);
            updatedFields.push('binance_testnet_api_secret');
          }
        }
      }

      if (body.proxy_url !== undefined) {
        const trimmedProxy = body.proxy_url.trim();
        settings.proxy_url = trimmedProxy || null;
        updatedFields.push('proxy_url');
      }

      if (updatedFields.length > 0) {
        this.logger.warn(`AUDIT: Binance API credentials (${updatedFields.join(', ')}) updated from IP: ${clientIp}`);

        await this.auditLog.log({
          action: 'UPDATE_EXCHANGE_CREDENTIALS',
          actor: clientIp,
          ip: clientIp,
          userAgent,
          details: { fields: updatedFields }
        });
      }

      this.logger.log(`Saving settings to database: ${JSON.stringify({ id: settings.id })}`);
      await this.settingsRepository.save(settings);
      this.logger.log('Settings saved successfully');

      return { status: 'saved' };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to update API keys: ${errorMsg}`);
      // SENTINEL: Do NOT use JSON.stringify(err) as it can leak credentials if the error contains the settings entity
      this.logger.error(`Update failed for IP: ${req.ip || 'unknown'}`);
      throw err;
    }
  }

  @Get('ui-preferences')
  async getUiPreferences() {
    const settings = await this.settingsRepository.findOne({
      where: { id: 'default' },
      select: ['id', 'ui_preferences'] as any,
    });

    return {
      config_section_order: extractStoredConfigSectionOrder(settings?.ui_preferences),
    };
  }

  @Post('ui-preferences')
  async updateUiPreferences(@Body() body: UpdateUiPreferencesDto, @Req() req: Request) {
    const clientIp = req.ip || extractIp(req.headers, req.socket?.remoteAddress || 'unknown');
    if (isAuthRateLimited(clientIp)) {
      throw new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS);
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid UI preferences payload');
    }

    const rawKeys = Object.keys(body);
    if (rawKeys.some((k) => k === '__proto__' || k === 'constructor' || k === 'prototype')) {
      throw new BadRequestException('Invalid UI preferences payload');
    }

    const prefsDto = plainToInstance(UpdateUiPreferencesDto, body);
    const dtoErrors = await validate(prefsDto, { whitelist: true, forbidNonWhitelisted: true });
    if (dtoErrors.length > 0) {
      throw new BadRequestException({
        message: 'Invalid UI preferences parameters',
        detail: formatValidationErrors(dtoErrors),
      });
    }

    let normalizedOrder: Record<string, string[]> | undefined;
    if (body.config_section_order !== undefined) {
      try {
        normalizedOrder = validateAndNormalizeConfigSectionOrder(body.config_section_order);
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : 'Invalid config_section_order');
      }
    }

    let settings = await this.settingsRepository.findOne({
      where: { id: 'default' },
      select: ['id', 'ui_preferences'] as any,
    });

    if (!settings) {
      settings = this.settingsRepository.create({ id: 'default' });
    }

    const currentPrefs =
      settings.ui_preferences && typeof settings.ui_preferences === 'object' && !Array.isArray(settings.ui_preferences)
        ? { ...settings.ui_preferences }
        : {};

    if (normalizedOrder !== undefined) {
      currentPrefs.config_section_order = normalizedOrder;
    }

    settings.ui_preferences = currentPrefs;
    await this.settingsRepository.save(settings);

    return {
      status: 'saved',
      config_section_order: extractStoredConfigSectionOrder(settings.ui_preferences),
    };
  }
}
