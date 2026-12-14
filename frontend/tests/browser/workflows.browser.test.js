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
