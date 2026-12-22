import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paginateItems } from '../utils/pagination.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Trade History Pagination', () => {
  test('paginateItems handles empty lists, page clamping, and partial final pages', () => {
    const empty = paginateItems([], 3, 20);
    assert.deepEqual(empty.items, []);
    assert.equal(empty.page, 1);
    assert.equal(empty.totalPages, 1);
    assert.equal(empty.startItem, 0);
    assert.equal(empty.endItem, 0);
    assert.equal(empty.hasPrev, false);
    assert.equal(empty.hasNext, false);

    const sample = Array.from({ length: 45 }, (_, i) => ({ id: `t-${i + 1}` }));

    const p1 = paginateItems(sample, 1, 20);
    assert.equal(p1.items.length, 20);
    assert.equal(p1.items[0].id, 't-1');
    assert.equal(p1.items[19].id, 't-20');
    assert.equal(p1.totalPages, 3);
    assert.equal(p1.startItem, 1);
    assert.equal(p1.endItem, 20);
    assert.equal(p1.hasPrev, false);
    assert.equal(p1.hasNext, true);

    const p3 = paginateItems(sample, 99, 20);
    assert.equal(p3.page, 3);
    assert.equal(p3.items.length, 5);
    assert.equal(p3.items[0].id, 't-41');
    assert.equal(p3.items[4].id, 't-45');
    assert.equal(p3.startItem, 41);
    assert.equal(p3.endItem, 45);
    assert.equal(p3.hasPrev, true);
    assert.equal(p3.hasNext, false);

    const pLow = paginateItems(sample, 0, 20);
    assert.equal(pLow.page, 1);
  });

  test('SimplifiedHistoryView, SessionGroup, and HistoryView wire true PaginationBar controls', () => {
    const simplifiedSrc = fs.readFileSync(
      path.join(__dirname, '../components/simplified/SimplifiedHistoryView.jsx'),
      'utf-8'
    );
    assert.ok(simplifiedSrc.includes('PaginationBar'), 'SimplifiedHistoryView uses PaginationBar');
    assert.ok(simplifiedSrc.includes('paginateItems'), 'SimplifiedHistoryView slices trades by page');

    const sessionSrc = fs.readFileSync(
      path.join(__dirname, '../views/history/SessionGroup.jsx'),
      'utf-8'
    );
    assert.ok(sessionSrc.includes('PaginationBar'), 'SessionGroup uses PaginationBar');
    assert.ok(sessionSrc.includes('paginateItems'), 'SessionGroup paginates trades instead of dumping all');
    assert.ok(!sessionSrc.includes('Show All {filteredTrades.length} Trades'), 'SessionGroup no longer dumps all trades at once');

    const historySrc = fs.readFileSync(
      path.join(__dirname, '../views/HistoryView.jsx'),
      'utf-8'
    );
    assert.ok(historySrc.includes('standalone-trades-pagination'), 'HistoryView paginates standalone orphan trades');
  });
});
