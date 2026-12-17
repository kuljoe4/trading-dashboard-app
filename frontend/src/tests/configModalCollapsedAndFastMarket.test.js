import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readFileOrModuleTree } from './_readModuleTree.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('Config Modal Default Collapsed State & Fast Market Indications Verification', () => {
  const configModalPath = path.resolve(__dirname, '../components/ConfigModal.jsx');
  const dashboardPath = path.resolve(__dirname, '../views/DashboardView.jsx');
  const scannerOverlayPath = path.resolve(__dirname, '../components/ScannerOverlay.jsx');

  const configModalCode = readFileOrModuleTree(configModalPath);
  const dashboardCode = fs.readFileSync(dashboardPath, 'utf8');
  const overlayCode = fs.readFileSync(scannerOverlayPath, 'utf8');

  // Verify ConfigModal defaults openSectionId to null for fresh config creation and recentExpanded to false
  assert.ok(
    configModalCode.includes("const [openSectionId, setOpenSectionId] = useState(() => {") &&
    configModalCode.includes("return null;"),
    'ConfigModal must default openSectionId to null so fresh section panels are collapsed by default'
  );
  assert.ok(
    configModalCode.includes("const [activeGroupExpanded, setActiveGroupExpanded] = usePersistedFilter('presets_group_active_expanded', true);"),
    'ConfigModal must persist activeGroupExpanded with default true'
  );
  assert.ok(
    configModalCode.includes("const [recentExpanded, setRecentExpanded] = usePersistedFilter('presets_group_recent_expanded', false);"),
    'ConfigModal must initialize and persist recentExpanded to false by default'
  );
  assert.ok(
    configModalCode.includes("const [libraryExpanded, setLibraryExpanded] = usePersistedFilter('presets_group_other_expanded', false);"),
    'ConfigModal must initialize and persist libraryExpanded to false by default'
  );
  assert.ok(
    configModalCode.includes("data-testid={`preset-group-toggle-${group.id}`}") &&
    configModalCode.includes("onClick={handleToggleGroup}") &&
    configModalCode.includes("aria-expanded={isGroupOpen}") &&
    configModalCode.includes("expanded: recentExpanded") &&
    configModalCode.includes("expanded: libraryExpanded") &&
    configModalCode.includes("<SmoothCollapse isOpen={isGroupOpen} id={`preset-group-panel-${group.id}`}"),
    'ConfigModal preset group sections must wire clickable toggle headers and SmoothCollapse using recentExpanded and libraryExpanded'
  );

  // Verify DashboardView fast market expansion banner
  assert.ok(
    dashboardCode.includes("🔥 Fast Market Expansion"),
    'DashboardView ScannerPreview must render Fast Market Expansion banner when market activity is high'
  );

  // Verify ScannerOverlay fast market expansion alert bar and focus movers trigger
  assert.ok(
    overlayCode.includes("🔥 Fast Market Expansion"),
    'ScannerOverlay must render Fast Market Expansion alert bar when market regime is active'
  );
  assert.ok(
    overlayCode.includes("Focus Movers"),
    'ScannerOverlay fast market alert bar must include Focus Movers filter toggle'
  );
});

test('HistoryView Past Sessions Default Collapsed, Collapse All, Clickable Header, and Persistence', () => {
  const historyViewPath = path.resolve(__dirname, '../views/HistoryView.jsx');
  const smoothMotionPath = path.resolve(__dirname, '../components/ui/SmoothMotion.jsx');

  const historyCode = readFileOrModuleTree(historyViewPath);
  const smoothMotionCode = fs.readFileSync(smoothMotionPath, 'utf8');

  assert.ok(
    smoothMotionCode.includes("key={id || 'smooth-collapse-content'}"),
    'SmoothCollapse must provide an explicit key on motion.div inside AnimatePresence'
  );

  assert.ok(
    historyCode.includes("const [pastSessionsExpanded, setPastSessionsExpanded] = usePersistedFilter('history_past_sessions_expanded', false);"),
    'HistoryView must default Past Sessions to collapsed (false) and persist it in localStorage'
  );
  assert.ok(
    historyCode.includes("engineStorageKey('history_expanded_session_ids'") &&
    historyCode.includes('readPersistedJson(') &&
    historyCode.includes('writePersistedJson('),
    'HistoryView must persist expandedSessionIds per engine in localStorage'
  );
  assert.ok(
    historyCode.includes("const [orphansExpanded, setOrphansExpanded] = usePersistedFilter('history_orphans_expanded', false)"),
    'HistoryView must default orphansExpanded to false and persist it in localStorage'
  );
  assert.ok(
    historyCode.includes('data-testid="history-past-sessions-toggle"') &&
    historyCode.includes('onClick={handleTogglePastSessions}') &&
    historyCode.includes('aria-expanded={isPastSessionsOpen}') &&
    historyCode.includes('<SmoothCollapse isOpen={isPastSessionsOpen} id="history-past-sessions-panel"'),
    'HistoryView Past Sessions header must be clickable and toggle SmoothCollapse'
  );
  assert.ok(
    historyCode.includes('const handleCollapseAll = React.useCallback(() => {') &&
    historyCode.includes('persistExpandedSessionIds(empty);') &&
    historyCode.includes('setPastSessionsExpanded(false);') &&
    historyCode.includes('setOrphansExpanded(false);'),
    'HistoryView handleCollapseAll must collapse and persist sessions, Past Sessions, and orphans'
  );
  assert.ok(
    !historyCode.includes('href={`#/history?session=${session.id}`}'),
    'SessionGroup title must not swallow header clicks with a stopPropagation anchor link'
  );
});

