import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuditLogService, PROMOTION_AUDIT_ACTIONS } from './audit-log.service';
import { CreatePromotionEventDto } from './dto/session.dto';

describe('Promotion & Demotion Timeline Backend', () => {
  describe('AuditLogService promotion persistence & retention', () => {
    it('queries promotion/demotion events with parameterized filters and bounded limit', async () => {
      const qb: any = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([
          {
            id: 'audit-1',
            action: 'STRATEGY_PROMOTION',
            resourceId: 'EMA14 5m 3R',
            timestamp: new Date('2026-11-28T10:00:00.000Z'),
            details: {
              action: 'promote',
              strategy_label: 'EMA14 5m 3R',
              mode: 'live',
              timestamp: Date.parse('2026-11-28T10:00:00.000Z'),
              multiplier: 2,
              prev_risk_pct_per_trade: 0.5,
              next_risk_pct_per_trade: 1.0,
              prev_max_total_risk_pct: 1.0,
              next_max_total_risk_pct: 2.0,
              metrics: { net_pnl: 245.5, win_rate: 62.5, profit_factor: 2.1, trades_count: 16 },
            },
          },
        ]),
      };
      const repo: any = {
        createQueryBuilder: jest.fn().mockReturnValue(qb),
      };
      const service = new AuditLogService(repo);

      const events = await service.findPromotionEvents({
        mode: 'live',
        strategyLabel: 'EMA14 5m 3R',
        limit: 9999, // must be clamped to 500
      });

      expect(qb.where).toHaveBeenCalledWith('audit.action IN (:...actions)', {
        actions: [...PROMOTION_AUDIT_ACTIONS],
      });
      expect(qb.andWhere).toHaveBeenCalledWith('audit.resourceId = :strategyLabel', {
        strategyLabel: 'EMA14 5m 3R',
      });
      expect(qb.andWhere).toHaveBeenCalledWith("audit.details ->> 'mode' = :mode", {
        mode: 'live',
      });
      expect(qb.take).toHaveBeenCalledWith(500);
      expect(events).toHaveLength(1);
      expect(events[0].action).toBe('promote');
      expect(events[0].strategy_label).toBe('EMA14 5m 3R');
      expect(events[0].next_risk_pct_per_trade).toBe(1.0);
    });

    it('preserves STRATEGY_PROMOTION and STRATEGY_DEMOTION records during routine audit cleanup', async () => {
      const qb: any = {
        delete: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({ affected: 3 }),
      };
      const repo: any = {
        createQueryBuilder: jest.fn().mockReturnValue(qb),
      };
      const service = new AuditLogService(repo);

      const deleted = await service.cleanup(90);

      expect(deleted).toBe(3);
      expect(qb.andWhere).toHaveBeenCalledWith('action NOT IN (:...preservedActions)', {
        preservedActions: [...PROMOTION_AUDIT_ACTIONS],
      });
    });

    it('persists explicit timestamp and returns the saved AuditLog entity', async () => {
      const explicitDate = new Date('2026-11-29T14:30:00.000Z');
      const repo: any = {
        create: jest.fn().mockImplementation((x) => ({ id: 'saved-1', ...x })),
        save: jest.fn().mockImplementation(async (x) => x),
      };
      const service = new AuditLogService(repo);

      const saved = await service.log({
        action: 'STRATEGY_DEMOTION',
        actor: 'USER',
        resourceId: 'EMA14 5m 3R',
        timestamp: explicitDate,
        details: { action: 'demote', mode: 'paper', next_risk_pct_per_trade: 0.25 },
      });

      expect(saved).not.toBeNull();
      expect(saved?.id).toBe('saved-1');
      expect(saved?.timestamp).toEqual(explicitDate);
    });
  });

  describe('CreatePromotionEventDto strict input validation', () => {
    it('accepts valid promote and demote payloads with metrics snapshots', async () => {
      const dto = plainToInstance(CreatePromotionEventDto, {
        action: 'demote',
        strategy_label: 'EMA14 5m 3R',
        mode: 'paper',
        multiplier: 0.5,
        prev_risk_pct_per_trade: 1.0,
        next_risk_pct_per_trade: 0.5,
        prev_max_total_risk_pct: 2.0,
        next_max_total_risk_pct: 1.0,
        paused_strategy: true,
        applied_targets: ['running session', 'preset'],
        source: 'history',
        window_days: 7,
        metrics: {
          net_pnl: -85.2,
          win_rate: 33.3,
          profit_factor: 0.72,
          trades_count: 9,
          wins: 3,
          losses: 6,
          avg_r: -0.21,
          gross_profit: 112.4,
          gross_loss: 197.6,
          rank: 2,
        },
      });

      const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
      expect(errors).toHaveLength(0);
    });

    it('rejects XSS-tainted labels, invalid actions, and out-of-range risk percentages', async () => {
      const xssDto = plainToInstance(CreatePromotionEventDto, {
        action: 'promote',
        strategy_label: '<script>alert(1)</script>',
        mode: 'live',
        prev_risk_pct_per_trade: 0.5,
        next_risk_pct_per_trade: 1.0,
        prev_max_total_risk_pct: 1.0,
        next_max_total_risk_pct: 2.0,
      });
      const xssErrors = await validate(xssDto);
      expect(xssErrors.length).toBeGreaterThan(0);

      const badActionDto = plainToInstance(CreatePromotionEventDto, {
        action: 'invalid_action',
        strategy_label: 'EMA14 5m 3R',
        mode: 'live',
        prev_risk_pct_per_trade: 0.5,
        next_risk_pct_per_trade: 999,
        prev_max_total_risk_pct: 1.0,
        next_max_total_risk_pct: 2.0,
      });
      const badActionErrors = await validate(badActionDto);
      expect(badActionErrors.length).toBeGreaterThan(0);
    });

    it('accepts valid config_change payloads with whitelisted changes and preserves STRATEGY_CONFIG_CHANGE', async () => {
      expect(PROMOTION_AUDIT_ACTIONS).toContain('STRATEGY_CONFIG_CHANGE');

      const cfgDto = plainToInstance(CreatePromotionEventDto, {
        action: 'config_change',
        strategy_label: 'EMA14 5m 3R',
        mode: 'live',
        note: 'SL Pct 1.5% -> 2.0% · Scan Interval 5m -> 15m',
        categories: ['risk', 'signals'],
        changes: [
          { field: 'sl_pct', label: 'SL Pct', category: 'risk', before: '1.5%', after: '2.0%' },
          { field: 'scan_interval', label: 'Scan Interval', category: 'signals', before: '5m', after: '15m' },
        ],
        source: 'config_modal',
      });
      const cfgErrors = await validate(cfgDto, { whitelist: true, forbidNonWhitelisted: true });
      expect(cfgErrors).toHaveLength(0);

      const badDiffDto = plainToInstance(CreatePromotionEventDto, {
        action: 'config_change',
        strategy_label: 'EMA14 5m 3R',
        mode: 'live',
        changes: [
          { field: 'sl_pct', label: 'SL', category: 'invalid_category', before: '1%', after: '<script>x</script>' },
        ],
      });
      const badDiffErrors = await validate(badDiffDto);
      expect(badDiffErrors.length).toBeGreaterThan(0);
    });
  });
});
