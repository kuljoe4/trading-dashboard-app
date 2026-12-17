import { BadRequestException } from "@nestjs/common";
import { Repository } from "typeorm";
import { Settings as SettingsEntity } from "../models/entities/Settings.entity";
import {
  checkTradFiAgreementWithBinance,
  pickTradFiProbeSymbolFromCatalog,
  signTradFiAgreementWithBinance,
} from "../engine/tradfi_agreement.helper";
import { decrypt } from "../lib/crypto";
import { BinanceClientFactory } from "../lib/binanceClientFactory";
import { MarketFeedService } from "../engine/market_feed.service";
import { TradingSessionService } from "../engine/trading_session.service";
import { AuditLogService } from "./audit-log.service";

export interface SessionComplianceContext {
  settingsRepository: Repository<SettingsEntity>;
  marketFeed: MarketFeedService;
  binanceClientFactory: BinanceClientFactory;
  tradingSessionService: TradingSessionService;
  auditLog: AuditLogService;
}

export async function resolveLiveBinanceCredentialsHelper(
  settingsRepository: Repository<SettingsEntity>,
): Promise<{ apiKey: string; apiSecret: string; proxyUrl?: string } | null> {
  let apiKey = "";
  let apiSecret = "";
  let proxyUrl: string | undefined;

  try {
    const settings = await settingsRepository.findOne({
      where: { id: "default" },
      select: ["id", "binance_api_key", "binance_api_secret", "proxy_url"] as any,
    });
    if (settings?.binance_api_key) apiKey = decrypt(settings.binance_api_key) || "";
    if (settings?.binance_api_secret) apiSecret = decrypt(settings.binance_api_secret) || "";
    if (settings?.proxy_url) proxyUrl = settings.proxy_url.trim();
  } catch (_) {}

  if (!apiKey) apiKey = (process.env.BINANCE_API_KEY || "").trim();
  if (!apiSecret) apiSecret = (process.env.BINANCE_API_SECRET || "").trim();
  if (!proxyUrl) proxyUrl = (process.env.PROXY_URL || process.env.HTTPS_PROXY || "").trim() || undefined;

  if (!apiKey || !apiSecret) return null;
  return { apiKey: apiKey.trim(), apiSecret: apiSecret.trim(), proxyUrl };
}

export async function pickTradFiProbeSymbolHelper(
  marketFeed: MarketFeedService,
): Promise<string> {
  try {
    const catalog = await marketFeed.getAvailableSymbols({
      includeNonUsdt: false,
    });
    return pickTradFiProbeSymbolFromCatalog(catalog);
  } catch (_) {
    return "XAUUSDT";
  }
}

export async function checkTradFiAgreementStatusHelper(
  ctx: SessionComplianceContext,
) {
  const creds = await resolveLiveBinanceCredentialsHelper(ctx.settingsRepository);
  const probeSymbol = creds
    ? await pickTradFiProbeSymbolHelper(ctx.marketFeed)
    : "XAUUSDT";
  return checkTradFiAgreementWithBinance({
    creds,
    probeSymbol,
    binanceClientFactory: ctx.binanceClientFactory,
    onStatusResolved: (required) =>
      ctx.tradingSessionService.setTradFiAgreementRequired(required),
  });
}

export async function signTradFiAgreementHelper(
  ctx: SessionComplianceContext,
  clientIp?: string,
  userAgent?: string,
) {
  const creds = await resolveLiveBinanceCredentialsHelper(ctx.settingsRepository);
  if (!creds) {
    throw new BadRequestException("No live Binance API key/secret configured.");
  }

  const signResult = await signTradFiAgreementWithBinance({
    creds,
    binanceClientFactory: ctx.binanceClientFactory,
  });
  if (!signResult.ok) {
    throw new BadRequestException(
      `Binance rejected TradFi-Perps contract signing: ${signResult.errorMessage || `HTTP ${signResult.status}`}`,
    );
  }

  await ctx.auditLog.log({
    action: "SIGN_TRADFI_AGREEMENT",
    ip: clientIp,
    userAgent,
    details: { status: "signed" },
  });

  ctx.tradingSessionService.setTradFiAgreementRequired(false);
  const verification = await checkTradFiAgreementStatusHelper(ctx);
  return {
    ...verification,
    signedViaApi: true,
  };
}

