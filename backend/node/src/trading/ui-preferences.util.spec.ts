/// <reference types="jest" />
import {
  CONFIG_TAB_SECTION_DEFAULTS,
  validateAndNormalizeConfigSectionOrder,
  extractStoredConfigSectionOrder,
} from './ui-preferences.util';

describe('ui-preferences.util: ConfigModal section order validation & normalization', () => {
  it('normalizes valid tab orders, deduplicates, drops unknown section IDs, and appends missing defaults', () => {
    const normalized = validateAndNormalizeConfigSectionOrder({
      summary: ['summary_risk', 'summary_entry', 'summary_risk', 'unknown_legacy_id'],
      risk: ['risk_tp', 'risk_sl'],
    });

    expect(normalized.summary).toEqual([
      'summary_risk',
      'summary_entry',
      'summary_env',
      'summary_scan',
      'summary_exit',
    ]);
    expect(normalized.risk).toEqual([
      'risk_tp',
      'risk_sl',
      'risk_guards',
      'risk_martingale',
      'risk_temporal',
    ]);
    expect(normalized.scan).toEqual([...CONFIG_TAB_SECTION_DEFAULTS.scan]);
    expect(normalized.strategy).toEqual([...CONFIG_TAB_SECTION_DEFAULTS.strategy]);
    expect(normalized.env).toEqual([...CONFIG_TAB_SECTION_DEFAULTS.env]);
  });

  it('rejects non-objects, unknown tab keys, prototype-polluting keys, non-array values, oversized arrays, and invalid IDs', () => {
    expect(() => validateAndNormalizeConfigSectionOrder(null)).toThrow();
    expect(() => validateAndNormalizeConfigSectionOrder([])).toThrow();
    expect(() => validateAndNormalizeConfigSectionOrder({ unknown_tab: ['summary_env'] })).toThrow();

    const protoPayload = JSON.parse('{"__proto__":["summary_env"]}');
    expect(() => validateAndNormalizeConfigSectionOrder(protoPayload)).toThrow();

    expect(() => validateAndNormalizeConfigSectionOrder({ env: 'adv_env' })).toThrow();
    expect(() => validateAndNormalizeConfigSectionOrder({ env: Array(20).fill('adv_env') })).toThrow();
    expect(() => validateAndNormalizeConfigSectionOrder({ env: [123] })).toThrow();
    expect(() => validateAndNormalizeConfigSectionOrder({ env: [''] })).toThrow();
  });

  it('extractStoredConfigSectionOrder returns null when absent and normalizes stored jsonb tolerantly', () => {
    expect(extractStoredConfigSectionOrder(null)).toBeNull();
    expect(extractStoredConfigSectionOrder({})).toBeNull();
    expect(extractStoredConfigSectionOrder({ config_section_order: 'bad' })).toBeNull();

    const extracted = extractStoredConfigSectionOrder({
      config_section_order: {
        env: ['adv_capital', 'adv_env'],
        legacy_removed_tab: ['foo'],
      },
    });
    expect(extracted?.env).toEqual(['adv_capital', 'adv_env']);
    expect(extracted?.summary).toEqual([...CONFIG_TAB_SECTION_DEFAULTS.summary]);
  });
});
