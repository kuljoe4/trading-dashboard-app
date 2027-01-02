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
    await page.route('**/presets', (route) => route.fulfill({json: []}));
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
    await page.getByTestId('bt-workspace-setup').click();
    await page.getByRole('button', { name: 'Run Backtest' }).click();
    await page.getByTestId('bt-workspace-trades').click();
    await page.getByText('No trades match the selected filter or search query.').waitFor();
  });
});

test('Fresh mobile backtest shows actionable empty panes rather than disabled navigation', async () => {
  await withPage(320, async (page) => {
    await page.route('**/presets', (route) => route.fulfill({json: []}));
    let runs = 0;
    await page.route('**/session/backtest/stream', route => { runs++; return route.abort(); });
    await page.goto(origin + '/tests/browser/fixture.html?backtest');
    await page.getByText('No backtest result yet', {exact:true}).waitFor();
    for (const [tab, heading] of [['trades','No simulated trades yet'],['analytics','No analytics yet'],['runs','No saved backtests yet']]) {
      const button = page.getByTestId(`bt-workspace-${tab}`);
      assert.equal(await button.isEnabled(), true);
      await button.click();
      await page.getByText(heading,{exact:true}).waitFor();
    }
    await page.getByRole('button',{name:'Configure backtest',exact:true}).click();
    await page.getByTestId('bt-run-primary-btn').waitFor();
    assert.equal(runs,0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  });
});

test('Desktop navigation exposes empty states, setup and saved runs without submitting', async () => {
  await withPage(1280, async page => {
    let runs=0;
    await page.route('**/presets',route=>route.fulfill({json:[]}));
    await page.route('**/session/backtest/stream', route=>{runs++;return route.abort();});
    await page.goto(origin+'/tests/browser/fixture.html?screen=history#history?tab=backtest');
    await page.getByTestId('bt-desktop-setup').waitFor();
    assert.equal(await page.getByTestId('bt-desktop-setup').getAttribute('aria-current'),'page');
    for(const [tab,heading] of [['overview','No backtest result yet'],['trades','No simulated trades yet'],['analytics','No analytics yet'],['runs','No saved backtests yet']]){
      await page.getByTestId(`bt-desktop-${tab}`).click();
      await page.getByRole('heading',{name:heading,exact:true}).waitFor();
    }
    await page.getByRole('button',{name:'Configure backtest',exact:true}).click();
    await page.getByTestId('bt-run-primary-btn').waitFor();
    assert.equal(runs,0);
  });
});

test('Mobile restores previously viewed saved result without changing the active draft', async () => {
  await withPage(390, async (page) => {
    const result = { startingBalance: 10000, totalTrades: 0, totalPnl: 50, pnlPct: 0.5, wins: 0, losses: 0, maxDrawdown: 2, maxDrawdownPct: 0.02, profitFactor: 0, winRate: 0, equityCurve: [], trades: [] };
    await page.addInitScript(({ result }) => {
      localStorage.setItem('momentum_backtest_history_v1', JSON.stringify([
        { id:'newer', savedAt:200, strategyLabel:'Newer result', days:60, scanInterval:'4h', symbols:['ETHUSDT'], startingBalance:10000, result },
        { id:'previous', savedAt:100, strategyLabel:'Previous viewed result', days:365, scanInterval:'1d', symbols:['SOLUSDT'], startingBalance:10000, result },
      ]));
      localStorage.setItem('momentum_backtest_last_viewed_v1','previous');
    }, {result});
    await page.route('**/presets', (route) => route.fulfill({json: []}));
    await page.goto(origin + '/tests/browser/fixture.html?backtest');
    await page.getByTestId('bt-mobile-summary').waitFor();
    const workspace = page.getByTestId('bt-mobile-workspace');
    await workspace.getByRole('heading',{name:'Previous viewed result',exact:true}).waitFor();
    await workspace.getByText(/1 year · 1d · 1 pair/).waitFor();
    await page.getByTestId('bt-workspace-setup').click();
    await workspace.getByRole('heading',{name:'Browser Fixture',exact:true}).waitFor();
    await workspace.getByText(/14 days · 5m · 1 pair/).waitFor();
    await page.getByTestId('bt-workspace-runs').click();
    await page.getByRole('button',{name:/Newer result/}).first().click();
    await workspace.getByRole('heading',{name:'Newer result',exact:true}).waitFor();
    await page.getByTestId('bt-workspace-setup').click();
    await workspace.getByText(/14 days · 5m · 1 pair/).waitFor();
    await page.getByTestId('bt-reuse-saved-inputs').click();
    await workspace.getByText(/60 days · 4h · 1 pair/).waitFor();
  });
});

// The actual BacktestPanel, not a static mock; only the network response is simulated.
for (const width of [320, 390, 1024, 1533]) {
  test(`Backtest workspace keeps result context, diagnostics and trade controls reachable at ${width}px`, async () => {
    await withPage(width, async (page) => {
      const now = Date.now();
      const trades = [
        { id: 'one', symbol: 'BTCUSDT', direction: 'LONG', entry_ts: now-3600000, exit_ts: now-3000000, entry_price: 100, exit_price: 104, pnl: 40, pnl_pct: 0.4, rr: 2, qty: 10, exit_reason: 'TAKE_PROFIT' },
        { id: 'two', symbol: 'ETHUSDT', direction: 'SHORT', entry_ts: now-2000000, exit_ts: now-1000000, entry_price: 100, exit_price: 102, pnl: -20, pnl_pct: -0.2, rr: -1, qty: 10, exit_reason: 'STOP_LOSS' },
      ];
      let runs = 0;
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.copiedBacktest = text; } } });
      });
      await page.route('**/session/promotion-events**', (route) => route.fulfill({ json: [] }));
      await page.route('**/presets', (route) => route.fulfill({json: []}));
      await page.route('**/session/backtest/stream', (route) => {
        runs++;
        return route.fulfill({
          contentType: 'application/x-ndjson',
          body: JSON.stringify({ type: 'result', data: {
            startingBalance: 10000, endingBalance: 10020, totalTrades: 2, wins: 1, losses: 1,
            totalPnl: 20, pnlPct: 0.2, winRate: 50, profitFactor: 2, maxDrawdown: 20, maxDrawdownPct: 0.2,
            sharpeRatio: 0.24, expectancy: 10, avgWin: 40, avgLoss: 20, totalFees: 5, executionTimeMs: 20,
            trades, equityCurve: [{ timestamp: now-3600000, balance: 10000, equity: 10000 }, { timestamp: now-1000000, balance: 10020, equity: 10020 }],
            symbolPerformance: [{ symbol: 'BTCUSDT', totalTrades: 1, wins: 1, losses: 0, winRate: 100, totalPnl: 40, profitFactor: 2, isRecommended: true }],
          } }) + '\n',
        });
      });
      await page.goto(origin + ((width === 390 || width === 1533) ? '/tests/browser/fixture.html?screen=history#history?tab=backtest' : '/tests/browser/fixture.html?backtest'));
      if (width === 1533) await page.addStyleTag({content:'#root {margin-inline-start: 385px; width: calc(100% - 385px);}'});
      if (width < 768) await page.getByTestId('bt-workspace-setup').click();
      await page.getByRole('button', { name: 'Run Backtest' }).click();
      if (width < 768) {
        const overview = page.getByTestId('bt-workspace-overview');
        await page.getByTestId('bt-mobile-summary').waitFor();
        assert.equal(await overview.getAttribute('aria-current'), 'page');
        if (width === 390) await page.getByTestId('bt-mobile-workspace').getByRole('heading', { name:'4H MACD EMA9-21 Max2 Pullbacks (Paper) - Demo', exact:true }).waitFor();
        assert.equal(await page.getByTestId('bt-mobile-summary').getByText('1 trade', { exact: true }).count(), 1);
        assert.equal(await page.getByTestId('bt-workspace-trades').isEnabled(), true);
        assert.equal(await page.getByTestId('bt-results-toolbar').isVisible(), false);
        assert.equal(await page.getByText('Simulated Trade Log', {exact:true}).isVisible(), false);
        assert.equal(await page.getByText('Equity Curve', {exact:true}).isVisible(), true);
        assert.ok((await overview.boundingBox()).height >= 44);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        if (process.env.MOBILE_QA_SCREENSHOTS) await page.screenshot({path: `${process.env.MOBILE_QA_SCREENSHOTS}/overview-${width}.png`, fullPage: false});
        await page.getByTestId('bt-mobile-integrity-link').click();
        await page.getByTestId('bt-results-toolbar').waitFor();
        assert.equal(await page.getByText(/Legacy replay · funding/).isVisible(), true);
        assert.equal(await page.getByTestId('bt-mobile-summary').isVisible(), false);
        await page.getByTestId('bt-copy-bundle-btn').click();
        await page.waitForFunction(() => Boolean(window.copiedBacktest));
        const download = page.waitForEvent('download');
        await page.getByTestId('bt-download-bundle-btn').click();
        assert.match((await download).suggestedFilename(), /\.json$/);
        if (process.env.MOBILE_QA_SCREENSHOTS) await page.screenshot({path: `${process.env.MOBILE_QA_SCREENSHOTS}/analytics-${width}.png`, fullPage: false});
        await page.evaluate(() => window.scrollTo(0, 350));
        await page.waitForFunction(() => window.scrollY > 100);
        const navRect = await page.getByTestId('bt-mobile-workspace').boundingBox();
        assert.ok(navRect.y >= -1 && navRect.y <= 4, `workspace nav sticks while scrolling (y=${navRect.y})`);
        const analyticsScroll = await page.evaluate(() => window.scrollY);
        await page.getByTestId('bt-workspace-trades').click();
        const search = page.getByRole('textbox', {name:'Filter simulated trades'});
        await search.fill('ETH');
        await page.getByTestId('bt-workspace-overview').click();
        await page.getByTestId('bt-workspace-trades').click();
        assert.equal(await search.inputValue(), 'ETH', 'switching panes preserves trade search');
        await page.getByTestId('bt-workspace-analytics').click();
        await page.waitForFunction(y => Math.abs(window.scrollY-y) < 5, analyticsScroll);
        await page.getByTestId('bt-workspace-trades').click();
        if (process.env.MOBILE_QA_SCREENSHOTS) await page.screenshot({path: `${process.env.MOBILE_QA_SCREENSHOTS}/trades-${width}.png`, fullPage: false});
        await page.getByTestId('bt-workspace-setup').click();
        await page.getByTestId('bt-run-primary-btn').waitFor();
        if (process.env.MOBILE_QA_SCREENSHOTS) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({path: `${process.env.MOBILE_QA_SCREENSHOTS}/setup-${width}.png`, fullPage: false});
        }
        assert.equal(runs, 1, 'navigation did not restart a backtest');
        await page.getByTestId('bt-workspace-overview').click();
        await page.getByTestId('bt-mobile-summary').waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        await page.getByTestId('bt-workspace-runs').click();
        await page.getByText('Saved Backtests', {exact:true}).waitFor();
        // The persisted IDB copy survives refresh even if the smaller localStorage copy is missing.
        await page.waitForFunction(async () => {
          const record = await new Promise(resolve => {
            const req = indexedDB.open('momentum_backtest_history_db_v1', 1);
            req.onsuccess = () => {
              const db = req.result;
              const query = db.transaction('runs','readonly').objectStore('runs').get('history_v1');
              query.onsuccess = () => {db.close(); resolve(query.result);};
              query.onerror = () => {db.close(); resolve(null);};
            };
            req.onerror = () => resolve(null);
          });
          return Array.isArray(record) && record.length > 0;
        });
        await page.evaluate(() => localStorage.removeItem('momentum_backtest_history_v1'));
        await page.reload();
        await page.getByTestId('bt-mobile-summary').waitFor();
        assert.equal(await page.getByTestId('bt-workspace-overview').getAttribute('aria-current'), 'page');
        await page.getByTestId('bt-mobile-workspace').getByText('Saved result', {exact:true}).waitFor();
        assert.equal(runs, 1, 'refresh restored a stored result instead of running again');
        await page.getByTestId('bt-workspace-trades').click();
        await page.getByText('Simulated Trade Log', {exact:true}).waitFor();
      } else {
        const desktop = page.getByTestId('bt-desktop-workspace');
        await desktop.waitFor();
        await page.getByTestId('bt-desktop-summary').waitFor();
        assert.equal(await page.getByTestId('bt-desktop-overview').getAttribute('aria-current'),'page');
        assert.equal(await page.getByTestId('bt-mobile-workspace').isVisible(), false);
        assert.equal(await page.getByText('Simulated Trade Log', {exact:true}).isVisible(), false);
        assert.equal(await page.getByTestId('bt-results-toolbar').isVisible(), false);
        await page.getByText('Equity Curve', {exact:true}).waitFor();
        assert.equal(await page.locator('section[aria-labelledby="bt-step-strategy"]').isVisible(),false);
        if (process.env.DESKTOP_QA_SCREENSHOTS) await page.screenshot({path:`${process.env.DESKTOP_QA_SCREENSHOTS}/desktop-overview-${width}.png`});
        await page.getByTestId('bt-desktop-trades').click();
        await page.getByText('Simulated Trade Log', {exact:true}).waitFor();
        await page.getByText('Performance by Pair', {exact:true}).waitFor();
        assert.equal(await page.getByTestId('bt-desktop-summary').isVisible(),false);
        await page.getByTestId('bt-desktop-analytics').click();
        await page.getByTestId('bt-results-toolbar').waitFor();
        await page.getByTestId('bt-copy-bundle-btn').click();
        await page.waitForFunction(()=>Boolean(window.copiedBacktest));
        assert.equal(await page.getByTestId('bt-desktop-summary').isVisible(),false);
        await page.getByTestId('bt-desktop-all').click();
        await page.getByText('Equity Curve', {exact:true}).waitFor();
        await page.getByText('Simulated Trade Log', {exact:true}).waitFor();
        await page.getByTestId('bt-desktop-summary').waitFor();
        await page.getByTestId('bt-desktop-runs').click();
        await page.getByText('Saved Backtests',{exact:true}).waitFor();
        assert.equal(await page.getByTestId('bt-desktop-summary').isVisible(),false);
        await page.reload();
        await page.getByTestId('bt-desktop-summary').waitFor();
        assert.equal(runs,1,'desktop restore must not execute again');
        assert.equal(await page.getByTestId('bt-desktop-overview').getAttribute('aria-current'),'page');

      }
    });
  });
}


