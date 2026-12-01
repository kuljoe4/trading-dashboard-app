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

test('ScannerOverlay mobile header prevents badge/dropdown overlap and strategy menu text clipping', () => {
  const filePath = path.resolve(__dirname, '../components/ScannerOverlay.jsx')
  const content = fs.readFileSync(filePath, 'utf8')

  assert.ok(
    content.includes('<div className="relative min-w-0 shrink" ref={dropdownRef}>') &&
    content.includes('max-w-full min-w-0 overflow-hidden'),
    'StrategySelectorDropdown wrapper must allow shrinking with bounded button overflow so mobile header controls never collide'
  )

  assert.ok(
    content.includes('w-[min(340px,calc(100vw-32px))] sm:w-[360px]') &&
    content.includes('max-h-[min(320px,56vh)]'),
    'Strategy selector listbox must size responsively on mobile without clipping bottom options'
  )

  assert.ok(
    content.includes("isStrategyPaused ? 'PAUSED' : formatGateBadgeLabel(currentGateState)"),
    'ScannerOverlay Row 1 gate indicator must use formatGateBadgeLabel consistently instead of duplicating mismatched labels'
  )

  assert.ok(
    content.includes('absolute right-0 top-full mt-1.5 w-56 max-w-[calc(100vw-24px)]'),
    'DiscoveryModeDropdown menu must anchor from right-0 within viewport bounds on mobile'
  )
})

