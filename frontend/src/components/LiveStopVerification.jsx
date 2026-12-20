import React, { useEffect, useState } from 'react'
import { sessionAPI } from '../api/client'
import { useTradingStore } from '../store/trading'
import { Tooltip } from './ui/primitives'

const labels = {
  verified: 'Full stop coverage',
  partial: 'Check quantity',
  missing: 'Stop missing',
  unknown: 'Unverified',
}

export function LiveStopVerification() {
  const sessionId = useTradingStore(s => s.strategyId)
  const connected = useTradingStore(s => s.wsStatus === 'live')
  const update = useTradingStore(s => s.stopVerification)
  const [snapshot, setSnapshot] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    sessionAPI.stopVerification(controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) {
        setError('')
        setSnapshot(data || null)
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError('Unable to load the last stop check.')
    })
    return () => controller.abort()
  }, [sessionId, connected])

  const report = update?.sessionId === sessionId && update?.report?.checkedAt > (snapshot?.checkedAt || 0)
    ? update.report : snapshot
  async function verify() {
    setBusy(true)
    setError('')
    try {
      const { data } = await sessionAPI.verifyStops()
      setSnapshot(data)
    } catch {
      setError('Verification failed. Check Binance directly.')
    } finally {
      setBusy(false)
    }
  }
  const warning = !connected ? 'Dashboard disconnected. Results may be outdated.' : error || report?.warning
  return (
    <section aria-label="Binance stop verification" className="rounded-xl border border-border bg-surface p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tooltip content="Checks Binance standard and conditional orders against Live positions from the account stream. Only a matching closing stop covering the whole position qualifies. No orders are changed.">
          <span tabIndex={0} className="font-semibold underline decoration-dotted underline-offset-4">Binance stop coverage</span>
        </Tooltip>
        <button type="button" disabled={busy} onClick={verify} className="rounded-lg border border-border px-3 py-2 text-accent disabled:opacity-60">
          {busy ? 'Checking…' : 'Verify stops'}
        </button>
      </div>
      <div aria-live="polite">
        {report?.accountWarning && <p className="text-amber-500">{report.accountWarning}</p>}
        {warning && <p className="text-amber-500">{warning}</p>}
        <p className="text-xs text-dim my-1">{report
          ? 'Snapshot · ' + new Date(report.checkedAt).toLocaleString() + ' · 15s refresh limit'
          : 'Awaiting the first Live check'}</p>
        {report?.positions?.length === 0 && !warning && !report?.accountWarning && <p>No open positions reported.</p>}
        {report?.positions?.map(row => (
          <div key={row.symbol} className="flex flex-wrap justify-between gap-2 border-t border-border py-2">
            <span>{row.symbol} · {row.amount > 0 ? 'Long' : 'Short'} · {Math.abs(row.amount)}</span>
            <span className={row.status === 'verified' && !warning ? 'text-emerald-500' : 'text-amber-500'}>
              {warning ? 'Unverified' : labels[row.status]}{!warning && row.trigger ? ' @ ' + row.trigger : ''}
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}