export async function recordPromotionEventHelper(
  auditLog: AuditLogService,
  payload: {
    action: "promote" | "demote" | "config_change";
    strategy_label: string;
    mode: "paper" | "testnet" | "live";
    multiplier?: number;
    prev_risk_pct_per_trade?: number;
    next_risk_pct_per_trade?: number;
    prev_max_total_risk_pct?: number;
    next_max_total_risk_pct?: number;
    prev_concurrent_slots?: number;
    next_concurrent_slots?: number;
    paused_strategy?: boolean;
    applied_targets?: string[];
    source?: string;
    window_days?: number;
    note?: string;
    timestamp?: number;
    edit_count?: number;
    categories?: string[];
    changes?: Array<{
      field: string;
      label: string;
      category: "risk" | "exit" | "signals" | "scope";
      before: string;
      after: string;
    }>;
    metrics?: Record<string, any>;
  },
  clientIp?: string,
  userAgent?: string,
) {
  const resolvedAction: "promote" | "demote" | "config_change" =
    payload.action === "demote"
      ? "demote"
      : payload.action === "config_change"
        ? "config_change"
        : "promote";
  const auditAction =
    resolvedAction === "demote"
      ? "STRATEGY_DEMOTION"
      : resolvedAction === "config_change"
        ? "STRATEGY_CONFIG_CHANGE"
        : "STRATEGY_PROMOTION";
  const tsMs =
    typeof payload.timestamp === "number" && Number.isFinite(payload.timestamp)
      ? payload.timestamp
      : Date.now();
  const strategyLabel =
    String(payload.strategy_label || "Momentum Strategy")
      .replace(/[<>]/g, "")
      .trim()
      .slice(0, 100) || "Momentum Strategy";
  const mode =
    payload.mode === "live" || payload.mode === "testnet"
      ? payload.mode
      : "paper";

  const SECRET_FIELD_RE = /(secret|api_?key|token|password|credential|private)/i;
  const VALID_CATEGORIES = new Set(["risk", "exit", "signals", "scope"]);
  const sanitizeText = (v: unknown, maxLen: number) =>
    String(v ?? "").replace(/[<>]/g, "").trim().slice(0, maxLen);

  if (resolvedAction === "config_change") {
    const rawChanges = Array.isArray(payload.changes) ? payload.changes : [];
    const sanitizedChanges: Array<{
      field: string;
      label: string;
      category: "risk" | "exit" | "signals" | "scope";
      before: string;
      after: string;
    }> = [];

    for (const item of rawChanges) {
      if (!item || typeof item !== "object") continue;
      const field = sanitizeText(item.field, 64);
      const label = sanitizeText(item.label, 64);
      const category = String(item.category || "").toLowerCase();
      const before = sanitizeText(item.before, 80);
      const after = sanitizeText(item.after, 80);
      if (!field || !label || !VALID_CATEGORIES.has(category)) continue;
      if (SECRET_FIELD_RE.test(field) || SECRET_FIELD_RE.test(label)) continue;
      if (before === after) continue;
      sanitizedChanges.push({
        field,
        label,
        category: category as "risk" | "exit" | "signals" | "scope",
        before,
        after,
      });
      if (sanitizedChanges.length >= 20) break;
    }

    if (sanitizedChanges.length === 0) {
      throw new BadRequestException(
        "Config change events require at least one valid parameter diff.",
      );
    }

    const categories = Array.from(new Set(sanitizedChanges.map((c) => c.category)));
    const COALESCE_WINDOW_MS = 10 * 60 * 1000;

    const recentList = await auditLog.findPromotionEvents({
      mode,
      strategyLabel,
      action: "config_change",
      limit: 1,
    });
    const latest = recentList[0];
    if (
      latest &&
      latest.action === "config_change" &&
      tsMs >= latest.timestamp &&
      tsMs - latest.timestamp <= COALESCE_WINDOW_MS
    ) {
      const byField = new Map<
        string,
        {
          field: string;
          label: string;
          category: "risk" | "exit" | "signals" | "scope";
          before: string;
          after: string;
        }
      >();
      for (const c of latest.changes || []) {
        byField.set(c.field, { ...c });
      }
      for (const c of sanitizedChanges) {
        const prev = byField.get(c.field);
        if (prev) {
          if (prev.before === c.after) {
            byField.delete(c.field);
          } else {
            byField.set(c.field, {
              ...prev,
              label: c.label,
              category: c.category,
              after: c.after,
            });
          }
        } else {
          byField.set(c.field, { ...c });
        }
      }
      const mergedChanges = Array.from(byField.values()).slice(0, 20);
      const finalChanges =
        mergedChanges.length > 0 ? mergedChanges : sanitizedChanges;
      const mergedCategories = Array.from(
        new Set(finalChanges.map((c) => c.category)),
      );
      const nextEditCount = (Number(latest.edit_count) || 1) + 1;
      const mergedNote = finalChanges
        .slice(0, 2)
        .map((c) => `${c.label} ${c.before}→${c.after}`)
        .join(" · ")
        .concat(finalChanges.length > 2 ? ` +${finalChanges.length - 2} more` : "")
        .slice(0, 240);

      const mergedDetails: Record<string, any> = {
        action: "config_change",
        strategy_label: strategyLabel,
        mode,
        timestamp: tsMs,
        multiplier: 1,
        prev_risk_pct_per_trade: Number.isFinite(
          Number(latest.prev_risk_pct_per_trade),
        )
          ? Number(latest.prev_risk_pct_per_trade)
          : Number(payload.prev_risk_pct_per_trade ?? 0),
        next_risk_pct_per_trade: Number.isFinite(
          Number(payload.next_risk_pct_per_trade),
        )
          ? Number(payload.next_risk_pct_per_trade)
          : Number(latest.next_risk_pct_per_trade ?? 0),
        prev_max_total_risk_pct: Number.isFinite(
          Number(latest.prev_max_total_risk_pct),
        )
          ? Number(latest.prev_max_total_risk_pct)
          : Number(payload.prev_max_total_risk_pct ?? 0),
        next_max_total_risk_pct: Number.isFinite(
          Number(payload.next_max_total_risk_pct),
        )
          ? Number(payload.next_max_total_risk_pct)
          : Number(latest.next_max_total_risk_pct ?? 0),
        edit_count: nextEditCount,
        categories: mergedCategories,
        changes: finalChanges,
        ...(Array.isArray(payload.applied_targets)
          ? {
              applied_targets: payload.applied_targets
                .slice(0, 6)
                .map((t) => sanitizeText(t, 40)),
            }
          : latest.applied_targets
            ? { applied_targets: latest.applied_targets }
            : {}),
        source: sanitizeText(payload.source || latest.source || "config_modal", 32),
        note: mergedNote,
      };

      await auditLog.updateAuditDetails(latest.id, mergedDetails, new Date(tsMs));
      const coalescedRecord = AuditLogService.toPromotionEventRecord({
        id: latest.id,
        action: "STRATEGY_CONFIG_CHANGE",
        resourceId: strategyLabel,
        timestamp: new Date(tsMs),
        details: mergedDetails,
      });
      return { event: coalescedRecord, coalesced: true };
    }

    const compactConfigDetails: Record<string, any> = {
      action: "config_change",
      strategy_label: strategyLabel,
      mode,
      timestamp: tsMs,
      multiplier: 1,
      prev_risk_pct_per_trade: Number.isFinite(
        Number(payload.prev_risk_pct_per_trade),
      )
        ? Number(payload.prev_risk_pct_per_trade)
        : 0,
      next_risk_pct_per_trade: Number.isFinite(
        Number(payload.next_risk_pct_per_trade),
      )
        ? Number(payload.next_risk_pct_per_trade)
        : 0,
      prev_max_total_risk_pct: Number.isFinite(
        Number(payload.prev_max_total_risk_pct),
      )
        ? Number(payload.prev_max_total_risk_pct)
        : 0,
      next_max_total_risk_pct: Number.isFinite(
        Number(payload.next_max_total_risk_pct),
      )
        ? Number(payload.next_max_total_risk_pct)
        : 0,
      edit_count: Math.max(1, Math.min(100, Number(payload.edit_count) || 1)),
      categories,
      changes: sanitizedChanges,
      ...(Array.isArray(payload.applied_targets)
        ? {
            applied_targets: payload.applied_targets
              .slice(0, 6)
              .map((t) => sanitizeText(t, 40)),
          }
        : {}),
      source: sanitizeText(payload.source || "config_modal", 32),
      note: sanitizeText(
        payload.note ||
          sanitizedChanges
            .slice(0, 2)
            .map((c) => `${c.label} ${c.before}→${c.after}`)
            .join(" · "),
        240,
      ),
    };

    const saved = await auditLog.log({
      action: "STRATEGY_CONFIG_CHANGE",
      actor: clientIp || "USER",
      ip: clientIp,
      userAgent,
      resourceId: strategyLabel,
      details: compactConfigDetails,
      level: "INFO",
      timestamp: new Date(tsMs),
    });

    const record = AuditLogService.toPromotionEventRecord({
      id: saved?.id || `cfg-${tsMs}-${Math.random().toString(36).slice(2, 8)}`,
      action: "STRATEGY_CONFIG_CHANGE",
      resourceId: strategyLabel,
      timestamp: new Date(tsMs),
      details: compactConfigDetails,
    });
    return { event: record };
  }

  const prevRisk = Number(payload.prev_risk_pct_per_trade);
  const nextRisk = Number(payload.next_risk_pct_per_trade);
  const prevMax = Number(payload.prev_max_total_risk_pct);
  const nextMax = Number(payload.next_max_total_risk_pct);
  if (
    !Number.isFinite(prevRisk) ||
    !Number.isFinite(nextRisk) ||
    !Number.isFinite(prevMax) ||
    !Number.isFinite(nextMax) ||
    prevRisk <= 0 ||
    nextRisk <= 0 ||
    prevMax <= 0 ||
    nextMax <= 0 ||
    prevRisk > 100 ||
    nextRisk > 100 ||
    prevMax > 100 ||
    nextMax > 100
  ) {
    throw new BadRequestException(
      "Promotion/demotion events require valid risk percentages between 0.01 and 100.",
    );
  }

  const compactDetails: Record<string, any> = {
    action: resolvedAction,
    strategy_label: strategyLabel,
    mode,
    timestamp: tsMs,
    multiplier:
      typeof payload.multiplier === "number" && Number.isFinite(payload.multiplier)
        ? payload.multiplier
        : resolvedAction === "demote"
          ? 0.5
          : 2,
    prev_risk_pct_per_trade: prevRisk,
    next_risk_pct_per_trade: nextRisk,
    prev_max_total_risk_pct: prevMax,
    next_max_total_risk_pct: nextMax,
    ...(payload.prev_concurrent_slots !== undefined
      ? { prev_concurrent_slots: Number(payload.prev_concurrent_slots) }
      : {}),
    ...(payload.next_concurrent_slots !== undefined
      ? { next_concurrent_slots: Number(payload.next_concurrent_slots) }
      : {}),
    ...(typeof payload.paused_strategy === "boolean"
      ? { paused_strategy: payload.paused_strategy }
      : {}),
    ...(Array.isArray(payload.applied_targets)
      ? {
          applied_targets: payload.applied_targets
            .slice(0, 6)
            .map((t) => sanitizeText(t, 40)),
        }
      : {}),
    ...(payload.source ? { source: sanitizeText(payload.source, 32) } : {}),
    window_days: Number(payload.window_days) || 7,
    ...(payload.note ? { note: sanitizeText(payload.note, 240) } : {}),
    ...(payload.metrics && typeof payload.metrics === "object"
      ? {
          metrics: {
            ...(Number.isFinite(Number(payload.metrics.net_pnl))
              ? { net_pnl: Number(payload.metrics.net_pnl) }
              : {}),
            ...(Number.isFinite(Number(payload.metrics.win_rate))
              ? { win_rate: Number(payload.metrics.win_rate) }
              : {}),
            ...(Number.isFinite(Number(payload.metrics.profit_factor))
              ? { profit_factor: Number(payload.metrics.profit_factor) }
              : {}),
            ...(Number.isFinite(Number(payload.metrics.trades_count))
              ? { trades_count: Number(payload.metrics.trades_count) }
              : {}),
            ...(Number.isFinite(Number(payload.metrics.wins))
              ? { wins: Number(payload.metrics.wins) }
              : {}),
            ...(Number.isFinite(Number(payload.metrics.losses))
              ? { losses: Number(payload.metrics.losses) }
              : {}),
            ...(Number.isFinite(Number(payload.metrics.scratches))
              ? { scratches: Number(payload.metrics.scratches) }
              : {}),
            ...(payload.metrics.avg_r === null ||
            Number.isFinite(Number(payload.metrics.avg_r))
              ? {
                  avg_r:
                    payload.metrics.avg_r === null
                      ? null
                      : Number(payload.metrics.avg_r),
                }
              : {}),
            ...(Number.isFinite(Number(payload.metrics.gross_profit))
              ? { gross_profit: Number(payload.metrics.gross_profit) }
              : {}),
            ...(Number.isFinite(Number(payload.metrics.gross_loss))
              ? { gross_loss: Number(payload.metrics.gross_loss) }
              : {}),
            ...(Number.isFinite(Number(payload.metrics.rank))
              ? { rank: Number(payload.metrics.rank) }
              : {}),
          },
        }
      : {}),
  };

  const saved = await auditLog.log({
    action: auditAction,
    actor: clientIp || "USER",
    ip: clientIp,
    userAgent,
    resourceId: strategyLabel,
    details: compactDetails,
    level: "INFO",
    timestamp: new Date(tsMs),
  });

  const record = AuditLogService.toPromotionEventRecord({
    id: saved?.id || `promo-${tsMs}-${Math.random().toString(36).slice(2, 8)}`,
    action: auditAction,
    resourceId: strategyLabel,
    timestamp: new Date(tsMs),
    details: compactDetails,
  });

  return { event: record };
}

export async function getPromotionEventsHelper(
  auditLog: AuditLogService,
  options: {
    mode?: string;
    strategyLabel?: string;
    action?: "promote" | "demote" | "config_change";
    limit?: number;
  } = {},
) {
  const events = await auditLog.findPromotionEvents(options);
  return {
    events,
    total: events.length,
  };
}
