import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { promises as fs } from 'fs';
import * as path from 'path';
import { AuditLog as AuditLogEntity } from '../models/entities/AuditLog.entity';
import { sanitize } from '../lib/logger';

export const PROMOTION_AUDIT_ACTIONS = [
  'STRATEGY_PROMOTION',
  'STRATEGY_DEMOTION',
  'STRATEGY_CONFIG_CHANGE',
] as const;

export interface ConfigDiffItem {
  field: string;
  label: string;
  category: 'risk' | 'exit' | 'signals' | 'scope';
  before: string;
  after: string;
}

export interface PromotionEventRecord {
  id: string;
  action: 'promote' | 'demote' | 'config_change';
  strategy_label: string;
  mode: 'paper' | 'testnet' | 'live';
  timestamp: number;
  created_at: string;
  multiplier: number;
  prev_risk_pct_per_trade: number;
  next_risk_pct_per_trade: number;
  prev_max_total_risk_pct: number;
  next_max_total_risk_pct: number;
  prev_concurrent_slots?: number;
  next_concurrent_slots?: number;
  paused_strategy?: boolean;
  applied_targets?: string[];
  source?: string;
  window_days?: number;
  note?: string;
  edit_count?: number;
  categories?: Array<'risk' | 'exit' | 'signals' | 'scope'>;
  changes?: ConfigDiffItem[];
  metrics?: {
    net_pnl?: number;
    win_rate?: number;
    profit_factor?: number;
    trades_count?: number;
    wins?: number;
    losses?: number;
    scratches?: number;
    avg_r?: number | null;
    gross_profit?: number;
    gross_loss?: number;
    rank?: number;
  };
}

