import React from 'react'
import { Briefcase, Lock, TrendingUp, XCircle } from 'lucide-react'
import {
  CollapsibleSection,
  EnvironmentButton,
  InfoDropdownBox,
  InfoHelpButton,
} from '../ConfigPrimitives'

export function EnvTab({
  cfg,
  expandedHelpMap,
  getSectionErrorInfo,
  handleModeSelect,
  isEdit,
  modeWarning,
  onClose,
  openSectionId,
  orderSectionEntries,
  renderField,
  selectedEngine,
  setOpenSectionId,
  toggleHelpKey,
}) {
  return (
          <div
            id="config-panel-env"
            role="tabpanel"
            aria-labelledby="config-tab-env"
            className="flex flex-col gap-4 lg:gap-6 animate-in fade-in duration-300"
          >
            {orderSectionEntries('env', {
            adv_env: (
            <CollapsibleSection
              id="adv_env"
              icon={Briefcase}
              title="Execution Environment"
              subtitle="Paper: Simulated · Testnet: Demo API · Live: Real Capital · Backtest: Historical Test"
              isOpen={openSectionId === 'adv_env'}
              onToggle={() => setOpenSectionId(openSectionId === 'adv_env' ? null : 'adv_env')}
              {...getSectionErrorInfo('adv_env')}
            >
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {['paper', 'testnet', 'live', 'backtest'].map(m => (
                  <EnvironmentButton
                    key={m}
                    mode={m}
                    isSelected={selectedEngine ? selectedEngine === m : cfg.trading_mode === m || (m === 'paper' && cfg.paper_mode && !cfg.trading_mode)}
                    onClick={handleModeSelect}
                    disabled={selectedEngine ? m !== selectedEngine : isEdit && m !== cfg.trading_mode}
                  />
                ))}
              </div>
              {isEdit && (
                <div className="mt-3 p-2.5 bg-accent/10 border border-accent/20 rounded-lg flex flex-col gap-1.5 text-xs text-text-muted">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Lock size={13} className="text-accent shrink-0" />
                      <span className="font-bold text-text-primary truncate">
                        Execution Mode Fixed ({cfg.trading_mode ? cfg.trading_mode.toUpperCase() : 'PAPER'})
                      </span>
                    </div>
                    <InfoHelpButton
                      open={!!expandedHelpMap.env_mode_fixed}
                      onToggle={() => toggleHelpKey('env_mode_fixed')}
                      label="Execution Mode Fixed"
                    />
                  </div>
                  {expandedHelpMap.env_mode_fixed && (
                    <InfoDropdownBox>
                      Trading mode ({cfg.trading_mode ? cfg.trading_mode.toUpperCase() : 'PAPER'}) is fixed while this session is running. Strategy parameters hot-reload dynamically on save.
                    </InfoDropdownBox>
                  )}
                </div>
              )}
              {modeWarning && (
                <div className="mt-4 p-3 bg-orange/10 border border-orange/30 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 animate-in slide-in-from-top">
                  <div className="flex items-start gap-2.5">
                    <XCircle size={16} className="text-orange mt-0.5 flex-shrink-0" />
                    <div className="text-xs text-orange">{modeWarning}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => { onClose?.(); window.location.hash = '#/settings'; }}
                    className="px-3 py-1.5 rounded-lg bg-orange/15 hover:bg-orange/25 border border-orange/30 text-[11px] font-bold text-orange whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    Open Settings →
                  </button>
                </div>
              )}
            </CollapsibleSection>
            ),

            adv_capital: (
            <CollapsibleSection
              id="adv_capital"
              icon={TrendingUp}
              title="Initial Capital"
              subtitle="Starting balance for sessions"
              isOpen={openSectionId === 'adv_capital'}
              onToggle={() => setOpenSectionId(openSectionId === 'adv_capital' ? null : 'adv_capital')}
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
                {renderField('Paper Balance ($)', 'paper_starting_balance', 'number', null, { min: 0 })}
                {renderField('Demo Balance ($)', 'testnet_starting_balance', 'number', null, { min: 0, placeholder: '10000' })}
                {renderField('Live Balance ($)', 'live_starting_balance', 'number', null, { min: 0 })}
              </div>
            </CollapsibleSection>
            ),
            })}
          </div>
  );
}

export default EnvTab;
