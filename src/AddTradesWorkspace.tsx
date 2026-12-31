import { useEffect, useMemo, useState } from 'react'
import { useQuery } from 'convex/react'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { columns, parseCsv, previewCsv, suggestMapping } from './application/tradeImport'
import type { Column, Mapping } from './application/tradeImport'
import { saveTrades } from './application/journal'
import { useBackend } from './Backend'
import { enrichedTrades } from './lib/analytics'
import type { TradeInput } from './domain/trade'
import AiReviewWorkspace from './AiReviewWorkspace'
import CurrentExecutionWorkspace from './CurrentExecutionWorkspace'
import ExecutionPlans from './ExecutionPlans'
import type { ExecutionPlanContent } from './domain/executionPlan'

const labels: Record<Column, string> = { date: 'Entry date (YYYY-MM-DD)', exitDate: 'Exit date (optional)', pair: 'Pair', side: 'Side', lots: 'Lots', entry: 'Entry price', exit: 'Exit price', entryTime: 'Entry time (UTC)', exitTime: 'Exit time (UTC)', commission: 'Commission (USD)', swap: 'Swap cost (USD)', setup: 'Strategy' }
const blankMapping = Object.fromEntries(columns.map((column) => [column, -1])) as Mapping
type EntryTab = 'ai_review' | 'pre_market' | 'current_execution'
type PlanStart = { planId: string; planVersionId: string; accountId?: string; content: ExecutionPlanContent }
const entryTabOrder: EntryTab[] = ['ai_review', 'pre_market', 'current_execution']

function moveEntryTab(event: React.KeyboardEvent<HTMLButtonElement>, current: EntryTab, setActiveTab: (tab: EntryTab) => void) {
  const currentIndex = entryTabOrder.indexOf(current)
  const nextIndex = event.key === 'ArrowRight' ? (currentIndex + 1) % entryTabOrder.length
    : event.key === 'ArrowLeft' ? (currentIndex + entryTabOrder.length - 1) % entryTabOrder.length
      : event.key === 'Home' ? 0
        : event.key === 'End' ? entryTabOrder.length - 1 : -1
  if (nextIndex < 0) return
  event.preventDefault()
  const next = entryTabOrder[nextIndex]
  setActiveTab(next)
  requestAnimationFrame(() => document.getElementById(`trade-tab-${next === 'ai_review' ? 'ai' : next === 'pre_market' ? 'plan' : 'execution'}`)?.focus())
}