for (const [width, sidebar] of [[1024, 255], [1533, 385], [1920, 280]]) {
  test(`Desktop Backtest preset controls stay within their column at ${width}px with a sidebar`, async () => {
    await withPage(width, async page => {
      const name = 'Supertrend 1D 5pct SL 3R TP 1.5R Trail (1.0%) (Imported) Test Name Ending Alpha';
      const symbols = ['BTC','ETH','SOL','XRP','ADA','DOGE','BNB','LTC', ...Array.from({length:42}, (_,i)=>'PAIR'+i)].map(s=>s+'USDT');
      const config = {strategy_label:name, scan_interval:'1d', symbols, risk_pct_per_trade:0.5, sl_type:'fixed', sl_distance_pct:5, tp_mode:'fixed_rr', tp_ratio:3};
      await page.route('**/presets', route => route.fulfill({json: Array.from({length:60}, (_,i)=>({name:i ? name+' '+i : name,config}))}));
      await page.goto(origin + '/tests/browser/fixture.html?screen=history#history?tab=backtest');
      // Replicate the real sidebar consuming workspace width without changing the viewport breakpoint.
      await page.addStyleTag({content:`#root {margin-inline-start: ${sidebar}px; width: calc(100% - ${sidebar}px);}`});
      const strategy = page.locator('section[aria-labelledby="bt-step-strategy"]');
      const pairs = page.locator('section[aria-labelledby="bt-step-symbols"]');
      const settings = page.locator('section[aria-labelledby="bt-step-settings"]');
      await strategy.getByRole('button', {name: /Presets/}).click();
      const select = strategy.getByTestId('bt-preset-select');
      await select.waitFor();
      await select.click();
      await page.getByRole('menuitemradio').filter({has:page.getByText(name,{exact:true})}).first().click();
      const assertContained = async () => {
        for (const section of [strategy,pairs,settings]) {
        const clipped = await section.evaluate(el => {
          const rect = el.getBoundingClientRect();
          return [...el.querySelectorAll('button,input')].filter(b => {
            const r = b.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return false;
            return r.left < rect.left - 1 || r.right > rect.right + 1;
          }).map(b=>b.textContent.trim());
        });
        assert.deepEqual(clipped, [], 'Controls must be contained within their setup section');
        }
        const a = await strategy.boundingBox(), b = await pairs.boundingBox();
        assert.ok(a.x+a.width <= b.x+1 || a.y+a.height <= b.y+1, 'Strategy and pairs must not overlap');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1));
      };
      await pairs.getByText('50 selected',{exact:true}).waitFor();
      await pairs.getByRole('button',{name:'+42 more',exact:true}).waitFor();
      await assertContained();
      const selectedText = select.locator('span').filter({hasText: name}).last();
      const snapshotText = strategy.locator('.strategy-name').filter({hasText:name}).last();
      for (const locator of [selectedText,snapshotText]) {
        const layout = await locator.evaluate(el => {
          const r = el.getBoundingClientRect();
          const range = document.createRange(); range.selectNodeContents(el);
          return {whiteSpace:getComputedStyle(el).whiteSpace, fits:[...range.getClientRects()].every(line=>line.left>=r.left-1 && line.right<=r.right+1 && line.bottom<=r.bottom+2)};
        });
        assert.equal(layout.whiteSpace,'normal');
        assert.ok(layout.fits, 'Full preset identity should fit');
      }
      await strategy.getByTestId('bt-preset-mode-batch').click();
      await strategy.getByTestId('bt-batch-preset-picker').waitFor();
      await assertContained();
      await strategy.getByTestId('bt-preset-mode-single').click();
      await select.waitFor();
      await assertContained();
      if (process.env.DESKTOP_QA_SCREENSHOTS) await page.screenshot({path:`${process.env.DESKTOP_QA_SCREENSHOTS}/backtest-${width}.png`});
    });
  });
}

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
    await page.getByRole('tablist', { name: 'Strategy Navigation' }).getByRole('tab', { name: /^(Decisions|Decision Log|Log)/i }).click();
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
    await page.getByRole('tablist', { name: 'Strategy Navigation' }).getByRole('tab', { name: /^(Decisions|Decision Log|Log)/i }).click();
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

