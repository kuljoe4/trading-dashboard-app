import { EngineMode, getEngineMode } from "./lib/engine-mode";
import { NestFactory, HttpAdapterHost } from "@nestjs/core";
import { ValidationPipe, LogLevel, Logger } from "@nestjs/common";
import express, { Request, Response, NextFunction, json, urlencoded } from "express";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzip } from "node:zlib";
import { SharedMarketData } from "./engine/shared-market-data";
import { DynamicLogger } from "./lib/logger";
import { ConfigService } from "@nestjs/config";
import { getDataSourceToken } from "@nestjs/typeorm";
import { WebSocketServer } from "ws";
import { AppModule } from "./app.module";
import { AllExceptionsFilter } from "./lib/all-exceptions.filter";
import { safeCompare } from "./lib/crypto";
import { isThrottled, recordFailure, clearFailures, extractIp } from "./lib/throttle";
import { ENGINE_CONSTANTS } from "./models/constants";
import { SessionService } from "./trading/session.service";
import { MonitoringService } from "./engine/monitoring.service";
import { TradingSessionService } from "./engine/trading_session.service";
import { EngineBroadcasterService } from "./engine/engine-broadcaster.service";
import { AuditLogService } from "./trading/audit-log.service";
import { checkOrigin } from "./lib/origin";
import "./lib/math"; // BOLT: Load math utilities early to initialize BigInt polyfill

// Process-level unhandled exception and rejection guards to prevent process termination on transient socket errors
process.on("unhandledRejection", (reason: any) => {
  const processLogger = new Logger("UnhandledRejection");
  const msg = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
  processLogger.error(`Unhandled Promise Rejection caught: ${msg}`);
});

process.on("uncaughtException", (err: Error) => {
  const processLogger = new Logger("UncaughtException");
  processLogger.error(`Uncaught Exception caught: ${err.stack || err.message}`);
});

const BACKEND_API_PREFIXES = [
  "/paper-engine",
  "/session",
  "/presets",
  "/auth",
  "/settings/keys",
  "/monitoring",
  "/health",
  "/healthz",
  "/startup-checklist",
  "/binance",
];

function isBackendApiPath(pathname: string): boolean {
  const p = pathname || "/";
  return BACKEND_API_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix + "/"));
}

function resolveStaticFrontendDir(): string | null {
  const candidates = [
    process.env.STATIC_FRONTEND_DIR,
    resolve(__dirname, "..", "public"),
    resolve(process.cwd(), "public"),
  ].filter((d): d is string => Boolean(d && d.trim()));

  for (const dir of candidates) {
    if (existsSync(join(dir, "index.html"))) {
      return dir;
    }
  }
  return null;
}

function createGzipMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    if (req.method === "HEAD" || !acceptEncoding.includes("gzip")) {
      return next();
    }

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    let passthrough = false;
    let totalBytes = 0;
    const chunks: Buffer[] = [];
    const MAX_COMPRESS_BYTES = 10 * 1024 * 1024;

    const shouldPassthrough = () => {
      if (res.headersSent) return true;
      if (res.getHeader("content-encoding")) return true;
      const ct = String(res.getHeader("content-type") || "").toLowerCase();
      if (ct.includes("text/event-stream") || ct.includes("application/x-ndjson") || ct.includes("octet-stream")) {
        return true;
      }
      if (ct && !(ct.includes("json") || ct.startsWith("text/") || ct.includes("javascript") || ct.includes("xml") || ct.includes("svg"))) {
        return true;
      }
      return false;
    };

    const flushUncompressed = () => {
      passthrough = true;
      for (const c of chunks) {
        origWrite(c);
      }
      chunks.length = 0;
    };

    (res as any).write = (chunk: any, encoding?: any, cb?: any) => {
      if (passthrough) return origWrite(chunk, encoding, cb);
      if (shouldPassthrough()) {
        flushUncompressed();
        return origWrite(chunk, encoding, cb);
      }
      if (chunk !== undefined && chunk !== null) {
        const buf = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8");
        totalBytes += buf.length;
        if (totalBytes > MAX_COMPRESS_BYTES) {
          flushUncompressed();
          return origWrite(buf, undefined, typeof encoding === "function" ? encoding : cb);
        }
        chunks.push(buf);
      }
      const callback = typeof encoding === "function" ? encoding : cb;
      if (typeof callback === "function") callback();
      return true;
    };

    (res as any).end = (chunk?: any, encoding?: any, cb?: any) => {
      const callback = typeof chunk === "function" ? chunk : typeof encoding === "function" ? encoding : cb;
      if (passthrough) return origEnd(chunk, encoding, cb);

      if (chunk !== undefined && chunk !== null && typeof chunk !== "function") {
        const buf = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8");
        totalBytes += buf.length;
        chunks.push(buf);
      }

      const ct = String(res.getHeader("content-type") || "").toLowerCase();
      const isCompressible =
        ct.includes("json") ||
        ct.startsWith("text/") ||
        ct.includes("javascript") ||
        ct.includes("xml") ||
        ct.includes("svg");

      if (shouldPassthrough() || !isCompressible || totalBytes < 1024 || totalBytes > MAX_COMPRESS_BYTES) {
        const body = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
        chunks.length = 0;
        return origEnd(body, callback);
      }

      const raw = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
      chunks.length = 0;
      gzip(raw, { level: 5 }, (err, compressed) => {
        if (err || !compressed || compressed.length >= raw.length) {
          return origEnd(raw, callback);
        }
        res.setHeader("Content-Encoding", "gzip");
        res.setHeader("Vary", "Accept-Encoding");
        res.setHeader("Content-Length", String(compressed.length));
        return origEnd(compressed, callback);
      });
      return res;
    };

    return next();
  };
}