@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(
    @InjectRepository(AuditLogEntity)
    private readonly auditLogRepository: Repository<AuditLogEntity>,
  ) {}

  async log(params: {
    action: string;
    actor?: string;
    ip?: string;
    userAgent?: string;
    resourceId?: string;
    details?: any;
    level?: 'INFO' | 'WARN' | 'ERROR' | 'CRITICAL';
    timestamp?: Date;
  }): Promise<AuditLogEntity | null> {
    let sanitizedParams: any;
    try {
      // SENTINEL: Truncate and sanitize metadata to prevent storage exhaustion and injection.
      // Robustly handles array inputs (e.g. from multi-value headers) by joining them.
      const sanitizeMeta = (val: any, max: number) => {
        if (!val) return undefined;
        const str = Array.isArray(val) ? val.join(', ') : String(val);
        return str.replace(/[^\x20-\x7E]/g, '').substring(0, max);
      };

      const { timestamp: explicitTs, ...restParams } = params;
      sanitizedParams = {
        ...restParams,
        actor: sanitizeMeta(params.actor, 255),
        ip: sanitizeMeta(params.ip, 45),
        userAgent: sanitizeMeta(params.userAgent, 1024),
        resourceId: sanitizeMeta(params.resourceId, 100),
        // SENTINEL: Sanitize details to prevent accidental credential leakage in audit logs
        details: params.details ? sanitize(params.details) : undefined,
      };

      // SENTINEL: Strictly sanitize and validate level to prevent TypeORM database column overflows.
      const sanitizedLevel = params.level && typeof params.level === 'string' && /^[A-Z]{3,20}$/.test(params.level)
        ? params.level
        : 'INFO';

      const entry: AuditLogEntity = this.auditLogRepository.create({
        ...sanitizedParams,
        level: sanitizedLevel,
        timestamp: explicitTs instanceof Date && !isNaN(explicitTs.getTime()) ? explicitTs : new Date(),
      } as Partial<AuditLogEntity>);
      const saved = await this.auditLogRepository.save(entry);
      const savedEntry = Array.isArray(saved) ? saved[0] : saved;
      return (savedEntry as AuditLogEntity) || entry;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      
      // Fallback: If DB driver is disconnected (shutdown path), persist audit logs to disk silently
      const isDriverError = errMsg.includes('Driver not Connected') || errMsg.includes('Not connected');
      if (!isDriverError) {
        this.logger.error(`Failed to save audit log: ${errMsg}`);
      }

      try {
        // SENTINEL: Ensure fallback log is sanitized even if the main try block failed partially.
        // We prioritize sanitizing 'details' to prevent credential leakage.
        const fallbackData = sanitizedParams || {
            ...params,
            details: params.details ? sanitize(params.details) : undefined
        };

        if (isDriverError) {
          let fallbackDir = path.join(process.cwd(), 'logs');
          let fallbackFile = path.join(fallbackDir, 'audit-fallback.log');
          try {
            await fs.mkdir(fallbackDir, { recursive: true });
          } catch (mkdirErr: any) {
            if (mkdirErr.code === 'EACCES') {
              fallbackDir = path.join('/tmp', 'logs');
              fallbackFile = path.join(fallbackDir, 'audit-fallback.log');
              await fs.mkdir(fallbackDir, { recursive: true });
            } else {
              throw mkdirErr;
            }
          }
          const line = `${new Date().toISOString()} ${JSON.stringify(fallbackData)}\n`;
          await fs.appendFile(fallbackFile, line, { encoding: 'utf8' });
          this.logger.warn(`Audit log written to fallback file: ${fallbackFile}`);
        }
      } catch (e2) {
        this.logger.error(`Failed to write audit fallback: ${e2 instanceof Error ? e2.message : String(e2)}`);
      }
      return null;
    }
  }

  /**
   * Fetches compact strategy promotion, demotion & config-change lifecycle records from audit_logs
   * using strictly parameterized queries and bounded result limits.
   */
  async findPromotionEvents(options: {
    mode?: string;
    strategyLabel?: string;
    action?: 'promote' | 'demote' | 'config_change';
    limit?: number;
  } = {}): Promise<PromotionEventRecord[]> {
    const safeLimit = Math.min(500, Math.max(1, Number(options.limit) || 200));
    const actions: string[] =
      options.action === 'promote'
        ? ['STRATEGY_PROMOTION']
        : options.action === 'demote'
          ? ['STRATEGY_DEMOTION']
          : options.action === 'config_change'
            ? ['STRATEGY_CONFIG_CHANGE']
            : [...PROMOTION_AUDIT_ACTIONS];

    try {
      const qb = this.auditLogRepository
        .createQueryBuilder('audit')
        .select(['audit.id', 'audit.timestamp', 'audit.action', 'audit.resourceId', 'audit.details'])
        .where('audit.action IN (:...actions)', { actions })
        .orderBy('audit.timestamp', 'DESC')
        .take(safeLimit);

      if (options.strategyLabel && options.strategyLabel.trim()) {
        qb.andWhere('audit.resourceId = :strategyLabel', {
          strategyLabel: options.strategyLabel.trim().slice(0, 100),
        });
      }

      const normMode = options.mode ? String(options.mode).toLowerCase() : null;
      if (normMode && ['paper', 'testnet', 'live'].includes(normMode)) {
        qb.andWhere("audit.details ->> 'mode' = :mode", { mode: normMode });
      }

      const rows = await qb.getMany();
      return rows.map((row) => AuditLogService.toPromotionEventRecord(row));
    } catch (err) {
      this.logger.error(`Failed to load promotion events: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /**
   * Updates an existing timeline audit record in place (used to coalesce rapid back-to-back config edits).
   */
  async updateAuditDetails(id: string, details: any, timestamp?: Date): Promise<boolean> {
    if (!id || typeof (this.auditLogRepository as any).update !== 'function') return false;
    try {
      const sanitizedDetails = details ? sanitize(details) : undefined;
      await this.auditLogRepository.update(
        { id },
        {
          details: sanitizedDetails,
          ...(timestamp instanceof Date && !isNaN(timestamp.getTime()) ? { timestamp } : {}),
        } as any,
      );
      return true;
    } catch (err) {
      this.logger.error(`Failed to coalesce audit log ${id}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  static toPromotionEventRecord(row: Partial<AuditLogEntity>): PromotionEventRecord {
    const d = (row.details && typeof row.details === 'object') ? row.details : {};
    const tsDate = row.timestamp instanceof Date ? row.timestamp : new Date(row.timestamp || d.timestamp || Date.now());
    const tsMs = Number.isFinite(Number(d.timestamp)) && Number(d.timestamp) > 0
      ? Number(d.timestamp)
      : tsDate.getTime();
    const resolvedAction: 'promote' | 'demote' | 'config_change' =
      row.action === 'STRATEGY_CONFIG_CHANGE' || d.action === 'config_change'
        ? 'config_change'
        : row.action === 'STRATEGY_DEMOTION' || d.action === 'demote'
          ? 'demote'
          : 'promote';
    const rawMode = String(d.mode || 'paper').toLowerCase();
    const resolvedMode: 'paper' | 'testnet' | 'live' =
      rawMode === 'live' || rawMode === 'testnet' ? rawMode : 'paper';

    const changes: ConfigDiffItem[] | undefined = Array.isArray(d.changes)
      ? d.changes
          .slice(0, 20)
          .filter((c: any) => c && typeof c === 'object' && typeof c.field === 'string')
          .map((c: any) => ({
            field: String(c.field).slice(0, 64),
            label: String(c.label || c.field).slice(0, 64),
            category: (['risk', 'exit', 'signals', 'scope'].includes(String(c.category))
              ? String(c.category)
              : 'scope') as ConfigDiffItem['category'],
            before: String(c.before ?? '—').slice(0, 80),
            after: String(c.after ?? '—').slice(0, 80),
          }))
      : undefined;

    const categories = Array.isArray(d.categories)
      ? d.categories
          .filter((c: any) => ['risk', 'exit', 'signals', 'scope'].includes(String(c)))
          .slice(0, 6)
      : undefined;

    return {
      id: row.id || `${resolvedAction === 'config_change' ? 'cfg' : 'promo'}-${tsMs}`,
      action: resolvedAction,
      strategy_label: String(d.strategy_label || row.resourceId || 'Momentum Strategy'),
      mode: resolvedMode,
      timestamp: tsMs,
      created_at: new Date(tsMs).toISOString(),
      multiplier: Number.isFinite(Number(d.multiplier))
        ? Number(d.multiplier)
        : (resolvedAction === 'demote' ? 0.5 : resolvedAction === 'config_change' ? 1 : 2),
      prev_risk_pct_per_trade: Number(d.prev_risk_pct_per_trade) || 0,
      next_risk_pct_per_trade: Number(d.next_risk_pct_per_trade) || 0,
      prev_max_total_risk_pct: Number(d.prev_max_total_risk_pct) || 0,
      next_max_total_risk_pct: Number(d.next_max_total_risk_pct) || 0,
      ...(d.prev_concurrent_slots !== undefined ? { prev_concurrent_slots: Number(d.prev_concurrent_slots) } : {}),
      ...(d.next_concurrent_slots !== undefined ? { next_concurrent_slots: Number(d.next_concurrent_slots) } : {}),
      ...(typeof d.paused_strategy === 'boolean' ? { paused_strategy: d.paused_strategy } : {}),
      ...(Array.isArray(d.applied_targets) ? { applied_targets: d.applied_targets.slice(0, 6).map(String) } : {}),
      ...(d.source ? { source: String(d.source) } : {}),
      ...(Number.isFinite(Number(d.window_days)) ? { window_days: Number(d.window_days) } : {}),
      ...(d.note ? { note: String(d.note) } : {}),
      ...(Number.isFinite(Number(d.edit_count)) && Number(d.edit_count) > 1 ? { edit_count: Number(d.edit_count) } : {}),
      ...(categories && categories.length > 0 ? { categories } : {}),
      ...(changes && changes.length > 0 ? { changes } : {}),
      ...(d.metrics && typeof d.metrics === 'object' ? { metrics: d.metrics } : {}),
    };
  }

  /**
   * SENTINEL: Remove old audit logs to prevent storage exhaustion.
   * Defaults to 90 days of retention. Preserves strategy promotion/demotion lifecycle timeline events.
   */
  async cleanup(days = 90) {
    try {
      const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const qb = this.auditLogRepository
        .createQueryBuilder()
        .delete()
        .where("timestamp < :cutoff", { cutoff });
      if (typeof (qb as any).andWhere === 'function') {
        (qb as any).andWhere("action NOT IN (:...preservedActions)", {
          preservedActions: [...PROMOTION_AUDIT_ACTIONS],
        });
      }
      const result = await qb.execute();

      if (result.affected && result.affected > 0) {
        this.logger.log(`Audit log cleanup: removed ${result.affected} entries older than ${days} days.`);
      }
      return result.affected || 0;
    } catch (err) {
      this.logger.error(`Failed to cleanup audit logs: ${err instanceof Error ? err.message : String(err)}`);
      return 0;
    }
  }
}
