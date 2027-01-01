import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

// Run with: pnpm exec playwright install chromium && pnpm run test:browser
let server;
let browser;
let origin;

before(async () => {
  process.env.VITE_DISABLE_PROXY = 'true';
  server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

async function withPage(width, verify) {
  const page = await browser.newPage({ viewport: { width, height: 780 }, hasTouch: width < 640 });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    // Keep all mock traffic local; never reach a live trading API from this fixture.
    await page.route('**/*', (route) => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    await page.route('**/settings/*', (route) => route.fulfill({ json: {} }));
    await verify(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

test('Backtest renders an empty result when the response omits trades', async () => {
  await withPage(320, async (page) => {
    await page.route('**/session/backtest/stream', (route) => route.fulfill({
      contentType: 'application/x-ndjson',
      body: JSON.stringify({
        type: 'result',
        data: {
          startingBalance: 10000, endingBalance: 10000, totalTrades: 0, wins: 0, losses: 0,
          totalPnl: 0, winRate: 0, profitFactor: 0, maxDrawdown: 0, equityCurve: [],
        },
      }) + '\n',
    }));
    await page.goto(origin + '/tests/browser/fixture.html?backtest');
    await page.getByRole('button', { name: 'Run Backtest' }).click();
    await page.getByText('No trades match the selected filter or search query.').waitFor();
  });
});

for (const width of [320, 1024]) {
  test(`Save As works on clean drafts outside Presets at ${width}px`, async () => {
    await withPage(width, async (page) => {
      let submission;
      await page.route('**/presets', async (route) => {
        if (route.request().method() === 'POST') {
          submission = route.request().postDataJSON();
          await route.fulfill({ json: { name: submission.name, config: submission.config } });
        } else {
          await route.fulfill({ json: [] });
        }
      });
      await page.goto(origin + '/tests/browser/fixture.html');
      const saveAs = page.getByRole('button', { name: 'Save As', exact: true });
      // Active is the default section; check the action again after changing sections.
      await saveAs.waitFor();
      await page.getByRole('tab', { name: 'Risk', exact: true }).click();
      await saveAs.click();
      const dialog = page.getByRole('dialog', { name: 'Save As New Preset' });
      await dialog.getByLabel('Preset Name').fill('Browser saved');
      const saved = page.waitForResponse((res) => res.url() === origin + '/presets'
        && res.request().method() === 'POST' && res.ok());
      await dialog.getByRole('button', { name: 'Save Preset' }).click();
      await saved;
      assert.equal(submission.name, 'Browser saved');
      assert.equal(submission.config.scan_interval, '5m');
      assert.equal(submission.overwrite, false);
    });
  });
}

test('mobile layouts keep History, Trades, Strategy, and log search within 320px', async () => {
  await withPage(320, async (page) => {
    const verifyNoOverflow = async () => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    };

    await page.route('**/session/promotion-events**', (route) => route.fulfill({ json: [] }));
    await page.goto(origin + '/tests/browser/fixture.html?screen=history');
    await page.getByText('Trade History', { exact: true }).first().waitFor();
    const session = page.locator('#session-browser-session');
    const expand = session.locator('[role="button"][aria-expanded]').first();
    await expand.waitFor();
    if (await expand.getAttribute('aria-expanded') !== 'true') await expand.click();
    await session.getByRole('button', { name: 'Filter', exact: true }).click();
    await session.getByRole('button', { name: 'Filter session by symbol' }).click();
    const symbol = session.getByRole('button', { name: /ETHUSDT/ }).first();
    await symbol.waitFor();
    assert.ok((await symbol.boundingBox()).height >= 44);
    await verifyNoOverflow();

    await page.goto(origin + '/tests/browser/fixture.html?screen=trades');
    await page.getByText('Active Positions', { exact: true }).first().waitFor();
    await verifyNoOverflow();

    await page.goto(origin + '/tests/browser/fixture.html?screen=strategy');
    await page.getByRole('tablist', { name: 'Strategy Navigation' }).waitFor();
    await page.getByRole('tablist', { name: 'Inspect filter scope' }).getByRole('tab', { name: /snapshots/i }).click();
    await page.getByRole('group', { name: 'Filter snapshots by trade status' }).waitFor();
    await verifyNoOverflow();
    await page.getByRole('tablist', { name: 'Strategy Navigation' }).getByRole('tab', { name: /^(Decision )?Log/i }).click();
    const outcome = page.getByRole('group', { name: 'Decision outcome' }).getByRole('button').first();
    await outcome.waitFor();
    assert.ok((await outcome.boundingBox()).height >= 40);
    await verifyNoOverflow();

    await page.goto(origin + '/tests/browser/fixture.html?screen=log');
    await page.getByRole('button', { name: 'Search activity logs' }).click();
    const search = page.getByRole('textbox', { name: 'Search activity logs' });
    await search.waitFor();
    assert.ok((await search.boundingBox()).height >= 40);
    await verifyNoOverflow();
  });
});

test('mobile wakeup keeps visible balance and P&L until the matching fresh snapshot', async () => {
  await withPage(390, async (page) => {
    await page.goto(origin + '/tests/browser/fixture.html?screen=resume');
    await page.getByText('$1234.00', { exact: true }).waitFor();
    await page.getByText(/\+\$34\.00/).first().waitFor();
    await page.evaluate(() => window.resumeFixture.hide());
    await page.waitForFunction(() => window.resumeFixture.state().isThrottled);
    const beforeWake = await page.evaluate(() => window.resumeFixture.sent.length);
    await page.evaluate(() => window.resumeFixture.wake());
    await page.waitForFunction(() => !window.resumeFixture.state().isThrottled && window.resumeFixture.state().isSyncingOnResume);
    const sequence = await page.evaluate(() => {
      const fixture = window.resumeFixture;
      fixture.sendStatus({ _serverTs: Date.now() - 1, balance: 42, totalPnl: -900, realizedPnl: -900 });
      return fixture.sent.findLast(m => m.resync).resumeSeq;
    });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => window.resumeFixture.sent.length), beforeWake + 1);
    assert.equal(await page.evaluate(() => window.resumeFixture.state().isSyncingOnResume), true);
    assert.equal(await page.getByText('$1234.00', { exact: true }).count(), 1);
    assert.equal(await page.getByText(/\+\$34\.00/).count() > 0, true);
    assert.equal(await page.getByText('$42.00', { exact: true }).count(), 0);
    await page.evaluate(seq => window.resumeFixture.sendStatus({
      _resumeSeq: seq, _serverTs: Date.now(), balance: 1245, totalPnl: 45, realizedPnl: 45,
    }), sequence);
    await page.getByText('$1245.00', { exact: true }).waitFor();
    await page.getByText(/\+\$45\.00/).first().waitFor();
    assert.equal(await page.evaluate(() => window.resumeFixture.state().isSyncingOnResume), false);
  });
});

test('copy complete strategy diagnostic from reduced mobile view, including deferred decisions', async () => {
  await withPage(320, async (page) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text) => { window.copiedStrategyDiagnostic = text; } },
      });
    });
    await page.goto(origin + '/tests/browser/fixture.html?screen=strategy-diag');
    const copy = page.getByRole('button', { name: 'Copy Strategy Diagnostics' });
    await copy.waitFor();
    assert.ok((await copy.boundingBox()).height >= 44);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await copy.click();
    await page.waitForFunction(() => Boolean(window.copiedStrategyDiagnostic));
    const copied = await page.evaluate(() => JSON.parse(window.copiedStrategyDiagnostic));
    assert.equal(copied.strategy.label, 'Diagnostic Variant');
    assert.equal(copied.strategy.kind, 'variant');
    assert.equal(copied.configuration.scan_interval, '4h');
    assert.equal(copied.configuration.signal_params.macd_impulse_max_pullbacks, 2);
    assert.equal(copied.configuration.strategy_variants, undefined);
    assert.equal(copied.view.activeTab, 'pipeline');
    assert.equal(copied.focus.candidate.symbol, 'ETHUSDT');
    assert.equal(copied.scanner.candidates[0].signalResult.signals.macd_impulse.macd_filter.pullback_count, 3);
    assert.ok(copied.decisions.some(d => d.id === 'diagnostic-log'));
    assert.ok(!copied.decisions.some(d => d.id === 'unrelated-log'));
    assert.equal(copied.closedTrades.length, 1);
    assert.ok(copied.rules.riskChecks.length > 0);
    await page.getByRole('tablist', { name: 'Strategy Navigation' }).getByRole('tab', { name: /^(Decision )?Log/i }).click();
    await copy.click();
    await page.waitForFunction(() => JSON.parse(window.copiedStrategyDiagnostic).view.activeTab === 'decisions');
  });
});

