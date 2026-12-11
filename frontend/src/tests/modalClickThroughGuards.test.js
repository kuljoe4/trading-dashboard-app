import { test, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Modal & Toolbar Click-Through Regression Guards', () => {
  const configModalSource = fs.readFileSync(
    path.join(__dirname, '../components/ConfigModal.jsx'),
    'utf-8'
  );
  const inlineSearchSource = fs.readFileSync(
    path.join(__dirname, '../components/InlineExpandableSearch.jsx'),
    'utf-8'
  );
  const primitivesSource = fs.readFileSync(
    path.join(__dirname, '../components/ui/primitives.jsx'),
    'utf-8'
  );

  test('ConfigModal mobile keyboard Done/Prev/Next buttons run on onClick rather than onPointerDown to prevent click-through onto Patch/Paste footer buttons', () => {
    assert.ok(
      !configModalSource.includes('onPointerDown={(e) => { e.preventDefault(); dismissMobileKeyboard(); }}'),
      'Done button must not execute dismissMobileKeyboard() inside onPointerDown (causes unmount before click and click-through to Patch JSON)'
    );
    assert.ok(
      !configModalSource.includes('onPointerDown={(e) => { e.preventDefault(); stepFocusedField(-1); }}') &&
      !configModalSource.includes('onPointerDown={(e) => { e.preventDefault(); stepFocusedField(1); }}'),
      'Prev/Next accessory buttons must not trigger focus stepping inside onPointerDown'
    );

    const accessoryBarStart = configModalSource.indexOf('{/* Mobile Keyboard Accessory Bar:');
    const accessoryBarEnd = configModalSource.indexOf('aria-label="Patch Configuration with Partial JSON"', accessoryBarStart);
    assert.ok(accessoryBarStart !== -1 && accessoryBarEnd !== -1, 'Expected accessory bar and Patch button in ConfigModal footer');

    const footerSlice = configModalSource.slice(accessoryBarStart, accessoryBarEnd + 160);
    assert.match(footerSlice, /onMouseDown=\{\(e\) => \{ e\.preventDefault\(\); \}\}/);
    assert.match(footerSlice, /onClick=\{\(e\) => \{\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*dismissMobileKeyboard\(\);/);
    assert.match(footerSlice, /footerUtilityShielded && "pointer-events-none"/);
    assert.match(footerSlice, /if \(isFooterActionShielded\(\)\)[\s\S]*openPatchOverlay\(\)/);
    assert.match(footerSlice, /if \(isFooterActionShielded\(\)\)[\s\S]*handlePasteConfig\(\)/);
  });

  test('ConfigModal dismissMobileKeyboard shields footer utility row and defers hiding accessory bar past active click event', () => {
    const dismissStart = configModalSource.indexOf('const dismissMobileKeyboard = React.useCallback');
    const dismissEnd = configModalSource.indexOf('const [expandedHelpMap', dismissStart);
    assert.ok(dismissStart !== -1 && dismissEnd !== -1);

    const dismissBody = configModalSource.slice(dismissStart, dismissEnd);
    assert.match(dismissBody, /footerClickShieldUntilRef\.current = Date\.now\(\) \+/);
    assert.match(dismissBody, /setFooterUtilityShielded\(true\)/);
    assert.match(dismissBody, /requestAnimationFrame\(hideAccessoryBar\)/);
  });

  test('ConfigModal primary action guards focusout layout shift during pointer press and cleans up on pointerup/pointercancel', () => {
    assert.match(configModalSource, /primaryActionPointerDownRef\.current = true/);
    assert.match(configModalSource, /if \(primaryActionPointerDownRef\.current\) return;/);
    assert.match(configModalSource, /window\.addEventListener\('pointerup', releasePrimaryPress, \{ once: true \}\)/);
    assert.match(configModalSource, /window\.addEventListener\('pointercancel', releasePrimaryPress, \{ once: true \}\)/);
  });

  test('InlineSearchBar prevents empty-blur premature unmount and click-through when tapping Done/Cancel or Clear', () => {
    assert.match(inlineSearchSource, /const suppressBlurCloseRef = useRef\(false\)/);
    assert.match(inlineSearchSource, /const blurCloseTimerRef = useRef\(null\)/);
    assert.match(inlineSearchSource, /const armSuppressBlurClose = \(\) =>/);
    assert.match(inlineSearchSource, /if \(suppressBlurCloseRef\.current\) return;/);
    assert.match(inlineSearchSource, /blurCloseTimerRef\.current = setTimeout\(/);
    assert.match(inlineSearchSource, /data-testid=\{doneTestId\}[\s\S]*onMouseDown=\{\(e\) => \{\s*e\.preventDefault\(\);\s*armSuppressBlurClose\(\);/);
    assert.match(inlineSearchSource, /onClick=\{handleCloseClick\}/);
  });

  test('Btn and CopyButton default to type="button" to prevent accidental form submission', () => {
    assert.match(primitivesSource, /export const Btn = React\.forwardRef\(\(\{[^}]*type = "button"/);
    assert.match(primitivesSource, /export const CopyButton = React\.memo\([\s\S]*?<button\s+type="button"/);
  });
});
