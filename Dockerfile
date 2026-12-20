# Unified single-container build (Frontend + Backend Live/Paper in one Railway service)
# Eliminates the separate Nginx frontend container and Nginx->Backend proxy egress.

# Stage 1: Build Frontend (same-origin relative API/WS paths, dual-engine UI enabled)
FROM node:22-alpine AS frontend-build
WORKDIR /app/frontend
ENV NODE_ENV=development
RUN corepack enable && corepack prepare pnpm@10 --activate
COPY frontend/package.json frontend/pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile || pnpm install
COPY frontend ./
ARG VITE_DUAL_ENGINE=true
ARG VITE_API_URL=
ARG VITE_WS_URL=
ENV VITE_DUAL_ENGINE=$VITE_DUAL_ENGINE \
    VITE_API_URL=$VITE_API_URL \
    VITE_WS_URL=$VITE_WS_URL
RUN pnpm run build

# Stage 2: Build Backend
FROM node:22-alpine AS backend-build
WORKDIR /app/backend
ENV NODE_ENV=development
RUN corepack enable && corepack prepare pnpm@10 --activate
COPY backend/node/package.json backend/node/pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile || pnpm install
COPY backend/node ./
RUN pnpm run build

# Stage 3: Production Backend Dependencies
FROM node:22-alpine AS backend-deps
WORKDIR /app
ENV NODE_ENV=production
RUN corepack enable && corepack prepare pnpm@10 --activate
COPY backend/node/package.json backend/node/pnpm-lock.yaml* ./
RUN pnpm install --prod \
  && pnpm store prune

# Stage 4: Lean Runtime (Backend serves built Frontend directly from /app/public)
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    NODE_OPTIONS=--max-old-space-size=320 \
    KLINE_MAX_CANDLES=150 \
    DB_POOL_MAX=3 \
    STATIC_FRONTEND_DIR=/app/public

COPY --from=backend-deps /app/node_modules ./node_modules
COPY --from=backend-build /app/backend/dist ./dist
COPY --from=backend-build /app/backend/package.json ./package.json
COPY --from=frontend-build /app/frontend/dist ./public

USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
