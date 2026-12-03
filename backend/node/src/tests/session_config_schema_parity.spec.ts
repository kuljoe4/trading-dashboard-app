import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SessionConfig } from '../models/SessionConfig';
import { UpdateSessionDto } from '../trading/dto/session.dto';
import { CreateStrategyPresetDto } from '../trading/dto/strategy-preset.dto';

describe('SessionConfig Frontend/Backend Schema Parity', () => {
  it('keeps frontend sessionConfigAllowedKeys in strict 1:1 parity with backend SessionConfig', () => {
    const repoRoot = path.resolve(__dirname, '../../../..');
    const clientJsPath = path.join(repoRoot, 'frontend/src/api/client.js');
    const sessionConfigPath = path.join(repoRoot, 'backend/node/src/models/SessionConfig.ts');

    const clientJs = fs.readFileSync(clientJsPath, 'utf8');
    const arrMatch = clientJs.match(/const sessionConfigAllowedKeys = \[([\s\S]*?)\]/);
    expect(arrMatch).not.toBeNull();
    const frontendKeys = [...arrMatch![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

    const sessionTs = fs.readFileSync(sessionConfigPath, 'utf8');
    const classBody = sessionTs.slice(sessionTs.indexOf('export class SessionConfig'));
    const backendKeys = [...classBody.matchAll(/^\s{2}([a-zA-Z0-9_]+)\??\s*:/gm)].map((m) => m[1]);

    const frontendSet = new Set(frontendKeys);
    const backendSet = new Set(backendKeys);

    const missingInBackend = frontendKeys.filter((k) => !backendSet.has(k));
    const missingInFrontend = backendKeys.filter((k) => !frontendSet.has(k));

    expect(missingInBackend).toEqual([]);
    expect(missingInFrontend).toEqual([]);
  });

  it('accepts macd_div_mode, macd_div_min_score, and macd_div_pivot_window on root and strategy_variants', async () => {
    const payload = {
      config: {
        strategy_label: 'Base Strategy',
        macd_div_mode: 'all',
        macd_div_min_score: 65,
        macd_div_pivot_window: 3,
        sl_min_pct: 0.05,
        knife_auto_ratchet_be_rr: 8.0,
        strategy_variants: [
          {
            strategy_label: 'Variant 1',
            macd_div_mode: 'regular',
            macd_div_min_score: 70,
            macd_div_pivot_window: 2,
          },
          {
            strategy_label: 'MacdDiv25 14 50',
            macd_div_mode: 'convergence',
            macd_div_min_score: 50,
            macd_div_pivot_window: 5,
          },
        ],
      },
    };

    const updateDto = plainToInstance(UpdateSessionDto, payload);
    const updateErrors = await validate(updateDto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(updateErrors).toEqual([]);

    const presetDto = plainToInstance(CreateStrategyPresetDto, {
      name: 'MacdDiv25 Preset',
      config: payload.config,
    });
    const presetErrors = await validate(presetDto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(presetErrors).toEqual([]);
  });

  it('rejects out-of-range or invalid macd_div_* values and unknown properties', async () => {
    const invalidCases = [
      { macd_div_mode: 'invalid_mode' },
      { macd_div_min_score: -1 },
      { macd_div_min_score: 101 },
      { macd_div_pivot_window: 1 },
      { macd_div_pivot_window: 6 },
      { unknown_injected_prop: true },
    ];

    for (const invalidPatch of invalidCases) {
      const instance = plainToInstance(SessionConfig, invalidPatch);
      const errors = await validate(instance, {
        whitelist: true,
        forbidNonWhitelisted: true,
        skipMissingProperties: true,
      });
      expect(errors.length).toBeGreaterThan(0);
    }
  });
});
