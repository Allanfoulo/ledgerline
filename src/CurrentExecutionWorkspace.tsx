import { useEffect, useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { formatMoney, formatPrice, formatSignedMoney } from './lib/analytics'
import { supportedPairs } from './domain/trade'
import type { Pair, Side } from './domain/trade'
import type { TradeWithPnl } from './types'
import type { ExecutionPlanContent } from './domain/executionPlan'

type PlanStart = { planId: string; planVersionId: string; accountId?: string; content: ExecutionPlanContent }
type FillRow = { date: string; time: string; action: 'Buy' | 'Sell'; price: number; lots: number; sequence: number }
type PositionRow = { id: string; pair: Pair; side: Side; lots: number; entry: number; commission: number; swap: number; setup: string; planVersionId?: string; planTitle?: string; planVersion?: number; openedLots: number; exitedLots: number; openLots: number; fills: FillRow[] }
type PlanVersion = { planId: string; planTitle: string; planVersionId: string; version: number; content: ExecutionPlanContent; committedAt: number }

const pairs = [...supportedPairs]

function utcNow() {
  const value = new Date().toISOString()
  return { date: value.slice(0, 10), time: value.slice(11, 16) }
}

function pairForInstrument(instrument: string): Pair | '' {
  const normalized = instrument.toUpperCase().replace(/[^A-Z]/g, '')
  const mapping: Record<string, Pair> = { EURUSD: 'EUR/USD', GBPUSD: 'GBP/USD', AUDUSD: 'AUD/USD', XAUUSD: 'XAU/USD' }
  return mapping[normalized] ?? ''
}

function sideForHypothesis(hypothesis: ExecutionPlanContent['hypothesis']): Side | '' {
  return hypothesis === 'bullish' ? 'Long' : hypothesis === 'bearish' ? 'Short' : ''
}

export default function CurrentExecutionWorkspace({ accountId, closedTrades, pendingPlan, onPlanConsumed }: { accountId: string; closedTrades: TradeWithPnl[]; pendingPlan?: PlanStart | null; onPlanConsumed: () => void }) {
  const positions = useQuery(api.journal.openPositions, accountId ? { accountId: accountId as Id<'tradingAccounts'> } : 'skip') as PositionRow[] | undefined
  const planVersions = useQuery(api.executionPlans.versionsForAccount, accountId ? { accountId: accountId as Id<'tradingAccounts'> } : 'skip') as PlanVersion[] | undefined
  const createPosition = useMutation(api.journal.openPosition)
  const addFill = useMutation(api.journal.addPositionFill)
  const updateCosts = useMutation(api.journal.updatePositionCosts)
  const [pair, setPair] = useState<Pair | ''>('')
  const [side, setSide] = useState<Side | ''>('')
  const [planVersionId, setPlanVersionId] = useState('')
  const [initialFill, setInitialFill] = useState({ ...utcNow(), price: '', lots: '0.1' })
  const [commission, setCommission] = useState('0')
  const [swap, setSwap] = useState('0')
  const [setup, setSetup] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!pendingPlan) return
    setPlanVersionId(pendingPlan.planVersionId)
    setPair(pairForInstrument(pendingPlan.content.instrument))
    setSide(sideForHypothesis(pendingPlan.content.hypothesis))
    setSetup(pendingPlan.content.title)
    setMessage('Plan context loaded. Confirm the instrument and direction, then enter your first fill.')
    onPlanConsumed()
  }, [pendingPlan, onPlanConsumed])

  if (!accountId) return <section className="panel trade-workspace-empty"><h2>Select an account to record execution</h2><p>Manual fills are saved to the selected account and remain separate from broker synchronization.</p></section>

  async function startPosition(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!pair || !side) { setError('Choose the instrument and direction before saving the first fill.'); return }
    setBusy(true); setError(''); setMessage('')
    try {
      const result = await createPosition({ accountId: accountId as Id<'tradingAccounts'>, pair, side, fill: { date: initialFill.date, time: initialFill.time, price: Number(initialFill.price), lots: Number(initialFill.lots) }, setup: setup.trim(), commission: Number(commission), swap: Number(swap), planVersionId: planVersionId ? planVersionId as Id<'executionPlanVersions'> : undefined, creationToken: crypto.randomUUID() }) as { duplicate: boolean }
      setMessage(result.duplicate ? 'This position was already saved.' : 'Position opened with its first entry fill.')
      setInitialFill({ ...utcNow(), price: '', lots: '0.1' })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not open the position.')
    } finally { setBusy(false) }
  }

  async function saveFill(positionId: string, kind: 'entry' | 'exit', fill: { date: string; time: string; price: number; lots: number }) {
    const result = await addFill({ tradeId: positionId as Id<'journalTrades'>, kind, fill, idempotencyKey: crypto.randomUUID() }) as { closed: boolean }
    setMessage(result.closed ? 'All lots are closed. The trade is now included in realized reports.' : `${kind === 'entry' ? 'Entry' : 'Exit'} fill recorded.`)
  }

  async function savePositionCosts(positionId: string, nextCommission: number, nextSwap: number) {
    await updateCosts({ tradeId: positionId as Id<'journalTrades'>, commission: nextCommission, swap: nextSwap })
    setMessage('Position costs updated.')
  }

  return <section className="trade-tab-workspace current-execution-workspace" aria-label="Current execution">
    <div className="trade-workspace-heading"><div><h2>Record what actually filled</h2><p>Build an execution from entry fills, then record exits as they happen. Open positions stay out of realized results.</p></div></div>
    <section className="panel position-start-panel">
      <div className="panel-heading"><div><h3>Open a position</h3><p>One first fill creates the position record. A plan link is optional.</p></div><span className="position-stage-number">01</span></div>
      {pendingPlan && <p className="execution-plan-context" role="status">Plan context loaded from the selected immutable version. Confirm these values before saving.</p>}
      <form className="position-start-form" onSubmit={(event) => { void startPosition(event) }}>
        <label>Instrument<select required value={pair} onChange={(event) => setPair(event.target.value as Pair | '')}><option value="">Choose an instrument</option>{pairs.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
        <label>Direction<select required value={side} onChange={(event) => setSide(event.target.value as Side | '')}><option value="">Choose a direction</option><option value="Long">Long</option><option value="Short">Short</option></select></label>
        <label>First entry price<input type="number" min="0.00001" step="any" required value={initialFill.price} onChange={(event) => setInitialFill((value) => ({ ...value, price: event.target.value }))}/></label>
        <label>Lots<input type="number" min="0.000001" max="10000" step="any" required value={initialFill.lots} onChange={(event) => setInitialFill((value) => ({ ...value, lots: event.target.value }))}/></label>
        <label>Entry date (UTC)<input type="date" required value={initialFill.date} onChange={(event) => setInitialFill((value) => ({ ...value, date: event.target.value }))}/></label>
        <label>Entry time (UTC)<input type="time" required value={initialFill.time} onChange={(event) => setInitialFill((value) => ({ ...value, time: event.target.value }))}/></label>
        <label>Commission total (USD)<input type="number" min="0" step="any" value={commission} onChange={(event) => setCommission(event.target.value)}/></label>
        <label>Swap total (USD)<input type="number" step="any" value={swap} onChange={(event) => setSwap(event.target.value)}/></label>
        <label>Strategy or setup<input maxLength={120} value={setup} onChange={(event) => setSetup(event.target.value)} placeholder="Optional"/></label>
        <label className="position-plan-picker">Committed plan version (optional)<select value={planVersionId} onChange={(event) => setPlanVersionId(event.target.value)}><option value="">No plan linked</option>{planVersions?.map((version) => <option key={version.planVersionId} value={version.planVersionId}>{version.planTitle} · v{version.version} · {version.content.instrument} {version.content.hypothesis}</option>)}</select></label>
        <button className="button button-primary" type="submit" disabled={busy || !planVersions}>{busy ? 'Saving…' : 'Open position'}</button>
      </form>
    </section>

    <section className="panel position-list-panel">
      <div className="panel-heading"><div><h3>Open positions</h3><p>Entries first, then partial exits. Each saved fill remains in the timeline.</p></div><span>{positions?.length ?? '—'}</span></div>
      {positions === undefined ? <p className="trade-workspace-loading" role="status">Loading positions…</p> : positions.length ? <div className="position-list">{positions.map((position) => <PositionCard key={position.id} position={position} onAddFill={saveFill} onSaveCosts={savePositionCosts}/>)}</div> : <div className="position-list-empty"><strong>No open positions</strong><p>Start one above, or choose a committed plan version and use “Start execution” from the Pre-market tab.</p></div>}
    </section>

    <section className="panel closed-execution-panel">
      <div className="panel-heading"><div><h3>Closed executions</h3><p>Manual positions appear here after all lots are closed. CSV and MT5 imports remain separate.</p></div><span>{closedTrades.length}</span></div>
      {closedTrades.length ? <div className="table-scroll"><table className="trade-table"><thead><tr><th>Instrument</th><th>Side</th><th>Size</th><th>Entry</th><th>Exit</th><th>Fees</th><th>Net P&amp;L</th></tr></thead><tbody>{[...closedTrades].sort((a, b) => b.date.localeCompare(a.date) || b.entryTime.localeCompare(a.entryTime)).slice(0, 20).map((trade) => <tr key={trade.id}><td><strong>{trade.pair}</strong><small>{trade.date} · {trade.entryTime} UTC</small></td><td>{trade.side}</td><td>{trade.lots.toLocaleString(undefined, { maximumFractionDigits: 4 })}</td><td>{formatPrice(trade.entry)}</td><td>{formatPrice(trade.exit)}</td><td>{formatMoney(trade.commission + trade.swap)}{trade.manualPosition && <details className="closed-cost-editor"><summary>Adjust</summary><ClosedCosts trade={trade} onSave={savePositionCosts}/></details>}</td><td className={trade.netPnl > 0 ? 'positive' : trade.netPnl < 0 ? 'negative' : ''}>{formatSignedMoney(trade.netPnl)}</td></tr>)}</tbody></table></div> : <p className="closed-execution-empty">No closed executions in this account yet.</p>}
    </section>
    {message && <p className="execution-message" role="status">{message}</p>}{error && <p className="execution-error" role="alert">{error}</p>}
  </section>
}

