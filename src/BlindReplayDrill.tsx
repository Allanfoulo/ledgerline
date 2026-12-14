import { useState } from 'react'
import type { BlindReplayDrillState } from './adapters/useConvexBlindReplayDrills'
import type { BlindReplayThesis } from './domain/blindReplayDrill'
import { forexPnl } from './domain/trade'
import BlindReplayChart from './BlindReplayChart'

const emptyThesis: BlindReplayThesis = { bias: 'neutral', thesis: '', entryCondition: '', invalidation: '', target: '' }

function utc(value: string) {
  return `${value.replace('T', ' ')} UTC`
}

function money(value: number) {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)
}

function pnlTone(value: number) { return value > 0 ? 'is-positive' : value < 0 ? 'is-negative' : '' }

export default function BlindReplayDrillView({ drill, loading, busy, error, onBack, onCommitThesis, onStep, onEnter, onExit, onFinish }: {
  drill?: BlindReplayDrillState
  loading: boolean
  busy: boolean
  error: string
  onBack: () => void
  onCommitThesis: (thesis: BlindReplayThesis) => Promise<void>
  onStep: () => Promise<void>
  onEnter: (side: 'Long' | 'Short', lots: number) => Promise<void>
  onExit: (positionId: string, lots: number, commission: number) => Promise<void>
  onFinish: (reflection: string) => Promise<void>
}) {
  const [thesis, setThesis] = useState<BlindReplayThesis>(emptyThesis)
  const [entryLots, setEntryLots] = useState('0.10')
  const [exitLots, setExitLots] = useState('0.10')
  const [commission, setCommission] = useState('0')
  const [reflection, setReflection] = useState('')

  if (loading || !drill) return <div className="blind-replay-page"><button className="back-button" type="button" onClick={onBack}>Back to review</button><section className="panel review-empty" role="status">Loading private practice data…</section></div>

  const currentBar = drill.candles.at(-1)
  const net = drill.simulatedNetPnl
  const entryValue = Number(entryLots)
  const exitValue = Number(exitLots)
  const commissionValue = Number(commission)
  const active = drill.status === 'active'
  const awaitingThesis = drill.status === 'awaiting_thesis'

  return <div className="blind-replay-page">
    <div className="blind-replay-topbar"><button className="back-button" type="button" onClick={onBack}>Back to review</button><span className="blind-replay-simulated-label">SIMULATED PRACTICE · NO JOURNAL TRADE</span></div>
    <header className="blind-replay-heading"><div><h1>{drill.pair} practice replay</h1><p className="blind-replay-version-line">Review v{drill.reviewVersion}{drill.planVersion ? ` · Plan v${drill.planVersion}` : ''}{drill.strategyVersion ? ` · Strategy v${drill.strategyVersion}` : ''}</p><p>Write your cutoff view before revealing the next recorded candle. Your fills and result stay separate from journal performance.</p></div><div className="blind-replay-cutoff"><span>Cutoff</span><strong>{utc(drill.cutoffTime)}</strong><small>Thesis saved before the next candle appears</small></div></header>

    {error && <p className="review-feedback review-feedback-error" role="alert">{error}</p>}
    {drill.status === 'completed' && <section className="blind-replay-completion" aria-labelledby="drill-complete-title"><div><h2 id="drill-complete-title">Practice drill complete</h2><p>The recorded Print outcome is now available for comparison. Practice results do not affect your journal.</p></div><div className="blind-replay-outcome"><span>Practice net P&amp;L</span><strong className={pnlTone(net)}>{money(net)}</strong></div>{drill.originalOutcome && <div className="blind-replay-outcome"><span>Recorded Print · {drill.originalOutcome.side}</span><strong className={pnlTone(drill.originalOutcome.netPnl)}>{money(drill.originalOutcome.netPnl)}</strong><small>{drill.originalOutcome.pair} · {drill.originalOutcome.entry} → {drill.originalOutcome.exit}</small></div>}{drill.originalReview?.kind === 'trade' && <div className="blind-replay-original-review"><strong>Your recorded review · v{drill.reviewVersion}</strong><span>Entry: {drill.originalReview.entryAdherence} · Exit: {drill.originalReview.exitAdherence} · Risk: {drill.originalReview.riskAdherence}</span>{drill.originalReview.takeaway && <p>{drill.originalReview.takeaway}</p>}</div>}<p className="blind-replay-saved-reflection">{drill.reflection}</p></section>}

    <section className="blind-replay-chart-panel" aria-labelledby="blind-replay-chart-title"><div className="blind-replay-panel-heading"><div><h2 id="blind-replay-chart-title">Recorded market replay</h2><p>{currentBar ? `${drill.pair} · ${utc(currentBar.time)} · Current bar open ${currentBar.open}` : 'Loading the bounded Print candle window'}</p></div><span>{drill.candles.length} candles revealed</span></div>{currentBar && <BlindReplayChart candles={drill.candles} pair={drill.pair} fills={drill.fills}/>}<p className="blind-replay-method-note">Practice fills use the next revealed one-minute candle open. No spread, intraminute path, or swap simulation. Candle gaps follow the recorded MT5 data; missing bars are never generated.</p></section>

    {awaitingThesis && <section className="blind-replay-thesis panel" aria-labelledby="blind-replay-thesis-title"><div className="blind-replay-section-heading"><div><h2 id="blind-replay-thesis-title">Your view at the cutoff</h2><p>Record what you believe before revealing anything after {utc(drill.cutoffTime)}.</p></div><span>Required first step</span></div><form onSubmit={(event) => { event.preventDefault(); void onCommitThesis(thesis) }}><div className="blind-replay-thesis-grid"><label><span>Directional bias</span><select value={thesis.bias} onChange={(event) => setThesis({ ...thesis, bias: event.target.value as BlindReplayThesis['bias'] })}><option value="bullish">Bullish</option><option value="bearish">Bearish</option><option value="neutral">Neutral / wait</option></select></label><label><span>What is your thesis?</span><textarea rows={3} maxLength={2000} minLength={8} required value={thesis.thesis} onChange={(event) => setThesis({ ...thesis, thesis: event.target.value })} placeholder="Describe what you see and what would change your view"/></label><label><span>Entry condition</span><textarea rows={2} maxLength={800} value={thesis.entryCondition} onChange={(event) => setThesis({ ...thesis, entryCondition: event.target.value })} placeholder="What confirmation would you wait for?"/></label><label><span>Invalidation</span><textarea rows={2} maxLength={800} value={thesis.invalidation} onChange={(event) => setThesis({ ...thesis, invalidation: event.target.value })} placeholder="What would prove this view wrong?"/></label><label><span>Target</span><textarea rows={2} maxLength={800} value={thesis.target} onChange={(event) => setThesis({ ...thesis, target: event.target.value })} placeholder="What is your objective or exit condition?"/></label></div><button className="button button-primary" type="submit" disabled={busy || thesis.thesis.trim().length < 8}>{busy ? 'Saving cutoff view…' : 'Save view and begin replay'}</button></form></section>}

    {active && drill.thesis && <>
      <section className="blind-replay-thesis-summary panel"><div><span className="blind-replay-thesis-bias">{drill.thesis.bias} view</span><h2>Your cutoff thesis</h2><p>{drill.thesis.thesis}</p></div><dl><div><dt>Entry condition</dt><dd>{drill.thesis.entryCondition || 'Not specified'}</dd></div><div><dt>Invalidation</dt><dd>{drill.thesis.invalidation || 'Not specified'}</dd></div><div><dt>Target</dt><dd>{drill.thesis.target || 'Not specified'}</dd></div></dl></section>

      <section className="blind-replay-controls panel" aria-label="Replay and simulation controls"><div className="blind-replay-step-copy"><strong>{drill.hasNext ? 'Ready for the next recorded candle' : 'End of the recorded practice window'}</strong><span>{drill.hasNext ? 'Each step reveals one observed bar. Use the current bar open for a fill.' : 'Close any open practice positions, then record your reflection.'}</span></div>{drill.timeGapMinutes > 1 && drill.hasNext && <p className="blind-replay-gap-note" role="status">The next observed candle is {drill.timeGapMinutes} minutes later. The MT5 window has a data gap here; stepping skips to that candle and does not fill missing minutes.</p>}{drill.currentTime <= drill.cutoffTime && <p className="blind-replay-gap-note" role="status">Save your cutoff view, then reveal the first later candle before placing an entry.</p>}<div className="blind-replay-order-controls"><label><span>Lots</span><input inputMode="decimal" type="number" min="0.01" max="10000" step="0.01" value={entryLots} onChange={(event) => setEntryLots(event.target.value)}/></label><button className="button button-primary" type="button" disabled={busy || !drill.thesis || !drill.hasNext || drill.currentTime <= drill.cutoffTime || !Number.isFinite(entryValue) || entryValue <= 0} onClick={() => void onEnter('Long', entryValue)}>Simulate buy</button><button className="button button-quiet" type="button" disabled={busy || !drill.thesis || !drill.hasNext || drill.currentTime <= drill.cutoffTime || !Number.isFinite(entryValue) || entryValue <= 0} onClick={() => void onEnter('Short', entryValue)}>Simulate sell</button><button className="button button-quiet blind-replay-step-button" type="button" disabled={busy || !drill.hasNext} onClick={() => void onStep()}>{busy ? 'Revealing…' : 'Reveal next candle'}</button></div><div className="blind-replay-fee-controls"><label><span>Close lots</span><input inputMode="decimal" type="number" min="0.01" max="10000" step="0.01" value={exitLots} onChange={(event) => setExitLots(event.target.value)}/></label><label><span>Commission per close (USD)</span><input inputMode="decimal" type="number" min="0" max="1000000" step="0.01" value={commission} onChange={(event) => setCommission(event.target.value)}/></label></div></section>

      <section className="blind-replay-position-panel panel"><div className="blind-replay-section-heading"><div><h2>Practice positions</h2><p>These positions are saved only to this drill.</p></div><strong className={pnlTone(net)}>Practice net {money(net)}</strong></div>{drill.positions.length ? <div className="blind-replay-positions">{drill.positions.map((position) => <article className="blind-replay-position" key={position.id}><div><strong className={position.side === 'Long' ? 'is-positive' : 'is-negative'}>{position.side}</strong><span>{position.remainingLots} lots open · entry {position.entry}</span><small>Opened {utc(`${position.entryDate}T${position.entryTime}`)}</small></div><button className="button button-quiet" type="button" disabled={busy || !Number.isFinite(exitValue) || exitValue <= 0 || !Number.isFinite(commissionValue) || commissionValue < 0 || !currentBar || currentBar.time <= `${position.entryDate}T${position.entryTime}:00`} onClick={() => void onExit(position.id, Math.min(exitValue, position.remainingLots), commissionValue)}>Close {Math.min(exitValue, position.remainingLots)} lots</button></article>)}</div> : <p className="blind-replay-empty-positions">No open practice positions.</p>}{drill.closedTrades.length > 0 && <div className="table-scroll blind-replay-results"><table><thead><tr><th>Side</th><th>Entry</th><th>Exit</th><th>Lots</th><th>Net P&amp;L</th></tr></thead><tbody>{drill.closedTrades.map((trade, index) => { const result = forexPnl(trade).netPnl; return <tr key={`${trade.date}-${trade.entryTime}-${index}`}><td>{trade.side}</td><td>{trade.entry} · {trade.date} {trade.entryTime}</td><td>{trade.exit} · {trade.exitDate ?? trade.date} {trade.exitTime}</td><td>{trade.lots}</td><td className={pnlTone(result)}>{money(result)}</td></tr> })}</tbody></table></div>}</section>

      {drill.canFinish && <section className="blind-replay-reflection panel"><div><h2>What will you carry forward?</h2><p>Write what you learned from the replay before comparing with the recorded outcome.</p></div><label><span>Post-drill reflection</span><textarea rows={4} maxLength={2000} minLength={5} value={reflection} onChange={(event) => setReflection(event.target.value)} placeholder="What did you notice? Would you take the same setup?"/></label><button className="button button-primary" type="button" disabled={busy || reflection.trim().length < 5} onClick={() => void onFinish(reflection)}>{busy ? 'Saving reflection…' : 'Finish drill and compare outcome'}</button></section>}
    </>}
  </div>
}
