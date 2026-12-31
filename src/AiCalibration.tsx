import { useState } from 'react'
import { useAction, useQuery } from 'convex/react'
import { api } from '../convex/_generated/api'

const calibrationApi = (api as any).aiCalibration

type Configuration = { configured: boolean; keyLabel?: string; updatedAt?: number; lastValidatedAt?: number; model: string }
type Usage = { inputTokens?: number; outputTokens?: number; totalTokens?: number; costUsd?: number; generationId?: string }
type Run = { id: string; model: string; status: 'completed' | 'failed'; usage?: Usage; createdAt: number }
type Totals = { completedRequests: number; failedRequests: number; usageReportedRequests: number; tokenReportedRequests: number; inputTokenReportedRequests: number; outputTokenReportedRequests: number; totalTokenReportedRequests: number; costReportedRequests: number; inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number; updatedAt: number }
type Summary = { totals: Totals; recent: Run[] }
type UsageSnapshot = {
  usage?: number; usageDaily?: number; usageWeekly?: number; usageMonthly?: number
  byokUsage?: number; byokUsageDaily?: number; byokUsageWeekly?: number; byokUsageMonthly?: number
  limit?: number; limitRemaining?: number; limitReset?: string
  effectiveBudget?: number; effectiveBudgetSpent?: number; effectiveBudgetRemaining?: number; effectiveBudgetReset?: string; effectiveBudgetResetAt?: string
  resetAt?: string; isFreeTier?: boolean; fetchedAt: number
}

const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 })
const count = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })

function money(value: number | undefined) { return value === undefined ? 'Unavailable' : usd.format(value) }
function number(value: number | undefined) { return value === undefined ? 'Unavailable' : count.format(value) }
function reported(value: number | undefined, reports: number, requests: number, format: (value: number | undefined) => string) {
  if (value === undefined || reports === 0) return 'Unavailable'
  return `${format(value)}${reports < requests ? ` (${reports}/${requests} runs reported)` : ''}`
}
function timestamp(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return 'Unavailable'
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}
function resetLabel(value: string | undefined) { return value ? value[0].toUpperCase() + value.slice(1) + ' reset' : 'No reset schedule reported' }
function errorMessage(error: unknown, fallback: string) { return error instanceof Error && error.message ? error.message : fallback }