test('Returning from variant editing preserves authoritative base and sibling variants', async () => {
  await withPage(390, async page => {
    const base = '3 9 ema 1d';
    const variant = '4H MACD EMA9-21 Max2 Pullbacks (Paper)';
    const names = [base, 'First variant', 'Second variant', variant, 'New variant', 'Bulk variant'];
    await page.route('**/settings/keys', route => route.fulfill({json:{api_key:'configured-in-fixture'}}));
    await page.route('**/presets', route => route.fulfill({json: names.map(name => ({
      name, config:{strategy_label:name, trading_mode:'live', paper_mode:false, scan_interval:'4h',
        enabled_signals:['momentum_pct'], symbols:['BTCUSDT'], risk_pct_per_trade:0.5, sl_type:'pct', sl_distance_pct:3}
    }))}));
    await page.goto(origin + '/tests/browser/fixture.html?screen=variant-identity');
    await page.getByTestId('config-strategy-name').filter({hasText:'Variant #3'}).waitFor();
    await page.getByRole('tab',{name:'Presets',exact:true}).click();
    await page.getByRole('button',{name:'Done',exact:true}).first().click();
    const card = name => page.locator('[data-preset-runtime]').filter({has:page.getByRole('heading',{name,exact:true})});
    await card(variant).getByRole('button',{name:'Edit Variant',exact:true}).click();
    await page.getByTestId('config-strategy-name').filter({hasText:'Variant #3'}).waitFor();
    await page.getByRole('tab',{name:'Presets',exact:true}).click();
    await card(variant).getByRole('button',{name:'Remove variant '+variant,exact:true}).click();
    await page.getByTestId('config-strategy-name').filter({hasText:base}).waitFor();
    // Re-add the now-unattached, paused preset; its previous slot must not become the base.
    await card(variant).getByRole('button',{name:'+ Variant',exact:true}).click();
    await card(variant).getByRole('button',{name:'Edit Variant',exact:true}).click();
    await page.getByRole('button',{name:'Stage variant',exact:true}).click();
    await page.getByTestId('config-strategy-name').filter({hasText:base}).waitFor();
    assert.equal(await page.getByTestId('config-strategy-name').innerText(),base);
    // A protected, in-trade base must stay in its slot.
    assert.equal(await card(base).getByRole('button',{name:'+ Variant',exact:true}).count(),0);
    const others=page.getByTestId('preset-group-toggle-other');
    if (await others.count() && await others.getAttribute('aria-expanded') !== 'true') await others.click();
    await card('New variant').getByRole('button',{name:'+ Variant',exact:true}).click();
    await card(base).getByRole('button',{name:'Select '+base,exact:true}).click();
    await card('Bulk variant').getByRole('button',{name:'Select Bulk variant',exact:true}).click();
    await page.getByRole('button',{name:'Set as variants',exact:true}).click();
    await page.getByRole('button',{name:'Apply Changes',exact:true}).click();
    await page.waitForFunction(()=>window.savedVariantIdentity !== null).catch(async e => { throw new Error(e.message+'\n'+(await page.locator('body').innerText()).slice(-5000)); });
    const saved=await page.evaluate(()=>window.savedVariantIdentity);
    assert.equal(saved.strategy_label,base);
    assert.equal(saved.trading_mode,'live');
    assert.equal(saved.paper_mode,false);
    assert.deepEqual(saved.strategy_variants.map(v=>v.strategy_label), ['First variant','Second variant',variant,'New variant','Bulk variant']);
  });
});