export default function AddTradesWorkspace({ onViewTrades }: { onViewTrades: () => void }) {
  const backend = useBackend()
  const [accountName, setAccountName] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [rows, setRows] = useState<string[][]>([])
  const [mapping, setMapping] = useState<Mapping>(blankMapping)
  const [fileError, setFileError] = useState('')
  const [keepMatches, setKeepMatches] = useState(false)
  const [activeTab, setActiveTab] = useState<EntryTab>('ai_review')
  const [pendingPlanStart, setPendingPlanStart] = useState<PlanStart | null>(null)
  useEffect(() => { setKeepMatches(false) }, [backend.accountId])
  const reviews = useQuery(api.planImages.reviewQueue, backend.authenticated && backend.accountId ? { accountId: backend.accountId as Id<'tradingAccounts'> } : 'skip') as Array<{ reviewState: string }> | undefined
  const planRows = useQuery(api.executionPlans.list, backend.authenticated && backend.accountId ? { accountId: backend.accountId as Id<'tradingAccounts'>, workflowStage: 'pre_market' } : 'skip') as Array<{ status: string }> | undefined
  const positions = useQuery(api.journal.openPositions, backend.authenticated && backend.accountId ? { accountId: backend.accountId as Id<'tradingAccounts'> } : 'skip') as Array<{ id: string }> | undefined
  const preview = useMemo(() => {
    if (rows.length < 2) return { rows: [], error: '' }
    try { return { rows: previewCsv(rows, mapping, backend.realTrades), error: '' } }
    catch (error) { return { rows: [], error: error instanceof Error ? error.message : 'Could not preview CSV.' } }
  }, [rows, mapping, backend.realTrades])
  const valid = preview.rows.filter((row) => row.input && !row.errors.length && !row.duplicate)
  const invalid = preview.rows.filter((row) => row.errors.length)
  const duplicates = preview.rows.filter((row) => row.duplicate)
  const selected = keepMatches ? [...valid, ...duplicates].sort((a, b) => a.line - b.line) : valid
  const reviewCount = reviews?.filter((item) => item.reviewState === 'needs_review').length ?? 0
  const planDraftCount = planRows?.filter((plan) => plan.status === 'draft').length ?? 0
  const openPositionCount = positions?.length ?? 0

  async function submit(items: TradeInput[], allowDuplicates = false, previewSkipped = 0) {
    setMessage(''); setBusy(true)
    try { const result = await saveTrades({ save: backend.saveTrades }, backend.accountId, items, allowDuplicates); setMessage(`Saved ${result.inserted} trade${result.inserted === 1 ? '' : 's'}; skipped ${result.duplicates + previewSkipped} matching trades.`); return result }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save trades.'); return null }
    finally { setBusy(false) }
  }

  if (!backend.authenticated) return <div className="page-content"><h1>Accounts &amp; trades</h1><p>Sign in to add a trading account and save trades.</p></div>

  return <div className="page-content journal-editor add-trades-workspace">
    <div className="page-heading"><div><h1>Add trades</h1><p>Review a chart, plan the trade, then record each fill in the account journal.</p></div></div>
    <section className="panel editor-section workspace-section account-context-panel"><div><h2>Where this record belongs</h2><p>Chart reviews, plans, and executions stay scoped to the selected account.</p></div><div className="editor-fields"><label>Selected account<select value={backend.accountId} onChange={(event) => backend.setAccountId(event.target.value)}><option value="">Choose an account</option>{backend.accounts.map((account) => <option key={account.id} value={account.id}>{account.name} · USD</option>)}</select></label><form onSubmit={(event) => { event.preventDefault(); setMessage(''); setBusy(true); void backend.createAccount(accountName).then(() => { setAccountName(''); setMessage('Account created.') }).catch(() => setMessage('Could not create the account.')).finally(() => setBusy(false)) }}><label>New USD account<input value={accountName} onChange={(event) => setAccountName(event.target.value)} maxLength={80} placeholder="e.g. My trading account" required/></label><button className="button button-quiet" disabled={busy}>Create account</button></form></div></section>
    {!backend.accountId ? <section className="panel trade-workspace-empty"><h2>Choose or create an account to continue</h2><p>Your review drafts and execution fills will be stored under that account.</p></section> : <>
      <div className="trade-entry-tablist" role="tablist" aria-label="Add trade workflow">
        <button id="trade-tab-ai" role="tab" tabIndex={activeTab === 'ai_review' ? 0 : -1} aria-selected={activeTab === 'ai_review'} aria-controls="trade-panel-ai" className={activeTab === 'ai_review' ? 'selected' : ''} onKeyDown={(event) => moveEntryTab(event, 'ai_review', setActiveTab)} onClick={() => setActiveTab('ai_review')}><span>01</span><strong>AI review</strong><small>{reviewCount} to check</small></button>
        <button id="trade-tab-plan" role="tab" tabIndex={activeTab === 'pre_market' ? 0 : -1} aria-selected={activeTab === 'pre_market'} aria-controls="trade-panel-plan" className={activeTab === 'pre_market' ? 'selected' : ''} onKeyDown={(event) => moveEntryTab(event, 'pre_market', setActiveTab)} onClick={() => setActiveTab('pre_market')}><span>02</span><strong>Pre-market</strong><small>{planDraftCount} drafts</small></button>
        <button id="trade-tab-execution" role="tab" tabIndex={activeTab === 'current_execution' ? 0 : -1} aria-selected={activeTab === 'current_execution'} aria-controls="trade-panel-execution" className={activeTab === 'current_execution' ? 'selected' : ''} onKeyDown={(event) => moveEntryTab(event, 'current_execution', setActiveTab)} onClick={() => setActiveTab('current_execution')}><span>03</span><strong>Current execution</strong><small>{openPositionCount} open</small></button>
      </div>
      <section id="trade-panel-ai" role="tabpanel" aria-labelledby="trade-tab-ai" hidden={activeTab !== 'ai_review'}><AiReviewWorkspace accountId={backend.accountId}/></section>
      <section id="trade-panel-plan" role="tabpanel" aria-labelledby="trade-tab-plan" hidden={activeTab !== 'pre_market'}><ExecutionPlans embedded accountId={backend.accountId} onStartExecution={(selection) => { setPendingPlanStart(selection); setActiveTab('current_execution') }}/></section>
      <section id="trade-panel-execution" role="tabpanel" aria-labelledby="trade-tab-execution" hidden={activeTab !== 'current_execution'}>
        <CurrentExecutionWorkspace accountId={backend.accountId} closedTrades={enrichedTrades(backend.realTrades)} pendingPlan={pendingPlanStart} onPlanConsumed={() => setPendingPlanStart(null)}/>
        <section className="panel editor-section workspace-section csv-import-panel"><div className="panel-heading"><div><span className="section-label">CLOSED TRADE IMPORT</span><h2>Import from CSV</h2><p>Keep the existing closed-trade import route. Dates use YYYY-MM-DD and times use HH:MM UTC.</p></div><span>CSV</span></div><label className="file-label">Choose CSV<input type="file" accept=".csv,text/csv" onChange={(event) => { const file = event.target.files?.[0]; setFileError(''); setRows([]); setKeepMatches(false); if (!file) return; if (file.size > 1048576) { setFileError('File must be under 1 MB.'); return } void file.text().then((text) => { const parsed = parseCsv(text); if (parsed.length < 2) throw new Error('Add at least one trade row.'); setRows(parsed); setMapping(suggestMapping(parsed[0])) }).catch((error) => setFileError(error instanceof Error ? error.message : 'Could not read file.')) }}/></label>
          {fileError && <p className="negative" role="alert">{fileError}</p>}{rows.length > 1 && <><div className="mapping-grid">{columns.map((column) => <label key={column}>{labels[column]}<select value={mapping[column]} onChange={(event) => { setKeepMatches(false); setMapping((old) => ({ ...old, [column]: Number(event.target.value) })) }}><option value={-1}>Not mapped</option>{rows[0].map((header, index) => <option value={index} key={index}>{header || `Column ${index + 1}`}</option>)}</select></label>)}</div>{preview.error ? <p className="negative" role="alert">{preview.error}</p> : <><p>{valid.length} ready · {duplicates.length} matches · {invalid.length} need correction</p>{duplicates.length > 0 && <label className="duplicate-choice"><input type="checkbox" checked={keepMatches} onChange={(event) => setKeepMatches(event.target.checked)}/>Keep matching rows as separate trades for this import</label>}<div className="table-scroll"><table className="trade-table"><thead><tr><th>Row</th><th>Date</th><th>Pair</th><th>Side</th><th>Result</th></tr></thead><tbody>{preview.rows.map((row) => <tr key={row.line}><td>{row.line}</td><td>{row.input?.date}</td><td>{row.input?.pair}</td><td>{row.input?.side}</td><td>{row.errors.length ? row.errors.join(' ') : row.duplicate ? keepMatches ? 'Matching trade, will be kept' : 'Matching trade, skipped' : 'Ready'}</td></tr>)}</tbody></table></div><button className="button button-primary" disabled={busy || backend.tradesLoading || !!invalid.length || !selected.length} onClick={() => void submit(selected.map((row) => row.input!), keepMatches, keepMatches ? 0 : duplicates.length).then((result) => { if (result && (result.inserted || result.duplicates)) { setRows([]); setKeepMatches(false) } })}>Import {selected.length} trades</button></>}</>}</section>
      </section>
    </>}
    {message && <p role="status" className="editor-message">{message}</p>}{backend.accountId && <button className="button button-quiet" onClick={onViewTrades}>View my trades</button>}
  </div>
}