function ClosedCosts({ trade, onSave }: { trade: TradeWithPnl; onSave: (tradeId: string, commission: number, swap: number) => Promise<void> }) {
  const [commission, setCommission] = useState(String(trade.commission))
  const [swap, setSwap] = useState(String(trade.swap))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  return <form className="closed-cost-form" onSubmit={(event) => { event.preventDefault(); setBusy(true); setMessage(''); void onSave(trade.id, Number(commission), Number(swap)).then(() => setMessage('Saved')).catch((reason) => setMessage(reason instanceof Error ? reason.message : 'Could not save')).finally(() => setBusy(false)) }}><label>Commission<input type="number" min="0" step="any" value={commission} onChange={(event) => setCommission(event.target.value)}/></label><label>Swap<input type="number" step="any" value={swap} onChange={(event) => setSwap(event.target.value)}/></label><button className="button button-quiet" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>{message && <small role="status">{message}</small>}</form>
}

function PositionCard({ position, onAddFill, onSaveCosts }: { position: PositionRow; onAddFill: (positionId: string, kind: 'entry' | 'exit', fill: { date: string; time: string; price: number; lots: number }) => Promise<void>; onSaveCosts: (positionId: string, commission: number, swap: number) => Promise<void> }) {
  const [kind, setKind] = useState<'entry' | 'exit' | null>(null)
  const [fill, setFill] = useState({ ...utcNow(), price: '', lots: '0.1' })
  const [commission, setCommission] = useState(String(position.commission))
  const [swap, setSwap] = useState(String(position.swap))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const entryAction = position.side === 'Long' ? 'Buy' : 'Sell'

  async function submitFill(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!kind) return
    setBusy(true); setError('')
    try {
      await onAddFill(position.id, kind, { date: fill.date, time: fill.time, price: Number(fill.price), lots: Number(fill.lots) })
      setFill({ ...utcNow(), price: '', lots: '0.1' })
      setKind(null)
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save this fill.') }
    finally { setBusy(false) }
  }

  async function submitCosts(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true); setError('')
    try { await onSaveCosts(position.id, Number(commission), Number(swap)) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save costs.') }
    finally { setBusy(false) }
  }

  return <article className="position-card">
    <div className="position-card-heading"><div><div className="position-ident"><strong>{position.pair}</strong><span className={`position-direction ${position.side.toLowerCase()}`}>{position.side}</span></div><p>{position.setup || 'Manual execution'}{position.planTitle && <> · {position.planTitle} v{position.planVersion}</>}</p></div><div className="position-remaining"><small>OPEN LOTS</small><strong>{position.openLots.toLocaleString(undefined, { maximumFractionDigits: 6 })}</strong></div></div>
    <div className="position-metrics"><div><span>Weighted entry</span><strong>{formatPrice(position.entry)}</strong></div><div><span>Opened</span><strong>{position.openedLots.toLocaleString(undefined, { maximumFractionDigits: 6 })} lots</strong></div><div><span>Exited</span><strong>{position.exitedLots.toLocaleString(undefined, { maximumFractionDigits: 6 })} lots</strong></div></div>
    <div className="position-timeline"><h4>Fill history <span>{position.fills.length}</span></h4>{position.fills.map((item) => { const isEntry = item.action === entryAction; return <div className="position-fill-row" key={`${item.date}-${item.time}-${item.sequence}`}><span className={`fill-kind ${isEntry ? 'entry' : 'exit'}`}>{isEntry ? 'Entry' : 'Exit'} · {item.action}</span><time>{item.date} {item.time} UTC</time><strong>{formatPrice(item.price)}</strong><span>{item.lots.toLocaleString(undefined, { maximumFractionDigits: 6 })} lots</span></div> })}</div>
    <form className="position-cost-form" onSubmit={(event) => { void submitCosts(event) }}><span>Position costs</span><label>Commission USD<input type="number" min="0" step="any" value={commission} onChange={(event) => setCommission(event.target.value)}/></label><label>Swap USD<input type="number" step="any" value={swap} onChange={(event) => setSwap(event.target.value)}/></label><button className="button button-quiet" disabled={busy}>Save costs</button></form>
    <div className="position-actions"><button className="button button-quiet" type="button" disabled={busy || position.exitedLots > 0} onClick={() => { setKind(kind === 'entry' ? null : 'entry'); setFill((value) => ({ ...value, lots: '0.1' })); setError('') }}>Add entry</button><button className="button button-primary" type="button" disabled={busy} onClick={() => { setKind(kind === 'exit' ? null : 'exit'); if (kind !== 'exit') setFill((value) => ({ ...value, lots: String(position.openLots) })); setError('') }}>Record exit</button></div>
    {kind && <form className="position-fill-form" onSubmit={(event) => { void submitFill(event) }}><strong>{kind === 'entry' ? 'Add entry fill' : 'Record exit fill'}</strong><label>Date (UTC)<input type="date" required value={fill.date} onChange={(event) => setFill((value) => ({ ...value, date: event.target.value }))}/></label><label>Time (UTC)<input type="time" required value={fill.time} onChange={(event) => setFill((value) => ({ ...value, time: event.target.value }))}/></label><label>Price<input type="number" min="0.00001" step="any" required value={fill.price} onChange={(event) => setFill((value) => ({ ...value, price: event.target.value }))}/></label><label>Lots<input type="number" min="0.000001" max={kind === 'exit' ? position.openLots : 10000} step="any" required value={fill.lots} onChange={(event) => setFill((value) => ({ ...value, lots: event.target.value }))}/></label><button className="button button-primary" disabled={busy}>{busy ? 'Saving…' : `Save ${kind}`}</button></form>}
    {error && <p className="execution-error" role="alert">{error}</p>}
  </article>
}