function mountStaticFrontend(targetApp: express.Express, staticDir: string, nodeEnv: string) {
  const staticGzip = createGzipMiddleware();
  const assetsStatic = express.static(join(staticDir, "assets"), {
    maxAge: "1y",
    immutable: true,
    etag: true,
    fallthrough: true,
  });
  const rootStatic = express.static(staticDir, {
    index: "index.html",
    etag: true,
    lastModified: true,
    maxAge: "1h",
    setHeaders: (res, filePath) => {
      if (filePath.endsWith("index.html")) {
        res.setHeader("Cache-Control", "no-cache");
      }
    },
  });
  const indexHtmlPath = join(staticDir, "index.html");
  const frontendCsp =
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' ws: wss:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; upgrade-insecure-requests;";

  targetApp.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (isBackendApiPath(req.path)) return next();

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Content-Security-Policy", frontendCsp);
    if (nodeEnv === "production") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }

    return staticGzip(req, res, () => {
      if (req.path.startsWith("/assets/")) {
        const origUrl = req.url;
        req.url = req.url.slice("/assets".length) || "/";
        return assetsStatic(req, res, (err) => {
          req.url = origUrl;
          if (err) return next(err);
          return res.status(404).end();
        });
      }

      return rootStatic(req, res, (err) => {
        if (err) return next(err);
        const accept = String(req.headers.accept || "");
        if (accept.includes("text/html")) {
          res.setHeader("Cache-Control", "no-cache");
          return res.sendFile(indexHtmlPath);
        }
        return next();
      });
    });
  });
}

