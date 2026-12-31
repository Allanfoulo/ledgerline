import { useEffect, useState } from 'react'
import { useBackend } from './Backend'
import { closeAllPositions, closePosition, hasRepeatedPrices, openPosition, weekendSuggestion } from './domain/backtest'
import BacktestChart from './BacktestChart'
import BacktestPositions, { type ReplayPosition } from './BacktestPositions'
import { forexPnl, supportedPairs } from './domain/trade'
import type { Pair, TradeInput } from './domain/trade'
import { formatSignedMoney } from './lib/analytics'
import { MAX_ARCHIVE_CANDLES, MAX_ARCHIVE_DRAWINGS, MAX_DRAWING_SNAPSHOT_BYTES, DRAWING_LIBRARY_VERSION, candleSnapshotRevision, validateBacktestArchive, type ArchivedChartInterval } from './domain/backtestArchive'
import { useConvexBacktestArchive } from './adapters/useConvexBacktests'
import { useQuery } from 'convex/react'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'

type Candle = { time: string; open: number; high: number; low: number; close: number }

export default function BacktestEnhanced() {
  const backend = useBackend()
  const [pair, setPair] = useState<Pair>('EUR/USD')
  const [date, setDate] = useState('')
  const [startTime, setStartTime] = useState('08:00')
  const [endTime, setEndTime] = useState('12:00')
  const [interval, setInterval] = useState<ArchivedChartInterval>(15)
  const [candles, setCandles] = useState<Candle[]>([])
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [lots, setLots] = useState('0.10')
  const [commission, setCommission] = useState('0')
  const [positions, setPositions] = useState<ReplayPosition[]>([])
  const [trades, setTrades] = useState<TradeInput[]>([])
  const [sessionKey, setSessionKey] = useState('')
  const [sessionAccount, setSessionAccount] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [drawingSnapshot, setDrawingSnapshot] = useState('')
  const [drawingCount, setDrawingCount] = useState(0)
  const [archiveSessionId, setArchiveSessionId] = useState<string | null>(null)
  const archive = useConvexBacktestArchive(backend.authenticated, archiveSessionId)
  const planVersions = useQuery(api.executionPlans.versionsForAccount, backend.authenticated && backend.accountId ? { accountId: backend.accountId as Id<'tradingAccounts'> } : 'skip') as Array<{ planVersionId: string; planTitle: string; version: number }> | undefined
  const [selectedPlanVersionId, setSelectedPlanVersionId] = useState('')

  useEffect(() => {
    if (!playing || !candles.length) return
    if (index >= candles.length - 1) { setPlaying(false); return }
    const timer = window.setTimeout(() => setIndex((value) => Math.min(value + 1, candles.length - 1)), 1000 / speed)
    return () => window.clearTimeout(timer)
  }, [playing, index, candles.length, speed])

  const wrongAccount = !!sessionAccount && sessionAccount !== backend.accountId
  const weekend = weekendSuggestion(date)
  const current = candles[index]
  const total = trades.reduce((sum, trade) => sum + forexPnl(trade).netPnl, 0)
  const archiveLimitExceeded = drawingCount > 0 && (drawingCount > MAX_ARCHIVE_DRAWINGS || new TextEncoder().encode(drawingSnapshot).length > MAX_DRAWING_SNAPSHOT_BYTES || index + 1 > MAX_ARCHIVE_CANDLES)

  async function load() {
    if (!backend.accountId || !backend.keyConfigured) { setError('Select a trading account and add a Twelve Data key in Settings.'); return }
    if (!date || !startTime || !endTime || endTime <= startTime) { setError('Choose a date and a same-day UTC time range.'); return }
    setBusy(true); setError('')
    try {
      const rows = (await backend.candles({ pair, date, entryTime: startTime, exitTime: endTime })).filter((row) => row.time >= `${date}T${startTime}:00` && row.time <= `${date}T${endTime}:00`)
      if (rows.length < 2) throw new Error('No usable candles for this period.')
      setCandles(rows); setIndex(0); setSessionKey(crypto.randomUUID()); setSessionAccount(backend.accountId); setTrades([]); setPositions([]); setSaved(false); setDrawingSnapshot(''); setDrawingCount(0); setArchiveSessionId(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not load historical candles. Check the date, data plan, and API key in Settings.')
    } finally { setBusy(false) }
  }

  function enter(side: 'Long' | 'Short'): boolean {
    try {
      if (!current || index >= candles.length - 1 || wrongAccount || saved) return false
      if (positions.length + trades.length >= 100) { setError('A session can contain up to 100 positions.'); return false }
      const opened = openPosition(side, Number(lots), current.open, current.time.slice(11, 16))
      setError(''); setPlaying(false); setPositions((old) => [...old, { id: crypto.randomUUID(), position: opened }]); return true
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not open position.'); return false }
  }

  function close(id: string) {
    try {
      const selected = positions.find((item) => item.id === id)
      if (!current || !selected || wrongAccount || saved) return
      const result = closePosition(selected.position, date, pair, current.open, current.time.slice(11, 16), Number(commission))
      setTrades((old) => [...old, result]); setPositions((old) => old.filter((item) => item.id !== id)); setPlaying(false); setError('')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not close position.') }
  }

  function closeAll() {
    try {
      if (!current || !positions.length || wrongAccount || saved) return
      const results = closeAllPositions(positions.map((item) => item.position), date, pair, current.open, current.time.slice(11, 16), Number(commission))
      setTrades((old) => [...old, ...results]); setPositions([]); setPlaying(false); setError('')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not close positions.') }
  }

  async function saveSession() {
    const archivedCandles = candles.slice(0, index + 1)
    const chartArchive = drawingCount > 0 ? { interval, candles: archivedCandles, drawingsJson: drawingSnapshot, drawingCount, libraryVersion: DRAWING_LIBRARY_VERSION, candleSource: 'twelve-data' as const, candleSourceRevision: candleSnapshotRevision(archivedCandles), anchorSemantics: 'utc-time-price' as const, ...(selectedPlanVersionId ? { planVersionId: selectedPlanVersionId } : {}) } : undefined
    if (chartArchive) {
      const errors = validateBacktestArchive(chartArchive, { date, pair, startTime, endTime }, trades)
      if (errors.length) { setError(errors[0]); return }
    }
    setBusy(true); setError('')
    try {
      await backend.saveBacktest({ sessionKey, date, pair, startTime, endTime, trades, archive: chartArchive })
      setSaved(true); setPlaying(false); setError('')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save this backtest.') }
    finally { setBusy(false) }
  }

  function newSession() {
    if ((positions.length > 0 || ((trades.length || drawingCount > 0) && !saved)) && !window.confirm('Discard this unsaved backtest?')) return
    setPlaying(false); setCandles([]); setPositions([]); setTrades([]); setSessionAccount(''); setDrawingSnapshot(''); setDrawingCount(0); setArchiveSessionId(null); setSelectedPlanVersionId(''); setError('')
  }

  if (!backend.authenticated) return <div className="page-content"><h1>Backtesting</h1><p>Sign in to use historical backtesting.</p></div>

  return <div className="page-content journal-editor">
    <div className="page-heading"><div><h1>Backtesting</h1><p>Practice with historical candles in a simulated session, separate from your journal trades.</p></div></div>
    <section className="panel editor-section workspace-section">
      <h2>Set up a practice session</h2>
      <p>Select a real trading account for saving practice records. Positions fill at the current candle's open; intraminute movement and spread are not simulated.</p>
      <div className="editor-form">
        <label>Account<select value={backend.accountId} disabled={!!candles.length} onChange={(event) => backend.setAccountId(event.target.value)}><option value="">Choose account</option>{backend.accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label>Link drawings to a plan version (optional)<select value={selectedPlanVersionId} disabled={!!candles.length || !planVersions?.length} onChange={(event) => setSelectedPlanVersionId(event.target.value)}><option value="">No plan version</option>{planVersions?.map((version) => <option key={version.planVersionId} value={version.planVersionId}>{version.planTitle} · v{version.version}</option>)}</select></label>
        <label>Pair<select value={pair} disabled={!!candles.length} onChange={(event) => setPair(event.target.value as Pair)}>{supportedPairs.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Date<input type="date" value={date} disabled={!!candles.length} onChange={(event) => setDate(event.target.value)}/></label>
        <label>Start (UTC)<input type="time" value={startTime} disabled={!!candles.length} onChange={(event) => setStartTime(event.target.value)}/></label>
        <label>End (UTC)<input type="time" value={endTime} disabled={!!candles.length} onChange={(event) => setEndTime(event.target.value)}/></label>
        <button className="button button-primary" disabled={busy || !!candles.length} onClick={() => void load()}>{busy ? 'Loading…' : 'Load candles'}</button>
      </div>
      {selectedPlanVersionId && <p className="backtest-plan-link-note">Saved annotations will reference this exact committed plan version. The plan itself stays unchanged.</p>}
      {weekend && !candles.length && <div className="weekend-notice" role="status"><p><strong>Weekend session</strong> · Many Forex and gold markets close over the weekend. Sunday reopening times differ by broker, so check your broker's hours and data before replaying this period.</p><button className="button button-quiet" type="button" disabled={busy} onClick={() => { setDate(weekend.nextMonday); setError('') }}>Move to Monday {weekend.nextMonday}</button><small>Uses your selected UTC time. Holidays and broker schedules may affect availability.</small></div>}
      {error && <p className="negative" role="alert">{error}</p>}
      {wrongAccount && <p className="negative" role="alert">This session belongs to another account. Select the original account to save it.</p>}
    </section>

    {!!candles.length && current && <section className="panel editor-section workspace-section">
      <h2>Practice chart</h2>
      <p>{index} completed candles · Current open {current.open.toFixed(pair === 'XAU/USD' ? 3 : 5)} at {current.time.replace('T', ' ')} UTC</p>
      <p>Chart candles: {interval} minute{interval === 1 ? '' : 's'} · Replay steps and simulated fills use 1-minute data.</p>
      {hasRepeatedPrices(candles.slice(0, index)) && <p className="negative" role="status">The historical feed is repeating prices unusually often. This may be an inactive period or unreliable data. Try an active session and compare prices with your broker before using this replay.</p>}
      <BacktestChart candles={candles} index={index} pair={pair} interval={interval} date={date} positions={positions.map(({ position }) => position)} trades={trades} canEnter={!saved && !wrongAccount && index < candles.length - 1 && positions.length + trades.length < 100} onBuy={() => enter('Long')} onSell={() => enter('Short')} onPause={() => setPlaying(false)} onDrawingsChange={(json, count) => { setDrawingSnapshot(json); setDrawingCount(count) }}>
        <div className="replay-controls">
          <label>Chart interval<select value={interval} onChange={(event) => setInterval(Number(event.target.value) as ArchivedChartInterval)}><option value={1}>1 min</option><option value={5}>5 min</option><option value={15}>15 min</option><option value={60}>1 hour</option></select></label>
          <button type="button" className="button button-quiet" disabled={saved} onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</button>
          <button type="button" className="button button-quiet" disabled={saved || index >= candles.length - 1} onClick={() => { setPlaying(false); setIndex((value) => Math.min(value + 1, candles.length - 1)) }}>Step</button>
          <label>Speed<select value={speed} onChange={(event) => setSpeed(Number(event.target.value))}><option value={1}>1×</option><option value={2}>2×</option><option value={5}>5×</option></select></label>
        </div>
        <div className="editor-form">
          <label>Lots<input type="number" min="0.01" step="any" value={lots} disabled={saved} onChange={(event) => setLots(event.target.value)}/></label>
          <label>Commission per position (USD)<input type="number" min="0" step="any" value={commission} disabled={saved} onChange={(event) => setCommission(event.target.value)}/></label>
          <button type="button" className="button button-quiet" disabled={saved || wrongAccount || index >= candles.length - 1 || positions.length + trades.length >= 100} onClick={() => enter('Long')}>Simulate long</button>
          <button type="button" className="button button-quiet" disabled={saved || wrongAccount || index >= candles.length - 1 || positions.length + trades.length >= 100} onClick={() => enter('Short')}>Simulate short</button>
        </div>
        <BacktestPositions positions={positions} pair={pair} currentTime={current.time.slice(11, 16)} disabled={saved || wrongAccount} closeOne={close} closeAll={closeAll}/>
        {positions.length + trades.length >= 100 && <p>Session limit reached: 100 positions.</p>}
        <p>{trades.length} closed simulated trades · Net {formatSignedMoney(total)}</p>
      </BacktestChart>
      <div className="table-scroll"><table className="trade-table"><thead><tr><th>Side</th><th>Entry</th><th>Exit</th><th>Net P&amp;L</th></tr></thead><tbody>{trades.map((trade, tradeIndex) => <tr key={tradeIndex}><td>{trade.side}</td><td>{trade.entry.toFixed(5)} · {trade.entryTime}</td><td>{trade.exit.toFixed(5)} · {trade.exitTime}</td><td>{formatSignedMoney(forexPnl(trade).netPnl)}</td></tr>)}</tbody></table></div>
      {archiveLimitExceeded && <p className="negative" role="alert">This chart exceeds the archive limit of {MAX_ARCHIVE_DRAWINGS} drawings, {MAX_ARCHIVE_CANDLES} candles, or 64 KiB of annotation data. Remove drawings before saving.</p>}
      <div className="settings-actions">
        <button type="button" className="button button-primary" disabled={busy || saved || wrongAccount || positions.length > 0 || (!trades.length && !drawingCount) || archiveLimitExceeded} onClick={() => void saveSession()}>{saved ? 'Session saved' : drawingCount && !trades.length ? 'Save chart archive' : 'Save session'}</button>
        <button type="button" className="button button-quiet" onClick={newSession}>New session</button>
      </div>
    </section>}

    <section className="panel editor-section workspace-section">
      <h2>Saved sessions</h2>
      <p>Review closed simulated trades and read-only chart archives. Saved sessions cannot be resumed or changed.</p>
      {backend.accountId ? backend.backtests.length ? backend.backtests.map((session) => <details key={session.id} className="saved-backtest">
        <summary>{session.date} · {session.pair} · {session.startTime}–{session.endTime} UTC · {session.trades.length} trades · {formatSignedMoney(session.trades.reduce((sum, trade) => sum + forexPnl(trade).netPnl, 0))}</summary>
        {session.trades.length > 0 && <div className="table-scroll"><table className="trade-table"><thead><tr><th>Side</th><th>Lots</th><th>Entry</th><th>Exit</th><th>Net P&amp;L</th></tr></thead><tbody>{session.trades.map((trade, tradeIndex) => <tr key={tradeIndex}><td>{trade.side}</td><td>{trade.lots}</td><td>{trade.entry.toFixed(5)} · {trade.entryTime}</td><td>{trade.exit.toFixed(5)} · {trade.exitTime}</td><td>{formatSignedMoney(forexPnl(trade).netPnl)}</td></tr>)}</tbody></table></div>}
        {session.hasChartArchive && <button type="button" className="button button-quiet saved-chart-toggle" aria-expanded={archiveSessionId === session.id} onClick={() => setArchiveSessionId(archiveSessionId === session.id ? null : session.id)}>{archiveSessionId === session.id ? 'Hide saved chart' : 'View saved chart'}</button>}
        {archiveSessionId === session.id && <section className="saved-replay-archive"><h3>Saved chart archive</h3><p>Read-only Twelve Data candle snapshot. Saved annotations are pinned to its candle fingerprint and locked against edits.</p>{archive?.planVersionId && archive.planTitle && <p>Linked plan snapshot: <strong>{archive.planTitle} · v{archive.planVersion}</strong>. The saved annotations do not change the committed plan.</p>}{!archive ? <p role="status">Loading saved chart…</p> : archive.sessionId !== session.id ? <p role="status">This chart archive is unavailable.</p> : <BacktestChart candles={archive.candles} index={archive.candles.length - 1} pair={archive.pair} interval={archive.interval} date={archive.date} positions={[]} trades={session.trades} canEnter={false} onBuy={() => false} onSell={() => false} onPause={() => {}} readOnly savedDrawingSnapshot={archive.drawingsJson} savedDrawingCount={archive.drawingCount} savedDrawingLibraryVersion={archive.libraryVersion} savedDrawingAnchorSemantics={archive.anchorSemantics} savedCandleSource={archive.candleSource} savedCandleSourceRevision={archive.candleSourceRevision} children={null}/>}</section>}
      </details>) : <p>No saved backtests for this account yet.</p> : <p>Select an account to see saved sessions.</p>}
    </section>
  </div>
}
