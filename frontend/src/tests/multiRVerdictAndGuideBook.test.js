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

test('Optional Multi-R Verdict & Downloadable Guide Book suite', async (t) => {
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

  await t.test('Guide Book content, HTML/Markdown generators, and static downloadable file stay complete and synced', () => {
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

  await t.test('UI components wire MultiRVerdictCard, GuideBookModal, and direct download links cleanly', () => {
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

    const modalSrc = fs.readFileSync(new URL('../components/GuideBookModal.jsx', import.meta.url), 'utf-8');
    assert.ok(modalSrc.includes('Dialog.Title') && modalSrc.includes('Dialog.Description'), 'GuideBookModal must satisfy Radix Dialog a11y');
    assert.ok(modalSrc.includes('data-testid="guide-book-download-html"'));
    assert.ok(modalSrc.includes('data-testid="guide-book-download-md"'));
  });
});