for (const [root, warning] of [
  ['Stale base draft', 'Base Strategy Locked'],
  ['4H MACD EMA9-21 Max2 Pullbacks (Paper)', 'Duplicate Strategy Label'],
]) {
  test(`Unsafe variant draft cannot replace the live root: ${warning}`, async () => {
    await withPage(390, async page => {
      await page.route('**/settings/keys', route => route.fulfill({json:{api_key:'configured-in-fixture'}}));
      await page.route('**/presets', route => route.fulfill({json:[]}));
      await page.goto(origin + '/tests/browser/fixture.html?screen=variant-identity&positions=zero&root=' + encodeURIComponent(root));
      await page.getByTestId('config-strategy-name').filter({hasText:'Variant #3'}).waitFor();
      await page.getByRole('button',{name:'Apply Changes',exact:true}).click();
      await page.getByText(warning,{exact:true}).first().waitFor();
      assert.equal(await page.evaluate(()=>window.savedVariantIdentity),null);
    });
  });
}

test('Active session with zero positions keeps base name and replacement controls locked', async () => {
  await withPage(1533, async page => {
    const base='3 9 ema 1d';
    const variant='4H MACD EMA9-21 Max2 Pullbacks (Paper)';
    const names=[base,'First variant','Second variant',variant,'New variant'];
    await page.route('**/settings/keys', route => route.fulfill({json:{api_key:'configured-in-fixture'}}));
    await page.route('**/presets', route => route.fulfill({json:names.map(name=>({name,config:{
      strategy_label:name, trading_mode:'live', paper_mode:false, scan_interval:'4h', symbols:['BTCUSDT'],
       risk_pct_per_trade:0.5, sl_type:'pct', sl_distance_pct:3,
    }}))}));
    await page.goto(origin+'/tests/browser/fixture.html?screen=variant-identity&positions=zero&paused=1');
    await page.getByTestId('config-strategy-name').filter({hasText:'Variant #3'}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Promote',exact:true}).isDisabled(),true);
    await page.getByRole('button',{name:'Done',exact:true}).first().click();
    const others=page.getByTestId('preset-group-toggle-other');
    await others.waitFor();
    if (await others.getAttribute('aria-expanded') !== 'true') await others.click();
    const card = name => page.locator('[data-preset-runtime]').filter({has:page.getByRole('heading',{name,exact:true})});
    assert.equal(await card('New variant').getByRole('button',{name:'Base Locked',exact:true}).isDisabled(),true);
    assert.equal(await card('New variant').getByRole('button',{name:'+ Variant',exact:true}).isEnabled(),true);
    await page.getByRole('tab',{name:'Scanner',exact:true}).click();
    const label=page.locator('#smart-strategy-label-input');
    if (!(await label.isVisible())) await page.getByText('General & Smart Naming',{exact:true}).first().click();
    await label.waitFor();
    assert.equal(await label.getAttribute('readonly'),'');
    assert.equal(await label.inputValue(),base);
    assert.equal(await page.getByRole('button',{name:'Generate smart strategy name'}).count(),0);
    await page.getByRole('tab',{name:'Presets',exact:true}).click();
    await card('New variant').getByRole('button',{name:'+ Variant',exact:true}).click();
    await page.getByRole('button',{name:'Apply Changes',exact:true}).click();
    await page.waitForFunction(()=>window.savedVariantIdentity !== null);
    const payload=await page.evaluate(()=>window.savedVariantIdentity);
    assert.equal(payload.strategy_label,base);
    assert.equal(payload.trading_mode,'live');
    assert.ok(payload.strategy_variants.some(v=>v.strategy_label==='New variant'));
  });
});