async function createEngine(engineMode: EngineMode | undefined, sharedMarket?: SharedMarketData, serveStaticHere = false) {
  const isProduction = process.env.NODE_ENV === "production";
  const forceDebug = process.env.DEBUG === "true";

  // Default to quiet logs even in dev, unless forceDebug is set.
  // DynamicLogger will upgrade these levels at runtime if a session starts with debug_mode: true.
  const logLevels: LogLevel[] = forceDebug
    ? ["log", "error", "warn", "debug", "verbose"]
    : ["log", "warn", "error"];

  const logger = DynamicLogger.getInstance();
  logger.setLogLevels(logLevels);

  const app = await NestFactory.create(AppModule.register(engineMode, sharedMarket), {
    logger,
    abortOnError: !sharedMarket,
    bodyParser: false, // Disable default body parser to configure limits manually
  });

  // Enable graceful shutdown hooks so that onApplicationShutdown is called
  if (!sharedMarket) app.enableShutdownHooks(['SIGTERM', 'SIGINT', 'SIGQUIT']);

  // Security: Enable 'trust proxy' for accurate client IP detection behind load balancers/reverse proxies
  const expressInstance = app.getHttpAdapter().getInstance();
  expressInstance.set('trust proxy', 1);

  // Security: Disable X-Powered-By header to reduce information disclosure
  app.getHttpAdapter().getInstance().disable("x-powered-by");

  // Security: Limit JSON and URL-encoded payload size to prevent DoS attacks
  app.use(json({ limit: ENGINE_CONSTANTS.HTTP_BODY_LIMIT }));
  app.use(urlencoded({ limit: ENGINE_CONSTANTS.HTTP_BODY_LIMIT, extended: true }));

  // Performance: Compress JSON/text HTTP responses >= 1 KB when client supports gzip.
  // Streaming/NDJSON/SSE endpoints bypass buffering immediately on first write.
  app.use(createGzipMiddleware());

  const configService = app.get(ConfigService);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      // SENTINEL: Prevent information leakage in default validation error responses.
      // Target object and input values are excluded from the output.
      validationError: { target: false, value: false },
    }),
  );

  // Audit Item 33: Global structured error tracking
  const { httpAdapter } = app.get(HttpAdapterHost);
  app.useGlobalFilters(new AllExceptionsFilter(app.get(HttpAdapterHost)));

  const port = Number(process.env.PORT || configService.get<number>("PORT") || 3000);
  const nodeEnv = configService.get<string>("NODE_ENV") || process.env.NODE_ENV || "development";
  const adminKey = configService.get<string>("ADMIN_API_KEY") || process.env.ADMIN_API_KEY;
  const adminApiKeySet = Boolean(adminKey && adminKey.trim().length > 0);

  const configuredOrigins = (configService.get<string>("ALLOWED_ORIGINS") || process.env.ALLOWED_ORIGINS)
    ?.split(",")
    .map((o) => o.trim().replace(/^['"]/, "").replace(/['"]$/, ""))
    .filter(Boolean);

  const rawPinnedFrontend = configService.get<string>("FRONTEND_URL")
    || configService.get<string>("RAILWAY_FRONTEND_URL")
    || process.env.FRONTEND_URL
    || process.env.RAILWAY_FRONTEND_URL;

  const pinnedFrontend = rawPinnedFrontend
    ? (rawPinnedFrontend.startsWith("http://") || rawPinnedFrontend.startsWith("https://")
        ? rawPinnedFrontend
        : `https://${rawPinnedFrontend}`)
    : undefined;

  const rawAllowedOrigins = [
    ...(configuredOrigins && configuredOrigins.length > 0
      ? configuredOrigins
      : [
          "http://localhost:5173",
          "http://127.0.0.1:5173",
          "http://localhost:3000",
          "http://127.0.0.1:3000",
        ]),
    ...(pinnedFrontend ? [pinnedFrontend] : []),
  ];

  const allowedOrigins = Array.from(
    new Set(rawAllowedOrigins.map((o) => o.trim().replace(/\/$/, "")).filter(Boolean))
  );

  const serverLogger = new Logger("Server");

  // Startup Config Check Diagnostic Log
  serverLogger.log(`=======================================================`);
  serverLogger.log(`🚀 [Config Check] Trading Engine Startup Diagnostics:`);
  serverLogger.log(`   - Environment: ${nodeEnv}`);
  serverLogger.log(`   - Listening Port: ${port}`);
  serverLogger.log(`   - ADMIN_API_KEY: ${adminApiKeySet ? "Configured [SET]" : "Not Set [UNSET]"}`);
  serverLogger.log(`   - Pinned Frontend URL: ${pinnedFrontend || "None"}`);
  serverLogger.log(`   - Allowed Origins (${allowedOrigins.length}): ${allowedOrigins.join(", ")}`);
  serverLogger.log(`=======================================================`);


  app.use((req: Request, res: Response, next: NextFunction) => {
    const expectedMode = req.get("X-Trading-Engine");
    if (expectedMode && expectedMode !== engineMode) {
      return res.status(409).json({ message: "Request routed to the wrong trading engine." });
    }
    next();
  });

  // Security Headers Middleware
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-XSS-Protection", "1; mode=block");
    res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    // Prevent sensitive trading data from being cached by browsers or intermediate proxies
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; upgrade-insecure-requests;",
    );
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=(), payment=()",
    );
    if (nodeEnv === "production") {
      res.setHeader(
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains",
      );
    }
    next();
  });

  // Enable CORS for frontend
  app.enableCors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps or curl)
      if (!origin) return callback(null, true);

      const isAllowed = checkOrigin(origin, allowedOrigins);
      const isDevFallback = !isAllowed && nodeEnv !== "production";

      if (isAllowed || isDevFallback) {
        if (isDevFallback) {
          serverLogger.warn(
            `⚠️  Security Warning: Allowing unauthorized origin "${origin}" due to non-production environment.`,
          );
        }
        callback(null, true);
      } else {
        serverLogger.warn(`CORS blocked for origin: ${origin}`);
        callback(new Error("Not allowed by CORS"));
      }
    },
    credentials: true,
  });

  // Health check endpoint enhanced with port, allowedOrigins, and adminApiKeySet
  app.getHttpAdapter().get("/health", async (req, res) => {
    const healthInfo = {
      port,
      allowedOrigins,
      adminApiKeySet,
      timestamp: new Date().toISOString(),
    };
    try {
      // Audit Item 35: Add DB health check. Resolve the TypeORM DataSource via
      // its token (the string "EntityManager" is NOT a registered provider, which
      // previously threw and made the /health probe fail).
      const dataSource = app.get(getDataSourceToken());
      await dataSource.query("SELECT 1");
      res.status(200).send({ status: "ok", db: "connected", ...healthInfo });
    } catch (e) {
      res.status(503).send({ status: "error", db: "disconnected", ...healthInfo });
    }
  });

  // SENTINEL: Disable 'Server' header to further reduce information disclosure
  app.getHttpAdapter().getInstance().use((req: Request, res: Response, next: NextFunction) => {
    res.removeHeader("Server");
    next();
  });

  if (serveStaticHere) {
    const staticDir = resolveStaticFrontendDir();
    if (staticDir) {
      mountStaticFrontend(expressInstance, staticDir, nodeEnv);
      serverLogger.log(`Serving static frontend directly from ${staticDir}`);
    }
  }

  await app.init();
  const httpServer = app.getHttpServer();
  const sessionService = app.get(SessionService);
  const monitoringService = app.get(MonitoringService);
  const engineBroadcaster = app.get(EngineBroadcasterService);
  const auditLog = app.get(AuditLogService);

  const wss = new WebSocketServer({
    server: httpServer,
    path: "/session/ws",
    // SENTINEL: Support token-based auth via sub-protocol to avoid leaking keys in URLs/logs
    handleProtocols: (protocols) => [...protocols][0],
    perMessageDeflate: {
      zlibDeflateOptions: {
        chunkSize: 1024,
        memLevel: 7,
        level: 3,
      },
      zlibInflateOptions: {
        chunkSize: 10 * 1024,
      },
      clientNoContextTakeover: true,
      serverNoContextTakeover: true,
      serverMaxWindowBits: 10,
      concurrencyLimit: 10,
      threshold: 1024,
    },
    verifyClient: (info, done) => {
      const expectedMode = new URLSearchParams(info.req.url?.split("?")[1]).get("engine");
      if (expectedMode && expectedMode !== engineMode) {
        return done(false, 409, "Wrong trading engine");
      }
      const origin = info.origin ? info.origin.replace(/\/$/, "") : null;
      const isOriginAllowed = !origin || checkOrigin(info.origin, allowedOrigins);
      const isDevFallback = !isOriginAllowed && nodeEnv !== "production";
      const clientIp = extractIp(info.req.headers, info.req.socket.remoteAddress || "unknown");
      const userAgent = (Array.isArray(info.req.headers["user-agent"]) ? info.req.headers["user-agent"][0] : info.req.headers["user-agent"]) || "unknown";

      const logAuthFailure = (action: string, details: any) => {
        auditLog.log({
          action,
          actor: clientIp,
          ip: clientIp,
          userAgent,
          details,
          level: 'WARN'
        }).catch((err: Error) => serverLogger.error(`Failed to log WS auth failure: ${err.message}`));
      };

      // SENTINEL: Check WS IP throttle
      if (isThrottled(clientIp)) {
        serverLogger.warn(`WS Auth throttle triggered for IP: ${clientIp}`);
        logAuthFailure('AUTH_THROTTLE_WS', { origin });
        return done(false, 429, "Too many failed attempts");
      }

      if (!isOriginAllowed && !isDevFallback) {
        serverLogger.warn(
          `Blocked WebSocket connection from unauthorized origin: ${info.origin} (IP: ${clientIp})`,
        );
        const count = recordFailure(clientIp);
        logAuthFailure('AUTH_REJECT_WS_ORIGIN', { origin, count });
        return done(false);
      } else if (isDevFallback) {
        serverLogger.warn(
          `⚠️  Security Warning: Allowing unauthorized WebSocket origin "${info.origin}" due to non-production environment.`,
        );
      }

      // Security: Validate API Key if ADMIN_API_KEY is configured
      const adminKey = configService.get<string>("ADMIN_API_KEY");
      if (adminKey) {
        try {
          // SENTINEL: Extract token from sub-protocol header instead of query params
          // to prevent sensitive keys from appearing in server access logs or browser history.
          const protocolHeader = info.req.headers['sec-websocket-protocol'];
          const token = Array.isArray(protocolHeader) ? protocolHeader[0] : protocolHeader;

          // SENTINEL: Validate token length and presence
          if (!token || token.length > 128) {
             serverLogger.warn(
               `Blocked WebSocket connection: Invalid API Key format/length from ${info.origin} (IP: ${clientIp})`,
             );
             const count = recordFailure(clientIp);
             logAuthFailure('AUTH_FAILURE_WS', { reason: 'invalid_format', count });
             return done(false);
          }

          if (!safeCompare(token, adminKey)) {
            serverLogger.warn(
              `Blocked WebSocket connection: Invalid API Key from ${info.origin} (IP: ${clientIp})`,
            );
            const count = recordFailure(clientIp);
            logAuthFailure('AUTH_FAILURE_WS', { reason: 'invalid_token', count });
            return done(false);
          }
          clearFailures(clientIp);
        } catch (err) {
          serverLogger.error(`WebSocket handshake URL parsing failed for ${info.origin} (IP: ${clientIp})`);
          const count = recordFailure(clientIp);
          logAuthFailure('AUTH_FAILURE_WS', { reason: 'parse_error', error: err instanceof Error ? err.message : String(err), count });
          return done(false);
        }
      } else if (nodeEnv === "production") {
        serverLogger.error(
          "Blocked WebSocket connection: ADMIN_API_KEY is missing in production environment.",
        );
        return done(false);
      } else {
        serverLogger.warn(
          "⚠️  Security Warning: WebSocket connection allowed without ADMIN_API_KEY in non-production environment.",
        );
      }

      done(true);
    },
  });

  // Heartbeat interval to detect and terminate zombie connections
  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((ws: any) => {
      if (ws.isAlive === false) {
        serverLogger.warn("Terminating zombie WebSocket connection");
        return ws.terminate();
      }

      ws.isAlive = false;
      ws.ping();
    });
  }, ENGINE_CONSTANTS.WS_HEARTBEAT_INTERVAL_MS);
  if (heartbeatInterval?.unref) heartbeatInterval.unref();

  wss.on("close", () => {
    clearInterval(heartbeatInterval);
  });

  const updateMonitoringSuppression = () => {
    const clients = Array.from(wss.clients);

    // Synchronize listener count for loop optimization
    const tradingSessionService = app.get(TradingSessionService);
    const activeCount = clients.filter((c: any) => c.isActive !== false).length;
    tradingSessionService.setListenerCount(activeCount);
    const dashCount = clients.filter(
      (c: any) =>
        c.isActive !== false &&
        (c.scannerEnabled !== false || !!c.focusScannerSymbol || !!c.focusStrategyLabel) &&
        (!c.focusMode || !!c.focusScannerSymbol || !!c.focusStrategyLabel),
    ).length;
    tradingSessionService.setDashboardCount(dashCount);
    const monitoringCount = clients.filter(
      (c: any) => c.isActive !== false && c.monitoringEnabled !== false,
    ).length;
    if (typeof (tradingSessionService as any).setMonitoringCount === "function") {
      (tradingSessionService as any).setMonitoringCount(monitoringCount);
    }
  };

  let wsBroadcastSeq = 0;
  let lastWsServerTs = 0;
  const EPHEMERAL_BACKPRESSURE_BYTES = 64 * 1024;
  const nextServerStamp = () => {
    const now = Date.now();
    lastWsServerTs = now >= lastWsServerTs ? now : lastWsServerTs;
    wsBroadcastSeq += 1;
    return { _serverTs: lastWsServerTs, _seq: wsBroadcastSeq };
  };

  sessionService.setBroadcaster((data: any) => {
    const isString = typeof data === "string";
    let basePayload: any;
    let cachedJson: string | null = null;
    let cachedDefaultScannerJson: string | null = null;
    let cachedLowTickWithMonJson: string | null = null;
    let cachedLowTickNoMonJson: string | null = null;
    const stamp = nextServerStamp();

    const getPayload = () => {
      if (!basePayload) {
        const parsed = isString ? JSON.parse(data as string) : data;
        basePayload =
          parsed && typeof parsed === "object"
            ? { ...parsed, _serverTs: parsed._serverTs ?? stamp._serverTs, _seq: parsed._seq ?? stamp._seq }
            : parsed;
      }
      return basePayload;
    };

    wss.clients.forEach((client: any) => {
      if (client.readyState !== client.OPEN) return;

      const payload = getPayload();
      const isEphemeral =
        payload.type === "tick" ||
        payload.type === "scanner" ||
        payload.type === "log";

      // Optimization: Skip ticks, scanner, and logs for inactive (background) clients to save network egress
      if (client.isActive === false && isEphemeral) {
        return;
      }

      // Mobile Freeze Protection: Drop ephemeral frames if socket TCP send buffer is backed up
      // (prevents Android frozen tabs from accumulating stale frame queues that replay rapidly on resume)
      if (isEphemeral && typeof client.bufferedAmount === "number" && client.bufferedAmount > EPHEMERAL_BACKPRESSURE_BYTES) {
        return;
      }

      if (payload.type === "tick") {
        // Memoize low-fidelity tick serialization for unfocused clients to avoid redundant JSON.stringify per socket
        if (!client.focusMode && !client.focusStrategyLabel && !client.focusTradeId) {
          if (client.monitoringEnabled === false) {
            if (!cachedLowTickNoMonJson) {
              const tick = engineBroadcaster.getFidelityTick(payload, client);
              cachedLowTickNoMonJson = JSON.stringify({ ...tick, _serverTs: payload._serverTs, _seq: payload._seq });
            }
            client.send(cachedLowTickNoMonJson);
            return;
          }
          if (!cachedLowTickWithMonJson) {
            const tick = engineBroadcaster.getFidelityTick(payload, client);
            cachedLowTickWithMonJson = JSON.stringify({ ...tick, _serverTs: payload._serverTs, _seq: payload._seq });
          }
          client.send(cachedLowTickWithMonJson);
          return;
        }
        const tick = engineBroadcaster.getFidelityTick(payload, client);
        client.send(JSON.stringify({ ...tick, _serverTs: payload._serverTs, _seq: payload._seq }));
        return;
      }

      if (payload.type === "scanner") {
        // Optimization: Suppress scanner payloads for simplified/low-density clients and pure trade-detail focused clients
        if (
          (client.scannerEnabled === false || client.focusMode) &&
          !client.focusScannerSymbol &&
          !client.focusStrategyLabel
        ) {
          return;
        }
        // Memoize default (unfocused) pruned scanner payload once per broadcast instead of cloning & stringifying per client
        if (!client.focusScannerSymbol && !client.focusStrategyLabel) {
          if (!cachedDefaultScannerJson) {
            const stripOhlc = (opp: any) => {
              if (!opp || opp.ohlc_history === undefined) return opp;
              const { ohlc_history, ...rest } = opp;
              return rest;
            };
            const prunedVariants = (basePayload.variant_opportunities || []).map((v: any) => ({
              ...v,
              opportunities: (v.opportunities || []).map(stripOhlc),
            }));
            const canDeduplicateBase =
              prunedVariants.length > 0 &&
              Array.isArray(prunedVariants[0]?.opportunities);
            const prunedDefault: any = {
              ...payload,
              variant_opportunities: prunedVariants,
            };
            if (canDeduplicateBase) {
              delete prunedDefault.opportunities;
              prunedDefault._baseFromVariants = true;
            } else {
              prunedDefault.opportunities = (payload.opportunities || []).map(stripOhlc);
            }
            cachedDefaultScannerJson = JSON.stringify(prunedDefault);
          }
          client.send(cachedDefaultScannerJson);
          return;
        }

        // Optimization: Prune heavy ohlc_history to save bandwidth unless specifically focused on this symbol
        const pruneOpp = (opp: any) => {
          const keepOhlc = client.focusScannerSymbol && opp.symbol === client.focusScannerSymbol;
          if (keepOhlc) return opp;
          const { ohlc_history, ...rest } = opp;
          return rest;
        };

        const focusedStrategy = client.focusStrategyLabel;
        const focusedVariant = (basePayload.variant_opportunities || []).find(
          (variant: any) => (variant?.strategy_label || "Momentum Strategy") === focusedStrategy,
        );
        const focusedOpportunities = focusedStrategy
          ? focusedVariant?.opportunities || payload.opportunities || []
          : payload.opportunities || [];

        const prunedVariants = focusedStrategy
          ? focusedVariant
            ? [{
                ...focusedVariant,
                opportunities: (focusedVariant.opportunities || []).map(pruneOpp),
              }]
            : []
          : (basePayload.variant_opportunities || []).map((v: any) => ({
              ...v,
              opportunities: (v.opportunities || []).map(pruneOpp),
            }));
        const canDeduplicateFocused =
          prunedVariants.length > 0 &&
          Array.isArray(prunedVariants[0]?.opportunities);

        const pruned: any = {
          ...payload,
          variant_opportunities: prunedVariants,
        };
        if (canDeduplicateFocused) {
          delete pruned.opportunities;
          pruned._baseFromVariants = true;
        } else {
          pruned.opportunities = focusedOpportunities.map(pruneOpp);
        }
        client.send(JSON.stringify(pruned));
        return;
      }
      if (payload.type === "log") {
        if (client.logsEnabled === false) return;
        if (client.logFilters && client.logFilters[payload.level] === false) return;
      }

      if (
        payload.type === "status" &&
        client.logFilters &&
        Array.isArray(payload.logLines)
      ) {
        const filteredPayload = {
          ...payload,
          logLines: payload.logLines.filter(
            (log: any) => client.logFilters[log.level] !== false,
          ),
        };
        client.send(JSON.stringify(filteredPayload));
        return;
      }

      if (!cachedJson) {
        cachedJson = JSON.stringify(payload);
      }
      client.send(cachedJson);
    });
  });

  wss.on("connection", async (socket: any) => {
    // Security/Stability: Every socket MUST have an error handler to prevent process crashes
    socket.on("error", (err: Error) => {
      serverLogger.error(`WebSocket socket error: ${err.message}`);
    });

    socket.isAlive = true;
    socket.on("pong", () => {
      socket.isAlive = true;
    });

    socket.monitoringEnabled = true;
    socket.scannerEnabled = true;
    socket.logsEnabled = true;
    socket.viewMode = "full";
    socket.focusMode = false;
    socket.focusTradeId = null;
    socket.focusStrategyLabel = null;
    socket.focusScannerSymbol = null;
    socket.isActive = true; // Default to active on connect
    socket.logFilters = { info: true, warn: true, error: true };
    socket.msgCount = 0;
    socket.lastReset = Date.now();
    socket.lockoutUntil = 0; // Audit Item 31: Lockout for rate limiting
    updateMonitoringSuppression();

    socket.on("message", async (message: string) => {
      try {
        const now = Date.now();

        // Audit Item 31: 5s backoff lockout on rate limit breach
        if (now < socket.lockoutUntil) return;

        // Rate limiting: max 20 messages per second
        if (now - socket.lastReset > 1000) {
          socket.msgCount = 0;
          socket.lastReset = now;
        }
        socket.msgCount++;
        if (socket.msgCount > 20) {
          serverLogger.warn(`Rate limit exceeded for client. Locking out for 5s.`);
          socket.lockoutUntil = now + 5000;
          return;
        }

        if (message.length > 1000) return;

        let data;
        try {
          data = JSON.parse(message);
        } catch (e) {
          serverLogger.warn("Received malformed WebSocket JSON payload");
          return;
        }

        if (!data || typeof data !== "object") return;

        if (data.type === "set_monitoring") {
          socket.monitoringEnabled = data.enabled === true;
          updateMonitoringSuppression();
        }
        if (data.type === "set_client_profile") {
          const prevScannerEnabled = socket.scannerEnabled !== false;
          const prevMonitoringEnabled = socket.monitoringEnabled !== false;
          const ALLOWED_VIEW_MODES = new Set([
            "full",
            "streamlined",
            "balanced",
            "focused",
            "clean",
            "minimal",
          ]);
          if (typeof data.viewMode === "string" && ALLOWED_VIEW_MODES.has(data.viewMode)) {
            socket.viewMode = data.viewMode;
          }
          if (typeof data.scannerEnabled === "boolean") {
            socket.scannerEnabled = data.scannerEnabled;
          }
          if (typeof data.logsEnabled === "boolean") {
            socket.logsEnabled = data.logsEnabled;
          }
          if (typeof data.monitoringEnabled === "boolean") {
            socket.monitoringEnabled = data.monitoringEnabled;
          }
          if (
            prevScannerEnabled !== socket.scannerEnabled ||
            prevMonitoringEnabled !== socket.monitoringEnabled
          ) {
            updateMonitoringSuppression();
          }
          // When a client upgrades out of a scanner-suppressed mode (e.g. 95% -> Full),
          // push an immediate status snapshot so scanner results populate without waiting for the next cycle.
          if (
            socket.isActive !== false &&
            socket.scannerEnabled === true &&
            (!prevScannerEnabled || data.hydrateScanner === true)
          ) {
            const status = await sessionService.getStatus(false);
            socket.send(
              JSON.stringify({
                type: "status",
                ...status,
                ...nextServerStamp(),
                _forced: true,
              }),
            );
          }
          if (
            socket.isActive !== false &&
            socket.monitoringEnabled === true &&
            (!prevMonitoringEnabled || data.hydrateMonitoring === true)
          ) {
            socket.send(
              JSON.stringify({
                type: "monitoring_update",
                monitoring: monitoringService.getMetrics(),
                ...nextServerStamp(),
              }),
            );
          }
        }
        if (data.type === "set_focus_mode") {
          const wasFocused = socket.focusMode;
          const prevFocusStrategy = socket.focusStrategyLabel;
          const prevFocusTrade = socket.focusTradeId;
          const wasScannerSymbol = socket.focusScannerSymbol;
          socket.focusMode = data.enabled === true;

          // SENTINEL: Enforce type assertions and 100 char max length on WebSocket focus properties
          const parseStrProp = (val: any): string | null => {
            if (typeof val !== "string" || !val.trim()) return null;
            const trimmed = val.trim();
            return trimmed.length > 100 ? trimmed.substring(0, 100) : trimmed;
          };

          socket.focusTradeId = parseStrProp(data.tradeId);
          socket.focusStrategyLabel = parseStrProp(data.strategyLabel);
          socket.focusScannerSymbol = parseStrProp(data.scannerSymbol);

          if (
            wasFocused !== socket.focusMode ||
            wasScannerSymbol !== socket.focusScannerSymbol ||
            prevFocusStrategy !== socket.focusStrategyLabel
          ) {
            updateMonitoringSuppression();
          }

          // Broadcast current session state when entering, leaving, or changing focus scope
          // to prevent stale filtered trades/PnL gaps during view transitions.
          const focusScopeChanged =
            wasFocused !== socket.focusMode ||
            prevFocusStrategy !== socket.focusStrategyLabel ||
            prevFocusTrade !== socket.focusTradeId;
          if (focusScopeChanged) {
            const sessionService = app.get(SessionService);
            const status = await sessionService.getStatus(false);
            socket.send(JSON.stringify({
              type: "status",
              ...status,
              ...nextServerStamp(),
              _forced: true
            }));
          }
        }
        if (data.type === "set_active") {
          const wasActive = socket.isActive;
          socket.isActive = data.active === true;
          // If state changed, update backend listener count for loop optimization
          if (wasActive !== socket.isActive) {
            updateMonitoringSuppression();
          }
          // Send authoritative status when becoming active OR when mobile client requests explicit resync
          // (Android Chrome can freeze a tab before set_active:false flushes, leaving wasActive === true)
          const resumeSeq =
            typeof data.resumeSeq === "number" && Number.isFinite(data.resumeSeq)
              ? data.resumeSeq
              : undefined;
          if (socket.isActive && (!wasActive || data.resync === true || resumeSeq !== undefined)) {
            socket.send(
              JSON.stringify({
                type: "status",
                ...(await sessionService.getStatus(false)),
                ...nextServerStamp(),
                ...(resumeSeq !== undefined ? { _resumeSeq: resumeSeq } : {}),
              }),
            );
          }
        }
        if (
          data.type === "set_log_filters" &&
          typeof data.filters === "object" &&
          data.filters !== null
        ) {
          socket.logFilters = {
            info: data.filters.info === true,
            warn: data.filters.warn === true,
            error: data.filters.error === true,
          };
        }
      } catch (e) {}
    });

    socket.on("close", () => {
      updateMonitoringSuppression();
    });

    socket.send(
      JSON.stringify({
        type: "status",
        ...(await sessionService.getStatus(true)),
        ...nextServerStamp(),
      }),
    );
  });

  return { app, port, httpServer, wss };
}