test('download whole strategy diagnostic as a JSON file on reduced mobile view', async () => {
  await withPage(320, async (page) => {
    await page.goto(origin + '/tests/browser/fixture.html?screen=strategy-diag');
    const button = page.getByRole('button', { name: 'Download Strategy Diagnostics' });
    await button.waitFor();
    assert.ok((await button.boundingBox()).height >= 44);
    const copy = page.getByRole('button', { name: 'Copy Strategy Diagnostics' });
    assert.ok(await copy.isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const downloadPromise = page.waitForEvent('download');
    await button.click();
    const download = await downloadPromise;
    assert.equal(await download.failure(), null);
    assert.match(download.suggestedFilename(), /^diagnostic_variant_diagnostic_.*\.json$/);
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    const snapshot = JSON.parse(text);
    assert.equal(snapshot.schema, 'momentum_strategy_detail_diagnostic_v1');
    assert.equal(snapshot.strategy.label, 'Diagnostic Variant');
    assert.equal(snapshot.configuration.scan_interval, '4h');
    assert.equal(snapshot.configuration.strategy_variants, undefined);
    assert.equal(snapshot.focus.candidate.symbol, 'ETHUSDT');
    assert.equal(snapshot.scanner.candidates[0].signalResult.signals.macd_impulse.macd_filter.pullback_count, 3);
    assert.ok(snapshot.rules.riskChecks.length > 0);
    assert.ok(snapshot.decisions.some(d => d.id === 'diagnostic-log'));
    assert.ok(!snapshot.decisions.some(d => d.id === 'unrelated-log'));
    assert.equal(snapshot.closedTrades.length, 1);
    assert.equal(snapshot.view.activeTab, 'pipeline');
    assert.ok(download.suggestedFilename().includes(snapshot.capturedAt.replace(/[:.]/g, '-')));
  });
});

const longName = 'Supertrend 1D 5pct SL 3R TP 1.5R Trail (1.0%) (Imported) Test Name Ending Alpha';
const longVariantName = 'Supertrend 1D 5pct SL 5R TP 2R Trail (0.5%) (Imported) Variant Ending Beta';
const unbrokenName = 'PresetWithNoSpacesWhichMustStillWrapEvenWhenItIsLongEnoughToOverrunThePhoneViewport';

async function assertFullMobileName(locator, expected) {
  await locator.waitFor({ state: 'visible' });
  await locator.scrollIntoViewIfNeeded();
  const geometry = await locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(el);
    const lines = [...range.getClientRects()].filter(r => r.width > 0);
    const computed = getComputedStyle(el);
    return {
      text: el.textContent.trim(),
      horizontal: lines.every(line => line.left >= rect.left - 1 && line.right <= rect.right + 1 && line.left >= -1 && line.right <= innerWidth + 1),
      vertical: lines.every(line => line.top >= rect.top - 2 && line.bottom <= rect.bottom + 2),
      lineCount: new Set(lines.map(r => Math.round(r.top))).size,
      whiteSpace: computed.whiteSpace,
      textOverflow: computed.textOverflow,
    };
  });
  assert.ok(geometry.text.includes(expected), JSON.stringify(geometry));
  assert.equal(geometry.whiteSpace, 'normal');
  assert.notEqual(geometry.textOverflow, 'ellipsis');
  assert.ok(geometry.horizontal && geometry.vertical, JSON.stringify(geometry));
  assert.ok(geometry.lineCount > 1, 'Long name should wrap to multiple lines');
}

