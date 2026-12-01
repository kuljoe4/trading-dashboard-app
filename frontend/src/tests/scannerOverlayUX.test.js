import { fileURLToPath } from 'node:url';
import test from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('ScannerRow interactive element includes dynamic aria-label and high-contrast focus-visible ring', () => {
  const filePath = path.resolve(__dirname, '../components/ScannerOverlay.jsx')
  const content = fs.readFileSync(filePath, 'utf8')

  // Verify ScannerRow includes dynamic aria-label
  assert.ok(
    content.includes('aria-label={`Toggle details for ${opp.symbol}, ${isLong ? \'Long\' : \'Short\'} ${Math.abs(opp.pct || 0).toFixed(2)}%, score ${Number(opp.score || 0).toFixed(0)}, status ${status.label}`}'),
    'ScannerRow interactive row should specify dynamic aria-label detailing symbol, direction, change %, score, and status'
  )

  // Verify focus-visible ring styles are present on the interactive row container
  assert.ok(
    content.includes('focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset focus-visible:outline-none'),
    'ScannerRow interactive row container must apply high-contrast inset focus-visible ring styles for keyboard navigation'
  )
})

test('ScannerOverlay utility controls and close button include explicit focus-visible rings and button semantics', () => {
  const filePath = path.resolve(__dirname, '../components/ScannerOverlay.jsx')
  const content = fs.readFileSync(filePath, 'utf8')

  // Verify utility controls apply theme-aligned focus-visible ring
  assert.ok(
    content.includes('focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none'),
    'ScannerOverlay utility controls must apply theme-aligned focus-visible ring'
  )

  // Verify close scanner button includes explicit type="button" and cursor-pointer
  assert.ok(
    content.includes('aria-label="Close scanner"') && content.includes('type="button"'),
    'Close scanner button must specify type="button"'
  )

  // Verify search input is removed for clean UI per user requirement
  assert.ok(
    !content.includes('placeholder="Search..."'),
    'ScannerOverlay header must have search input removed for a clean UI'
  )
})

test('ScannerOverlay mobile header prevents badge/dropdown overlap and viewport edge clipping across all dropdowns', () => {
  const filePath = path.resolve(__dirname, '../components/ScannerOverlay.jsx')
  const content = fs.readFileSync(filePath, 'utf8')

  assert.ok(
    content.includes('<div className="sm:relative min-w-0 flex-1 sm:flex-initial shrink" ref={dropdownRef}>') &&
    content.includes('w-full sm:w-auto max-w-full min-w-0 overflow-hidden'),
    'StrategySelectorDropdown wrapper must allow shrinking with bounded button overflow so mobile header controls never collide'
  )

  assert.ok(
    content.includes('absolute inset-x-2.5 sm:inset-x-auto sm:left-0 top-full mt-1.5 sm:w-[360px]') &&
    content.includes('max-h-[min(320px,56vh)]'),
    'Strategy selector listbox must inset symmetrically on mobile without clipping horizontally or vertically'
  )

  assert.ok(
    content.includes("isStrategyPaused ? 'PAUSED' : formatGateBadgeLabel(currentGateState)"),
    'ScannerOverlay Row 1 gate indicator must use formatGateBadgeLabel consistently instead of duplicating mismatched labels'
  )

  assert.ok(
    content.includes('absolute inset-x-2.5 sm:inset-x-auto sm:left-0 top-full mt-1.5 sm:w-64'),
    'DiscoveryModeDropdown menu must inset within drawer bounds on mobile so it never clips off the left edge'
  )

  assert.ok(
    content.includes('absolute inset-x-2.5 sm:inset-x-auto sm:left-0 top-full mt-1 sm:w-60 max-h-56 overflow-y-auto') &&
    content.includes('<div className="flex items-center gap-1 sm:gap-1.5 min-w-0 flex-1 md:flex-none">'),
    'StrategyWatchlistPicker must inset cleanly within row bounds without being clipped by overflow-hidden'
  )
})

test('ScannerOverlay All / Volume / Gainers / Losers filter is strictly read-only and accurately filters and sorts', () => {
  const filePath = path.resolve(__dirname, '../components/ScannerOverlay.jsx')
  const content = fs.readFileSync(filePath, 'utf8')

  const handlerMatch = content.match(/const handleSelectDiscoveryMode = React\.useCallback\([\s\S]*?\}, \[\]\);/)
  assert.ok(handlerMatch, 'handleSelectDiscoveryMode must exist as a read-only callback')
  assert.ok(
    !handlerMatch[0].includes('patchConfig'),
    'handleSelectDiscoveryMode must NOT mutate live strategy config via patchConfig'
  )
  assert.ok(
    handlerMatch[0].includes("setSortBy('vol_desc')") &&
    handlerMatch[0].includes("setSortBy('pct_desc')") &&
    handlerMatch[0].includes("setSortBy('pct_asc')") &&
    handlerMatch[0].includes("setSortBy('score')"),
    'handleSelectDiscoveryMode must align sortBy immediately for volume, gainers, losers, and all'
  )

  assert.ok(
    content.includes('.filter(r => (r.pct || 0) > 0)') &&
    content.includes('.filter(r => (r.pct || 0) < 0)'),
    'Top Gainers must filter positive movers (> 0) and Top Losers must filter negative movers (< 0)'
  )

  assert.ok(
    content.includes('View Filter · Read-Only'),
    'Dropdown header must clearly indicate Read-Only View Filter semantics'
  )
})


