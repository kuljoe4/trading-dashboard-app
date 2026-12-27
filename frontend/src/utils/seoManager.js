/**
 * Lightweight SPA SEO & AEO head manager.
 * Syncs document title, meta description, OpenGraph, Twitter tags, and dynamic canonical/og:url
 * per route without external dependencies or layout thrashing.
 */

import { safeDecodeURIComponent } from './navigation.js';

export const SEO_ROUTE_META = {
  cockpit: {
    title: 'Momentum Engine – Binance Futures Trading & Analytics',
    description:
      'Automate Binance USDⓈ-M futures strategies with live conditional gauges, Multi-R analytics, dynamic stop-loss ratchets, and WebSocket risk controls.',
  },
  trades: {
    title: 'Active Positions – Momentum Engine Futures Terminal',
    description:
      'Monitor open Binance USDⓈ-M futures positions with real-time R-multiple runways, stop-loss ratchet milestones, and exit signal status.',
  },
  history: {
    title: 'Review Analysis & Multi-R Optimization – Momentum Engine',
    description:
      'Evaluate closed futures trades with 25R MFE curves, breakeven dynamics, oscillation rates, and optional strategy-aware Multi-R Verdicts.',
  },
  bnf: {
    title: 'BNF Mean-Reversion Desk – Momentum Engine',
    description:
      'Screen oversold assets by 25/20-day moving average deviation, detect selling exhaustion wicks, size risk from the lower wick, and track sector laggards.',
  },
  settings: {
    title: 'System Settings, SEO & Guide Books – Momentum Engine',
    description:
      'Configure Binance Futures credentials, engine bandwidth, SEO/AEO readiness assets, and download offline Strategy and Growth Guide Books.',
  },
  strategy: {
    title: 'Strategy Inspector & Conditional Widgets – Momentum Engine',
    description:
      'Inspect live conditional signal gates including Engulfing Max Expansion Cap, HTF Breakout Ladder, MACD sub-gates, Knife Catch, and Supertrend.',
  },
  trade: {
    title: 'Trade Execution Telemetry – Momentum Engine',
    description:
      'Inspect entry snapshots, candlestick charts, stop-loss protection history, and realized R-multiple metrics for a futures trade.',
  },
};

export function resolveRouteSeoMeta(view = 'cockpit') {
  const key = String(view || 'cockpit').toLowerCase();
  if (key.startsWith('strategy/')) {
    const label = safeDecodeURIComponent(view.replace(/^strategy\//i, '')).trim();
    return {
      title: label ? `${label} – Strategy Inspector | Momentum Engine` : SEO_ROUTE_META.strategy.title,
      description: SEO_ROUTE_META.strategy.description,
    };
  }
  if (key.startsWith('trade/')) {
    return SEO_ROUTE_META.trade;
  }
  return SEO_ROUTE_META[key] || SEO_ROUTE_META.cockpit;
}

function upsertMeta(attrName, attrValue, content) {
  if (typeof document === 'undefined' || !content) return;
  let el = document.head.querySelector(`meta[${attrName}="${attrValue}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  if (el.getAttribute('content') !== content) {
    el.setAttribute('content', content);
  }
}

function upsertCanonical(href) {
  if (typeof document === 'undefined' || !href) return;
  let link = document.head.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  if (link.getAttribute('href') !== href) {
    link.setAttribute('href', href);
  }
}

export function syncSeoHead(view = 'cockpit') {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const meta = resolveRouteSeoMeta(view);
  if (document.title !== meta.title) {
    document.title = meta.title;
  }
  const canonicalUrl = `${window.location.origin}${window.location.pathname}`;
  upsertCanonical(canonicalUrl);
  upsertMeta('name', 'description', meta.description);
  upsertMeta('property', 'og:title', meta.title);
  upsertMeta('property', 'og:description', meta.description);
  upsertMeta('property', 'og:url', canonicalUrl);
  upsertMeta('name', 'twitter:title', meta.title);
  upsertMeta('name', 'twitter:description', meta.description);
}