for (const width of [320, 390]) {
  test(`full names and variant actions are visible in Presets at ${width}px`, async () => {
    await withPage(width, async (page) => {
      const config = {strategy_label: longName, scan_interval:'1d', symbols:['BTCUSDT'], risk_pct_per_trade:1, sl_type:'fixed', sl_distance_pct:5, tp_mode:'fixed_rr', tp_ratio:3, trading_mode:'live'};
      await page.route('**/presets', (route) => route.fulfill({json:[
        {name:longName, config},
        {name:longVariantName, config:{...config,strategy_label:longVariantName}},
        {name:unbrokenName, config:{...config,strategy_label:unbrokenName}},
      ]}));
      await page.goto(origin + '/tests/browser/fixture.html?screen=long-name-preset');
      await assertFullMobileName(page.getByTestId('config-strategy-name'), 'Variant #2: ' + longVariantName);
      await page.getByRole('tab', {name:'Presets',exact:true}).click();
      const title = page.getByRole('heading', {name:longName,exact:true}).first();
      await assertFullMobileName(title, longName);
      const others=page.getByTestId("preset-group-toggle-other");
      if (await others.count() && await others.getAttribute("aria-expanded") !== "true") await others.click();
      await assertFullMobileName(page.getByRole('heading',{name:unbrokenName,exact:true}),unbrokenName);
      for (const name of ['Stage variant','Save As','Done']) {
        const button=page.getByRole('button',{name,exact:true}).first();
        assert.ok(await button.isVisible(), name);
        const box=await button.boundingBox();
        assert.ok(box.x>=0 && box.x+box.width<=width+1, name);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    });
  });
  test(`full strategy identities in detail, dashboard, and dropdown at ${width}px`, async () => {
    await withPage(width, async (page) => {
      await page.goto(origin + '/tests/browser/fixture.html?screen=long-name-strategy');
      await assertFullMobileName(page.getByRole('heading',{name:longName,exact:true}).first(),longName);
      assert.ok(await page.getByRole('button',{name:'Go back'}).isVisible());
      assert.ok(await page.getByRole('button',{name:'Edit base strategy configuration'}).isVisible());
      await page.goto(origin + '/tests/browser/fixture.html?screen=long-name-dashboard');
      await assertFullMobileName(page.getByRole('heading',{name:longName,exact:true}),longName);
      await assertFullMobileName(page.getByRole('heading',{name:longVariantName,exact:true}),longVariantName);
      await page.goto(origin + '/tests/browser/fixture.html?screen=long-name-select');
      const selector=page.getByRole('button',{name:'Strategy selector'});
      await assertFullMobileName(selector.locator('.strategy-name'),longName);
      await selector.click();
      await assertFullMobileName(page.getByRole('menuitemradio',{name:longVariantName,exact:true}).locator('.strategy-name'),longVariantName);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    });
  });
}