async function bootstrap() {
  const staticFrontendDir = resolveStaticFrontendDir();
  const preferredHost = process.env.HOST || "::";
  if (process.env.TRADING_SHARED_MARKET !== "true") {
    const { app, port } = await createEngine(getEngineMode(), undefined, Boolean(staticFrontendDir));
    try {
      await app.listen(port, preferredHost);
    } catch (err: any) {
      if (preferredHost === "::" && (err?.code === "EAFNOSUPPORT" || err?.code === "EADDRNOTAVAIL")) {
        await app.listen(port, "0.0.0.0");
      } else {
        throw err;
      }
    }
    new Logger("Server").log(`Trading Dashboard Backend running on port ${port} (${preferredHost})`);
    return;
  }

  const shared = new SharedMarketData(process.env.PROXY_URL || process.env.HTTPS_PROXY);
  // Initialize Live first so the shared candle store uses the established market history.
  const live = await createEngine("live", shared, false);
  let paper: Awaited<ReturnType<typeof createEngine>> | undefined;
  const router = express();
  router.disable("x-powered-by");
  if (staticFrontendDir) {
    mountStaticFrontend(router, staticFrontendDir, process.env.NODE_ENV || "development");
    new Logger("Server").log(`Serving static frontend directly from ${staticFrontendDir}`);
  }
  router.use("/paper-engine", (req, res, next) => {
    if (!paper) return res.status(503).json({ message: "Paper engine is unavailable." });
    return paper.app.getHttpAdapter().getInstance()(req, res, next);
  });
  router.use(live.app.getHttpAdapter().getInstance());
  const server = createServer(router);
  server.on("upgrade", (request, socket, head) => {
    const paperPrefix = "/paper-engine";
    const isPaper = request.url?.startsWith(paperPrefix + "/");
    if (isPaper) request.url = request.url!.slice(paperPrefix.length);
    const engine = isPaper ? paper : live;
    if (!engine) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      return;
    }
    engine.httpServer.emit("upgrade", request, socket, head);
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close();
    for (const engine of [paper, live]) {
      if (!engine) continue;
      for (const socket of engine.wss.clients) socket.terminate();
      engine.wss.close();
      try {
        const ts = engine.app.get(TradingSessionService);
        await ts.gracefulShutdown("SIGTERM");
      } catch {}
      try {
        const ss = engine.app.get(SessionService);
        await ss.onModuleDestroy();
      } catch {}
    }
    try {
      await paper?.app.close();
    } finally {
      await live.app.close();
    }
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGQUIT"] as const) {
    process.once(signal, () => void shutdown().catch(error => {
      new Logger("Server").error(error);
      process.exitCode = 1;
    }));
  }
  const listenOn = (host: string) =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(live.port, host, () => {
        server.off("error", reject);
        resolve();
      });
    });

  let boundHost = preferredHost;
  try {
    await listenOn(preferredHost);
  } catch (err: any) {
    if (preferredHost === "::" && (err?.code === "EAFNOSUPPORT" || err?.code === "EADDRNOTAVAIL")) {
      boundHost = "0.0.0.0";
      await listenOn(boundHost);
    } else {
      throw err;
    }
  }
  const logger = new Logger("Server");
  logger.log(`Trading Dashboard Backend running on port ${live.port} (${boundHost}) with shared market data`);
  try {
    const paperEngine = await createEngine("paper", shared);
    if (shuttingDown) await paperEngine.app.close();
    else paper = paperEngine;
  } catch (error) {
    logger.error("Paper engine failed to initialize. Live remains available.", error instanceof Error ? error.message : String(error));
  }
}

bootstrap().catch((err) => {
  const bootstrapLogger = new Logger("Bootstrap");
  bootstrapLogger.error("Server startup failed:", err);
  process.exit(1);
});