export default function AiCalibration() {
  const configuration = useQuery(calibrationApi.configuration, {}) as Configuration | undefined
  const summary = useQuery(calibrationApi.usageSummary, {}) as Summary | undefined
  const saveKey = useAction(calibrationApi.saveOpenRouterKey)
  const removeKey = useAction(calibrationApi.removeOpenRouterKey)
  const refreshUsage = useAction(calibrationApi.openRouterUsage)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [usage, setUsage] = useState<UsageSnapshot | null>(null)
  const [usageError, setUsageError] = useState('')

  async function save() {
    setBusy(true); setError(''); setMessage(''); setConfirmRemoval(false)
    try {
      const result = await saveKey({ key }) as { keyLabel: string; lastValidatedAt: number; usage: UsageSnapshot }
      setKey(''); setUsage(result.usage); setMessage('OpenRouter key validated and saved securely.')
    } catch (reason) { setError(errorMessage(reason, 'Could not validate this key. The existing key was left unchanged.')) }
    finally { setBusy(false) }
  }

  async function remove() {
    setBusy(true); setError(''); setMessage('')
    try {
      await removeKey({})
      setUsage(null); setConfirmRemoval(false); setMessage('OpenRouter key removed. Chart analysis through OpenRouter is now unavailable.')
    } catch (reason) { setError(errorMessage(reason, 'Could not remove the OpenRouter key.')) }
    finally { setBusy(false) }
  }

  async function refresh() {
    setRefreshing(true); setUsageError('')
    try { setUsage(await refreshUsage({}) as UsageSnapshot) }
    catch (reason) { setUsageError(errorMessage(reason, 'Could not load OpenRouter key usage. Try again.')) }
    finally { setRefreshing(false) }
  }

  const totals = summary?.totals
  const totalRequests = (totals?.completedRequests ?? 0) + (totals?.failedRequests ?? 0)
  const openRouterFields = [
    { label: 'All time', value: usage?.usage },
    { label: 'Today', value: usage?.usageDaily },
    { label: 'This week', value: usage?.usageWeekly },
    { label: 'This month', value: usage?.usageMonthly },
  ]

  return <div className="page-content ai-calibration-page">
    <div className="page-heading"><div><h1>AI calibration</h1><p>Manage shared chart analysis and keep an eye on provider usage.</p></div><span className={`calibration-status ${configuration?.configured ? 'is-ready' : ''}`}><i aria-hidden="true"/>{configuration === undefined ? 'Checking setup' : configuration.configured ? 'OpenRouter ready' : 'Key required'}</span></div>

    <section className="panel calibration-key-section" aria-labelledby="calibration-key-title">
      <div className="calibration-section-heading"><div><h2 id="calibration-key-title">Shared OpenRouter key</h2><p>Used by chart analysis for signed-in journal users. The key is validated before replacement and stays encrypted on the server.</p></div><span className="calibration-model">{configuration?.model ?? 'openai/gpt-5.6-luna'}</span></div>
      {configuration?.configured && <div className="calibration-key-state"><div><span>Saved credential</span><strong>{configuration.keyLabel ?? 'OpenRouter key saved'}</strong></div><div><span>Last validated</span><strong>{timestamp(configuration.lastValidatedAt)}</strong></div><div><span>Updated</span><strong>{timestamp(configuration.updatedAt)}</strong></div></div>}
      <form className="calibration-key-form" onSubmit={(event) => { event.preventDefault(); void save() }}>
        <label htmlFor="openrouter-key">{configuration?.configured ? 'Replace API key' : 'OpenRouter API key'}<input id="openrouter-key" type="password" autoComplete="new-password" spellCheck={false} maxLength={512} value={key} onChange={(event) => setKey(event.target.value)} placeholder={configuration?.configured ? 'Enter a new key to rotate' : 'Paste an inference API key'} disabled={busy}/></label>
        <button className="button button-primary" type="submit" disabled={busy || !key.trim()}>{busy ? 'Validating…' : configuration?.configured ? 'Validate and rotate' : 'Validate and save'}</button>
      </form>
      <p className="calibration-key-note">Use an OpenRouter inference key. Management keys cannot run chart analysis. The plaintext is never shown again after saving.</p>
      {configuration?.configured && <div className="calibration-remove-row">{confirmRemoval ? <><span>Removing it will stop OpenRouter chart analysis for everyone.</span><button type="button" className="button button-quiet" disabled={busy} onClick={() => setConfirmRemoval(false)}>Keep key</button><button type="button" className="button button-danger" disabled={busy} onClick={() => { void remove() }}>{busy ? 'Removing…' : 'Confirm removal'}</button></> : <button type="button" className="text-button calibration-remove" disabled={busy} onClick={() => { setMessage(''); setError(''); setConfirmRemoval(true) }}>Remove shared key</button>}</div>}
      {message && <p className="calibration-message" role="status">{message}</p>}{error && <p className="calibration-error" role="alert">{error}</p>}
    </section>

    <div className="calibration-usage-grid">
      <section className="panel calibration-usage-section" aria-labelledby="openrouter-usage-title">
        <div className="calibration-section-heading"><div><h2 id="openrouter-usage-title">OpenRouter key usage</h2><p>Usage reported for this API key, which may include activity outside SidePrint.</p></div><button type="button" className="button button-quiet" disabled={!configuration?.configured || refreshing} onClick={() => { void refresh() }}>{refreshing ? 'Refreshing…' : 'Refresh usage'}</button></div>
        {usageError && <p className="calibration-error" role="alert">{usageError}</p>}
        {!configuration?.configured ? <p className="calibration-empty">Save an OpenRouter key to view its reported spend and limits.</p> : !usage && !refreshing ? <p className="calibration-empty">Usage has not been loaded yet. Refresh to request current key totals from OpenRouter.</p> : <>
          <dl className="calibration-stat-list">{openRouterFields.map((field) => <div className="calibration-stat-row" key={field.label}><dt>{field.label}</dt><dd>{money(field.value)}</dd></div>)}</dl>
          <div className="calibration-budget-block"><h3>Key limit</h3><dl className="calibration-stat-list"><div className="calibration-stat-row"><dt>Remaining</dt><dd>{money(usage?.limitRemaining)}</dd></div><div className="calibration-stat-row"><dt>Limit</dt><dd>{money(usage?.limit)}</dd></div><div className="calibration-stat-row"><dt>Reset schedule</dt><dd>{usage ? resetLabel(usage.limitReset) : 'Unavailable'}</dd></div></dl></div>
          <div className="calibration-budget-block"><h3>Effective budget</h3><dl className="calibration-stat-list"><div className="calibration-stat-row"><dt>Spent</dt><dd>{money(usage?.effectiveBudgetSpent)}</dd></div><div className="calibration-stat-row"><dt>Remaining</dt><dd>{money(usage?.effectiveBudgetRemaining)}</dd></div><div className="calibration-stat-row"><dt>Budget</dt><dd>{money(usage?.effectiveBudget)}</dd></div><div className="calibration-stat-row"><dt>Reset</dt><dd>{usage?.effectiveBudgetReset ? resetLabel(usage.effectiveBudgetReset) : 'Unavailable'}</dd></div></dl></div>
          <p className="calibration-updated">{usage ? `Last refreshed ${timestamp(usage.fetchedAt)}${usage.resetAt ? ` · Usage reset ${timestamp(Date.parse(usage.resetAt))}` : ''}${usage.effectiveBudgetResetAt ? ` · Budget resets ${timestamp(Date.parse(usage.effectiveBudgetResetAt))}` : ''}` : 'Refreshing current key usage…'}</p>
        </>}
      </section>

      <section className="panel calibration-usage-section" aria-labelledby="sideprint-usage-title">
        <div className="calibration-section-heading"><div><h2 id="sideprint-usage-title">SidePrint analysis usage</h2><p>Chart analysis requests recorded by this journal.</p></div></div>
        {summary === undefined ? <p className="calibration-empty" role="status">Loading recorded requests…</p> : <>
          <dl className="calibration-stat-list"><div className="calibration-stat-row"><dt>Completed requests</dt><dd>{number(totals?.completedRequests)}</dd></div><div className="calibration-stat-row"><dt>Failed requests</dt><dd>{number(totals?.failedRequests)}</dd></div><div className="calibration-stat-row"><dt>Input tokens</dt><dd>{reported(totals?.inputTokens, totals?.inputTokenReportedRequests ?? 0, totalRequests, number)}</dd></div><div className="calibration-stat-row"><dt>Output tokens</dt><dd>{reported(totals?.outputTokens, totals?.outputTokenReportedRequests ?? 0, totalRequests, number)}</dd></div><div className="calibration-stat-row"><dt>Total tokens</dt><dd>{reported(totals?.totalTokens, totals?.totalTokenReportedRequests ?? 0, totalRequests, number)}</dd></div><div className="calibration-stat-row"><dt>Reported cost</dt><dd>{reported(totals?.costUsd, totals?.costReportedRequests ?? 0, totalRequests, money)}</dd></div></dl>
          <p className="calibration-updated">Cost and token totals include only values returned by the provider; SidePrint does not estimate them.</p>
        </>}
      </section>
    </div>

    <section className="panel calibration-runs" aria-labelledby="calibration-runs-title">
      <div className="calibration-section-heading"><div><h2 id="calibration-runs-title">Recent analysis runs</h2><p>Latest provider responses, including requests that failed or whose suggestions were discarded.</p></div><span className="calibration-count">{summary ? `${summary.recent.length} shown` : 'Loading'}</span></div>
      {summary === undefined ? <p className="calibration-empty" role="status">Loading recent runs…</p> : summary.recent.length === 0 ? <p className="calibration-empty">No chart analysis runs have been recorded yet.</p> : <div className="table-scroll"><table className="calibration-run-table"><thead><tr><th>When</th><th>Model served</th><th>Result</th><th>Input</th><th>Output</th><th>Reported cost</th></tr></thead><tbody>{summary.recent.map((run) => <tr key={run.id}><td>{timestamp(run.createdAt)}</td><td>{run.model}</td><td><span className={`calibration-run-status ${run.status}`}>{run.status === 'completed' ? 'Completed' : 'Failed'}</span></td><td>{number(run.usage?.inputTokens)}</td><td>{number(run.usage?.outputTokens)}</td><td>{money(run.usage?.costUsd)}</td></tr>)}</tbody></table></div>}
    </section>
  </div>
}
