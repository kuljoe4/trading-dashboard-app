import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveMultiRVerdict, formatStrategyArchetype } from '../utils/multiRVerdict.js';
import {
  GUIDE_BOOK_CHAPTERS,
  GUIDE_BOOK_META,
  buildGuideBookHtml,
  buildGuideBookMarkdown,
} from '../utils/guideBookContent.js';
import { resolveRouteSeoMeta } from '../utils/seoManager.js';
import { getViewFromHash } from '../utils/navigation.js';

test('Optional Multi-R Verdict, Guide Book, Internal SEO Isolation & Overflow Guards suite', async (t) => {
  await t.test('resolveMultiRVerdict returns backend verdict directly and handles insufficient data', () => {
    assert.strictEqual(resolveMultiRVerdict(null), null);
    assert.strictEqual(resolveMultiRVerdict({ status: 'INSUFFICIENT_DATA', sampleSize: 2, curve: [] }), null);

    const backendVerdict = {
      profile: 'RUNNER_WIDE_TRAIL',
      label: 'Trend Runner · Wide Trail',
      badge: 'Multi-R Tail',
      confidence: 'HIGH',
      summary: 'P90 MFE reaches 9.5R vs 1.5R median.',
      rationale: 'Delay early BE locks.',
      optionalPatch: { tp_mode: 'exp_rr_seq', live_rr_sequence: [1.5, 3.5, 9.5], exit_rr_sequence: [0, 0.8, 2.3] },
      patchSummary: 'Delay BE to 1.5R',
      metrics: { medianMfe: 1.5, p75Mfe: 3.5, p90Mfe: 9.5, tailRatio: 6.33, outlierSharePct: 72, runnerHitRatePct: 24, strategyArchetype: 'trend_breakout' },
    };
    const resolved = resolveMultiRVerdict({
      status: 'OPTIMAL',
      sampleSize: 35,
      multiRVerdict: backendVerdict,
    });
    assert.deepStrictEqual(resolved, backendVerdict);
    assert.strictEqual(formatStrategyArchetype('trend_breakout'), 'Trend / Breakout');
    assert.strictEqual(formatStrategyArchetype('mean_reversion_knife'), 'Mean Reversion / Knife');
  });

  await t.test('resolveMultiRVerdict synthesizes fallback profiles for cached snapshots without multiRVerdict', () => {
    const runnerFallback = resolveMultiRVerdict({
      status: 'OPTIMAL',
      sampleSize: 30,
      conservativeRr: 1.2,
      balancedRr: 2.4,
      aggressiveRr: 6.2,
      recommendedTrailingDistance: 1.8,
      curve: [
        { threshold: 1.2, winRate: 65 },
        { threshold: 3.0, winRate: 30 },
        { threshold: 6.2, winRate: 14 },
      ],
    });
    assert.ok(runnerFallback);
    assert.strictEqual(runnerFallback.profile, 'RUNNER_WIDE_TRAIL');
    assert.strictEqual(runnerFallback.confidence, 'HIGH');

    const harvestFallback = resolveMultiRVerdict({
      status: 'PRELIMINARY',
      sampleSize: 12,
      conservativeRr: 1.1,
      balancedRr: 1.4,
      aggressiveRr: 1.6,
      curve: [
        { threshold: 1.1, winRate: 68 },
        { threshold: 1.6, winRate: 42 },
      ],
    });
    assert.ok(harvestFallback);
    assert.strictEqual(harvestFallback.profile, 'QUICK_HARVEST_TP');
    assert.strictEqual(harvestFallback.confidence, 'PRELIMINARY');
  });

  await t.test('Strategy Guide Book content, HTML/Markdown generators, and static downloadable file stay complete and synced', () => {
    assert.ok(GUIDE_BOOK_CHAPTERS.length >= 6);
    const html = buildGuideBookHtml();
    const md = buildGuideBookMarkdown();

    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.ok(html.includes('Engulfing Max Expansion Cap') || html.includes('Max Expansion Cap'));
    assert.ok(html.includes('Multi-R Trend Trading') && html.includes('Dynamic R:R Ratchets'));
    assert.ok(html.includes('@media print'), 'Downloadable HTML Guide Book must include print-to-PDF styles');

    assert.ok(md.includes(`# ${GUIDE_BOOK_META.title}`));
    assert.ok(md.includes('## Table of Contents'));
    assert.ok(md.includes('Worked Comparison'));

    const staticHtmlPath = new URL('../../public/momentum-trading-guide-book.html', import.meta.url);
    assert.ok(fs.existsSync(staticHtmlPath), 'Static downloadable HTML guide book must exist in frontend/public');
    const staticHtml = fs.readFileSync(staticHtmlPath, 'utf-8');
    assert.strictEqual(staticHtml, html, 'Static downloadable guide book must match buildGuideBookHtml() output');
  });

  await t.test('Public UI wires MultiRVerdictCard and Strategy GuideBookModal without exposing internal SEO/AEO playbook', () => {
    const historySrc = fs.readFileSync(new URL('../views/HistoryView.jsx', import.meta.url), 'utf-8');
    assert.ok(historySrc.includes('MultiRVerdictCard'), 'HistoryView must render MultiRVerdictCard');
    assert.ok(historySrc.includes('open-guide-book'), 'HistoryView must dispatch open-guide-book');

    const verdictSrc = fs.readFileSync(new URL('../components/MultiRVerdictCard.jsx', import.meta.url), 'utf-8');
    assert.ok(verdictSrc.includes('data-testid="multi-r-verdict-card"'));
    assert.ok(verdictSrc.includes('download="Momentum-Trading-Guide-Book.html"'));

    const navSrc = fs.readFileSync(new URL('../components/Navigation.jsx', import.meta.url), 'utf-8');
    assert.ok(navSrc.includes('data-testid="sidebar-guide-book-btn"'));
    assert.ok(navSrc.includes('data-testid="sidebar-guide-download-link"'));

    const settingsSrc = fs.readFileSync(new URL('../views/SettingsView.jsx', import.meta.url), 'utf-8');
    assert.ok(settingsSrc.includes('data-testid="settings-guide-book-btn"'));
    assert.ok(settingsSrc.includes('data-testid="settings-guide-download-link"'));
    assert.ok(!settingsSrc.includes('settings-seo-growth-section'), 'Internal SEO/AEO section must NOT be rendered in public SettingsView');
    assert.ok(!settingsSrc.includes('momentum-seo-aeo-content-guide-book.html'), 'Internal SEO playbook link must NOT appear in public SettingsView');

    const dashboardSrc = fs.readFileSync(new URL('../views/DashboardView.jsx', import.meta.url), 'utf-8');
    assert.ok(dashboardSrc.includes('data-testid="cockpit-guide-book-btn"'), 'DashboardView header must include Guide Book link');
    assert.ok(dashboardSrc.includes("new CustomEvent('open-guide-book')"), 'DashboardView header must dispatch open-guide-book');

    const whatIfSrc = fs.readFileSync(new URL('../components/WhatIfOverlayDrawer.jsx', import.meta.url), 'utf-8');
    assert.ok(whatIfSrc.includes('data-testid="whatif-guide-link"'), 'WhatIfOverlayDrawer must include direct Guide link');
    assert.ok(whatIfSrc.includes("sectionId: 'what-if'"), 'WhatIfOverlayDrawer guide link must jump to Chapter 07 (what-if)');
    assert.ok(GUIDE_BOOK_CHAPTERS.some((c) => c.id === 'what-if'), 'Guide Book must include Chapter 07 (what-if)');

    const modalSrc = fs.readFileSync(new URL('../components/GuideBookModal.jsx', import.meta.url), 'utf-8');
    assert.ok(modalSrc.includes('Dialog.Title') && modalSrc.includes('Dialog.Description'), 'GuideBookModal must satisfy Radix Dialog a11y');
    assert.ok(modalSrc.includes('data-testid="guide-book-download-html"'));
    assert.ok(modalSrc.includes('data-testid="guide-book-download-md"'));
    assert.ok(!modalSrc.includes('seoGuideBookContent'), 'GuideBookModal must NOT bundle internal SEO/AEO playbook');
  });

  await t.test('Public SEO/AEO discovery assets stay valid while internal SEO/AEO playbook stays strictly private in docs/internal', () => {
    const indexHtml = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf-8');
    assert.ok(indexHtml.includes('property="og:type" content="website"'));
    assert.ok(indexHtml.includes('property="og:image" content="/og-card.svg"'));
    assert.ok(indexHtml.includes('name="twitter:card" content="summary_large_image"'));
    assert.ok(indexHtml.includes('application/ld+json'));
    assert.ok(indexHtml.includes('"@type": "WebApplication"'));
    assert.ok(indexHtml.includes('"@type": "FAQPage"'));
    assert.ok(indexHtml.includes('"@type": "HowTo"'));
    assert.ok(indexHtml.includes('href="/llms.txt"'));
    assert.ok(!indexHtml.includes('momentum-seo-aeo-content-guide-book.html'), 'index.html must NOT link internal SEO playbook');

    // Validate JSON-LD block parses cleanly as strict JSON
    const jsonLdMatch = indexHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(jsonLdMatch, 'index.html must contain parseable JSON-LD block');
    const parsedLd = JSON.parse(jsonLdMatch[1]);
    assert.ok(Array.isArray(parsedLd['@graph']) && parsedLd['@graph'].length >= 4);

    // Verify public SEO/AEO discovery files have ZERO internal playbook leakage
    const robotsTxt = fs.readFileSync(new URL('../../public/robots.txt', import.meta.url), 'utf-8');
    assert.ok(robotsTxt.includes('PerplexityBot') && robotsTxt.includes('OAI-SearchBot') && robotsTxt.includes('Sitemap: /sitemap.xml'));
    assert.ok(robotsTxt.includes('Disallow: /internal/') && robotsTxt.includes('Disallow: /docs/'));
    assert.ok(!robotsTxt.includes('momentum-seo-aeo-content-guide-book.html'));

    const sitemapXml = fs.readFileSync(new URL('../../public/sitemap.xml', import.meta.url), 'utf-8');
    assert.ok(sitemapXml.includes('/momentum-trading-guide-book.html') && sitemapXml.includes('/llms.txt'));
    assert.ok(!sitemapXml.includes('momentum-seo-aeo-content-guide-book.html'));

    const llmsTxt = fs.readFileSync(new URL('../../public/llms.txt', import.meta.url), 'utf-8');
    assert.ok(llmsTxt.includes('# Momentum Engine') && llmsTxt.includes('Engulfing Max Expansion Cap'));
    assert.ok(!llmsTxt.includes('momentum-seo-aeo-content-guide-book.html'));

    const ogCard = fs.readFileSync(new URL('../../public/og-card.svg', import.meta.url), 'utf-8');
    assert.ok(ogCard.includes('viewBox="0 0 1200 630"'));

    // Verify internal playbook is NOT in frontend/public or frontend/src, and IS stored in docs/internal
    assert.ok(!fs.existsSync(new URL('../../public/momentum-seo-aeo-content-guide-book.html', import.meta.url)), 'Internal SEO playbook must NOT exist in frontend/public');
    assert.ok(!fs.existsSync(new URL('../utils/seoGuideBookContent.js', import.meta.url)), 'Internal SEO playbook must NOT be bundled in frontend/src');

    const internalHtmlPath = new URL('../../../docs/internal/momentum-seo-aeo-content-guide-book.html', import.meta.url);
    const internalMdPath = new URL('../../../docs/internal/SEO_AEO_CONTENT_GUIDE_BOOK.md', import.meta.url);
    assert.ok(fs.existsSync(internalHtmlPath), 'Internal HTML playbook must exist in docs/internal');
    assert.ok(fs.existsSync(internalMdPath), 'Internal Markdown playbook must exist in docs/internal');
    const internalHtml = fs.readFileSync(internalHtmlPath, 'utf-8');
    assert.ok(internalHtml.startsWith('<!DOCTYPE html>') && internalHtml.includes('@media print') && internalHtml.includes('INTERNAL ONLY'));

    // Verify dynamic route SEO resolver
    const historyMeta = resolveRouteSeoMeta('history');
    assert.ok(historyMeta.title.includes('Review Analysis'));
    const stratMeta = resolveRouteSeoMeta('strategy/Breakout%2015m');
    assert.ok(stratMeta.title.includes('Breakout 15m'));
    const percentView = getViewFromHash('#/strategy/Quant%20Noise-Band%20Breakout%20(2.7%25%20SL)');
    assert.equal(percentView, 'strategy/Quant Noise-Band Breakout (2.7% SL)');
    const percentMeta = resolveRouteSeoMeta(percentView);
    assert.ok(percentMeta.title.includes('Quant Noise-Band Breakout (2.7% SL)'));
    const malformedMeta = resolveRouteSeoMeta('strategy/Bad%E0%A4%A');
    assert.ok(malformedMeta.title.includes('Bad%E0%A4%A'));

    const serverSrc = fs.readFileSync(new URL('../../../server.ts', import.meta.url), 'utf-8');
    assert.ok(!/decodeURIComponent\(\s*req\.params\./.test(serverSrc), 'server.ts must not call raw decodeURIComponent on req.params');
    const engineSwitchSrc = fs.readFileSync(new URL('../components/EngineSwitch.jsx', import.meta.url), 'utf-8');
    assert.ok(/try\s*\{\s*const url = new URL\(window\.location\.href\)/.test(engineSwitchSrc), 'EngineSwitch must guard new URL(window.location.href)');
    const detailSrc = fs.readFileSync(new URL('../views/StrategyDetailView.jsx', import.meta.url), 'utf-8');
    assert.ok(detailSrc.includes("const escapedSymbol = String(r.symbol).replace("), 'StrategyDetailView must escape symbol before new RegExp');
  });

  await t.test('Responsive mobile, tablet, and desktop overflow guards are enforced across shell, headers, modals, and cards', () => {
    const indexCss = fs.readFileSync(new URL('../index.css', import.meta.url), 'utf-8');
    assert.ok(indexCss.includes('overflow-x: clip;'), 'Global CSS must enforce overflow-x: clip without breaking sticky headers');

    const mainSrc = fs.readFileSync(new URL('../main.jsx', import.meta.url), 'utf-8');
    assert.ok(mainSrc.includes('overflow-x-clip') && mainSrc.includes('max-w-full'), 'App root shell must guard against horizontal overflow');

    const primitivesSrc = fs.readFileSync(new URL('../components/ui/primitives.jsx', import.meta.url), 'utf-8');
    assert.ok(primitivesSrc.includes('z-40 max-w-full overflow-x-clip'), 'ViewHeader must clip horizontal overflow');

    const modalSrc = fs.readFileSync(new URL('../components/GuideBookModal.jsx', import.meta.url), 'utf-8');
    assert.ok(modalSrc.includes('max-h-[calc(100dvh-16px)]') && modalSrc.includes('overflow-x-hidden break-words'), 'GuideBookModal must fit mobile dvh and wrap long text');

    const verdictSrc = fs.readFileSync(new URL('../components/MultiRVerdictCard.jsx', import.meta.url), 'utf-8');
    assert.ok(verdictSrc.includes('overflow-hidden max-w-full min-w-0'), 'MultiRVerdictCard must contain overflow on narrow viewports');

    const gaugeSrc = fs.readFileSync(new URL('../components/ui/CandidateConditionsGauge.jsx', import.meta.url), 'utf-8');
    assert.ok(gaugeSrc.includes('grid-cols-1 sm:grid-cols-2 gap-1.5 sm:gap-2 text-[8.5px] font-mono tabular-nums min-w-0 overflow-hidden'), 'KnifeCatchStrip must stack cleanly on narrow mobile cards');

    for (const relView of [
      '../views/DashboardView.jsx',
      '../views/TradesView.jsx',
      '../views/HistoryView.jsx',
      '../views/SettingsView.jsx',
      '../views/StrategyDetailView.jsx',
      '../views/TradeDetailView.jsx',
    ]) {
      const src = fs.readFileSync(new URL(relView, import.meta.url), 'utf-8');
      assert.ok(src.includes('overflow-x-clip'), `${relView} root container must guard against horizontal overflow`);
    }
  });
});
