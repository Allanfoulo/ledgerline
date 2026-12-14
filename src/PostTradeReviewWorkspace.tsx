import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent, PointerEvent } from 'react'
import { chartAnalysisProviderCatalog } from './domain/chartAnalysis'
import { supportedPairs, type Pair, type Side } from './domain/trade'
import { validateScreenshotTradeDraft, type PostTradeAnalysis, type PostTradeMarker, type ScreenshotTradeDraft } from './domain/postTradeReview'
import { useConvexPostTradeReviews } from './adapters/useConvexPostTradeReviews'
import type { PostTradeDetail } from './adapters/useConvexPostTradeReviews'

export type PostTradeMode = 'mt5' | 'screenshot' | null
type Props = { authenticated: boolean; accountId?: string; mode: PostTradeMode; onModeChange: (mode: PostTradeMode) => void; onOpenTrade: (printId: string) => void }
type AnalysisRun = PostTradeDetail['analyses'][number]
type MarkerDrag = { index: number; pointerId: number }

const maxImageBytes = 8 * 1024 * 1024
const maxPreviewBytes = 450_000
const blankDraft = (): ScreenshotTradeDraft => ({ setup: '', fills: [], markers: [] })

async function toBase64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not prepare a chart preview.'))
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.readAsDataURL(blob)
  })
}

async function makePreview(file: File) {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 1600 / bitmap.width, 1200 / bitmap.height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not prepare a chart preview.')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.88, 0.8, 0.72, 0.64, 0.56, 0.48]) {
      const preview = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
      if (preview && preview.size <= maxPreviewBytes) return toBase64(preview)
    }
    throw new Error('This image could not be reduced to a safe preview size. Choose a smaller chart image.')
  } finally { bitmap.close() }
}

function numberValue(value: string) { return value.trim() === '' ? undefined : Number(value) }
function markerName(marker: PostTradeMarker) { return marker.kind === 'signal' ? marker.signalName || 'Signal' : marker.kind === 'entry' ? 'Entry' : 'Exit' }
function fillLabel(action: string) { return action === 'Buy' ? 'Buy' : 'Sell' }
function analysisStatus(run?: AnalysisRun) { return run?.reviewState === 'accepted' ? 'Reviewed' : run?.reviewState === 'dismissed' ? 'Dismissed' : run?.reviewState === 'superseded' ? 'Replaced' : 'Needs review' }

export default function PostTradeReviewWorkspace({ authenticated, accountId, mode, onModeChange, onOpenTrade }: Props) {
  const [intakeId, setIntakeId] = useState<string | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [uploadBusy, setUploadBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [providerId, setProviderId] = useState<string>(chartAnalysisProviderCatalog[0].id)
  const [modelId, setModelId] = useState<string>(chartAnalysisProviderCatalog[0].models[0].id)
  const [strategyVersionId, setStrategyVersionId] = useState('')
  const [imageUrl, setImageUrl] = useState('')
  const [draft, setDraft] = useState<ScreenshotTradeDraft>(blankDraft)
  const [workingAnalysis, setWorkingAnalysis] = useState<PostTradeAnalysis | null>(null)
  const [drag, setDrag] = useState<MarkerDrag | null>(null)
  const imageFrame = useRef<HTMLDivElement>(null)
  const data = useConvexPostTradeReviews(authenticated, accountId, intakeId)
  const detail = data.detail ?? undefined
  const intake = detail?.intake
  const latestRun = detail?.analyses.find((run) => run.id === intake?.latestAnalysisRunId)
  const activeAnalysis = workingAnalysis ?? latestRun?.reviewedSuggestions ?? latestRun?.suggestions ?? null
  const selectedStrategy = data.strategyChoices?.find((strategy) => strategy.id === strategyVersionId)
  const draftIssues = useMemo(() => validateScreenshotTradeDraft(draft), [draft])
  const strategyConfirmed = !!intake?.strategyContextConfirmed && (strategyVersionId === (intake.strategyVersionId ?? ''))
  const currentProvider = chartAnalysisProviderCatalog.find((item) => item.id === providerId) ?? chartAnalysisProviderCatalog[0]
  const isReadOnly = intake?.status === 'confirmed' || intake?.status === 'dismissed'

  useEffect(() => {
    setIntakeId(null)
    setError('')
    setMessage('')
    setImageUrl('')
    setWorkingAnalysis(null)
    setDraft(blankDraft())
  }, [mode])

  useEffect(() => {
    if (!intake) return
    setStrategyVersionId(intake.strategyVersionId ?? intake.suggestedStrategyVersionId ?? '')
    setDraft(intake.draft ?? blankDraft())
  }, [intake?.id])

  useEffect(() => {
    setWorkingAnalysis(null)
  }, [intake?.id, intake?.latestAnalysisRunId])

  useEffect(() => {
    const imageId = detail?.image?.id
    let current = true
    setImageUrl('')
    if (imageId) void data.getImage(imageId).then((value) => { if (current) setImageUrl(value ?? '') }).catch(() => { if (current) setImageUrl('') })
    return () => { current = false }
  }, [detail?.image?.id])

  useEffect(() => {
    if (!drag) return
    const move = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== drag.pointerId || !imageFrame.current) return
      const bounds = imageFrame.current.getBoundingClientRect()
      const xPercent = Math.max(0, Math.min(100, ((event.clientX - bounds.left) / bounds.width) * 100))
      const yPercent = Math.max(0, Math.min(100, ((event.clientY - bounds.top) / bounds.height) * 100))
      updateMarker(drag.index, { xPercent, yPercent })
    }
    const stop = () => setDrag(null)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop) }
  }, [drag, activeAnalysis])

  function updateMarker(index: number, change: Partial<PostTradeMarker>) {
    setWorkingAnalysis((current) => {
      const source = current ?? latestRun?.reviewedSuggestions ?? latestRun?.suggestions
      if (!source) return current
      return { ...source, markers: source.markers.map((marker, markerIndex) => markerIndex === index ? { ...marker, ...change } : marker) }
    })
  }

  function showError(reason: unknown) { setError(reason instanceof Error ? reason.message : 'Could not save this post-trade review. Check your connection and try again.'); setMessage('') }
  async function perform(action: () => Promise<unknown>, success: string) {
    setActionBusy(true); setError(''); setMessage('')
    try { await action(); setMessage(success) } catch (reason) { showError(reason) } finally { setActionBusy(false) }
  }

  async function beginMt5(printId: string) {
    setActionBusy(true); setError(''); setMessage('')
    try { const created = await data.createMt5Intake(printId); setIntakeId(String(created)) }
    catch (reason) { showError(reason) }
    finally { setActionBusy(false) }
  }

  async function beginScreenshot(account: string) {
    setActionBusy(true); setError(''); setMessage('')
    try { const created = await data.createScreenshotDraft(account); setIntakeId(String(created)) }
    catch (reason) { showError(reason) }
    finally { setActionBusy(false) }
  }

  async function uploadImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !intakeId) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size <= 0 || file.size > maxImageBytes) { setError('Choose a PNG, JPEG, or WebP chart image smaller than 8 MB.'); return }
    setUploadBusy(true); setError(''); setMessage('')
    try {
      const previewBase64 = await makePreview(file)
      const reservation = await data.createUploadUrl(intakeId)
      const response = await fetch(reservation.uploadUrl, { method: 'POST', headers: { 'Content-Type': file.type }, body: file })
      if (!response.ok) throw new Error('The chart could not be uploaded. Check your connection and try again.')
      const uploaded = await response.json() as { storageId?: string }
      if (!uploaded.storageId) throw new Error('The chart upload did not return a storage reference.')
      const attached = await data.addImage({ intakeId, reservationId: String(reservation.reservationId), storageId: uploaded.storageId, previewBase64 }) as { error?: string }
      if (attached.error) throw new Error(attached.error)
      setMessage('Chart saved to this review. The original image is kept as private evidence.')
    } catch (reason) { showError(reason) } finally { setUploadBusy(false) }
  }

  async function confirmStrategy(value?: string) {
    if (!intake || !intakeId) return
    await perform(async () => {
      await data.selectStrategy({ intakeId, expectedRevision: intake.revision, strategyVersionId: value || undefined })
      setStrategyVersionId(value ?? '')
    }, value ? 'Strategy version confirmed for this analysis.' : 'Confirmed analysis without a strategy.')
  }

  async function analyzeChart() {
    if (!intakeId) return
    await perform(async () => {
      const result = await data.analyze({ intakeId, provider: providerId, model: modelId }) as { suggestions: PostTradeAnalysis }
      setWorkingAnalysis(result.suggestions)
      setMessage('Analysis ready. Check every marker and signal against the chart before accepting it.')
    }, 'Chart analysis complete.')
  }

  async function saveAnalysis(decision: 'accept' | 'dismiss') {
    if (!intake || !intakeId || !latestRun || !activeAnalysis) return
    await perform(async () => {
      await data.saveReviewDraft({ intakeId, expectedRevision: intake.revision, analysisRunId: latestRun.id, decision, reviewedSuggestions: activeAnalysis })
      if (decision === 'accept') setWorkingAnalysis(activeAnalysis)
      else setWorkingAnalysis(null)
    }, decision === 'accept' ? 'Reviewed analysis saved. These annotations remain separate from execution facts.' : 'This post-trade intake was dismissed.')
  }

  async function saveScreenshotDraft() {
    if (!intake || !intakeId) return
    await perform(async () => { const revision = await data.saveDraft({ intakeId, expectedRevision: intake.revision, draft }); setDraft(draft); return revision }, 'Screenshot trade draft saved. Nothing has been added to the journal yet.')
  }

  async function confirmScreenshot() {
    if (!intake || !intakeId) return
    await perform(async () => {
      const revision = await data.saveDraft({ intakeId, expectedRevision: intake.revision, draft })
      const result = await data.confirmScreenshotTrade({ intakeId, expectedRevision: revision }) as { printId: string }
      setMessage('Trade confirmed from your screenshot and details.')
      onOpenTrade(result.printId)
    }, 'Screenshot trade confirmed.')
  }

  function startFillDraftFromMarkers() {
    if (!activeAnalysis) return
    const executionMarkers = activeAnalysis.markers.filter((marker) => marker.kind === 'entry' || marker.kind === 'exit').sort((a, b) => a.xPercent - b.xPercent)
    if (executionMarkers.length < 2) return
    setDraft((current) => ({ ...current, markers: activeAnalysis.markers, fills: executionMarkers.map((marker) => ({ kind: marker.kind as 'entry' | 'exit', date: '', time: '', price: marker.price })) }))
  }

  const imageSection = intake && <section className="posttrade-section" aria-labelledby="posttrade-chart-heading">
    <div className="posttrade-section-heading"><div><span className="posttrade-kicker">Chart evidence</span><h2 id="posttrade-chart-heading">Add the chart you want to review</h2><p>The uploaded original stays attached to this private journal record. A smaller preview is used for display.</p></div><label className="button button-quiet posttrade-upload-button">{uploadBusy ? 'Uploading chart…' : detail?.image ? 'Replace chart image' : 'Choose chart image'}<input type="file" accept="image/png,image/jpeg,image/webp" disabled={uploadBusy || isReadOnly} onChange={(event) => void uploadImage(event)}/></label></div>
    {imageUrl ? <div className="posttrade-image-frame" ref={imageFrame}><img src={imageUrl} alt="Uploaded post-trade chart with adjustable review annotations"/>{activeAnalysis?.markers.map((marker, index) => <button key={index} type="button" className={'posttrade-marker posttrade-marker-' + marker.kind} style={{ left: marker.xPercent + '%', top: marker.yPercent + '%' }} aria-label={markerName(marker) + ' marker, ' + marker.confidence + ' confidence. Use arrow keys to adjust.'} title={markerName(marker) + ' · ' + marker.confidence + ' confidence'} disabled={isReadOnly || !latestRun} onPointerDown={(event: PointerEvent<HTMLButtonElement>) => { if (!latestRun || isReadOnly) return; event.preventDefault(); setDrag({ index, pointerId: event.pointerId }) }} onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => { const delta = event.shiftKey ? 1 : 0.25; const directions: Record<string, Partial<PostTradeMarker>> = { ArrowLeft: { xPercent: Math.max(0, marker.xPercent - delta) }, ArrowRight: { xPercent: Math.min(100, marker.xPercent + delta) }, ArrowUp: { yPercent: Math.max(0, marker.yPercent - delta) }, ArrowDown: { yPercent: Math.min(100, marker.yPercent + delta) } }; const update = directions[event.key]; if (update) { event.preventDefault(); updateMarker(index, update) } }}>{marker.kind === 'signal' ? 'S' : marker.kind === 'entry' ? 'E' : 'X'}</button>)}</div> : detail?.image ? <p className="posttrade-inline-state" role="status">Loading the saved chart preview…</p> : <div className="posttrade-empty-chart"><strong>No chart attached yet</strong><span>Choose a screenshot of the execution. PNG, JPEG, and WebP are supported.</span></div>}
    {detail?.image && <p className="posttrade-image-caption">Original image attached · {(detail.image.size / 1024).toFixed(0)} KB · Stored in your journal’s private file storage.</p>}
  </section>

  if (!authenticated) return <section className="panel posttrade-launcher"><h2>Sign in to review a trade</h2><p>Post-trade chart reviews are saved to your authenticated journal.</p></section>
  if (!mode) return <section className="posttrade-launcher" aria-labelledby="posttrade-launcher-heading">
    <div className="posttrade-launcher-heading"><div><span className="posttrade-kicker">After the trade</span><h2 id="posttrade-launcher-heading">Post-trade review</h2><p>Review an imported execution with a chart, or create a trade draft from a screenshot. AI annotations stay suggestions until you review them.</p></div><span className="posttrade-source-tag">Separate from your pre-market plan</span></div>
    <div className="posttrade-entry-actions"><button type="button" className="posttrade-entry-card" onClick={() => onModeChange('mt5')}><span className="posttrade-entry-number">01</span><strong>MT5 trade + screenshot</strong><small>Choose a closed import. Keep fills, costs, and timestamps from MT5, then review the chart and strategy signals.</small><span className="posttrade-entry-cta">Review imported trades →</span></button><button type="button" className="posttrade-entry-card" disabled={!accountId} onClick={() => onModeChange('screenshot')}><span className="posttrade-entry-number">02</span><strong>Screenshot only</strong><small>Upload the chart, review suggested markers, then enter and confirm every execution detail before a trade is created.</small><span className="posttrade-entry-cta">Create screenshot draft →</span></button></div>
    {!accountId && <p className="posttrade-inline-state">Choose a trading account to start a post-trade review.</p>}
  </section>

  if (!intakeId) return <section className="posttrade-flow">
    <button type="button" className="back-button" onClick={() => onModeChange(null)}>Back to Review Queue</button>
    <div className="posttrade-flow-heading"><div><span className="posttrade-kicker">Post-trade review</span><h2>{mode === 'mt5' ? 'Choose a closed MT5 trade' : 'Screenshot-only trade'}</h2><p>{mode === 'mt5' ? 'MT5 values stay read-only. Choose an import to attach chart evidence and review it.' : 'Save an unconfirmed draft first. Your journal trade is created only after you verify all fills and costs.'}</p></div></div>
    {error && <p className="review-feedback review-feedback-error" role="alert">{error}</p>}
    {mode === 'mt5' && !accountId && <div className="posttrade-empty-chart"><strong>No account selected</strong><span>Choose the account that received the MT5 import before reviewing closed trades.</span></div>}
    {mode === 'mt5' && accountId && <div className="posttrade-trade-list">{data.mt5Trades === undefined ? <p className="posttrade-inline-state" role="status">Loading closed MT5 trades…</p> : data.mt5Trades.length === 0 ? <div className="posttrade-empty-chart"><strong>No closed MT5 trades are ready</strong><span>Closed supported Forex and XAU/USD imports with a Trade Print appear here.</span></div> : data.mt5Trades.map((trade) => <article className="posttrade-trade-row" key={trade.printId}><div><span className="posttrade-source-tag">MT5 import</span><h3>{trade.pair} <span className={trade.side === 'Long' ? 'review-long' : 'review-short'}>{trade.side}</span></h3><p>Entry {trade.date} {trade.entryTime} UTC · Exit {trade.exitDate ?? trade.date} {trade.exitTime} UTC</p><small>{trade.lots} lots · {trade.status === 'captured' ? 'Trade Print captured' : 'Trade Print available'}</small></div><div className="posttrade-trade-actions">{trade.intakeId && <button type="button" className="button button-quiet" onClick={() => setIntakeId(String(trade.intakeId))}>Resume review</button>}<button type="button" className="button button-primary" disabled={actionBusy} onClick={() => void beginMt5(trade.printId)}>{actionBusy ? 'Opening…' : trade.intakeId ? 'Open review' : 'Review this trade'}</button></div></article>)}</div>}
    {mode === 'screenshot' && <div className="posttrade-screenshot-start"><div className="posttrade-empty-chart"><strong>Start with your chart</strong><span>The image and any AI interpretation will remain a draft until you confirm the actual trade details.</span></div><button type="button" className="button button-primary" disabled={!accountId || actionBusy} onClick={() => accountId && void beginScreenshot(accountId)}>{actionBusy ? 'Creating draft…' : 'Create screenshot draft'}</button><div className="posttrade-draft-list"><h3>Unconfirmed screenshot drafts</h3>{data.screenshotDrafts === undefined ? <p className="posttrade-inline-state" role="status">Loading saved drafts…</p> : !data.screenshotDrafts.length ? <p className="posttrade-inline-state">No screenshot drafts yet.</p> : data.screenshotDrafts.map((row) => <button type="button" className="posttrade-draft-row" key={row.id} onClick={() => setIntakeId(String(row.id))}><span><strong>{row.pair || 'Screenshot trade draft'}{row.side ? ' · ' + row.side : ''}</strong><small>{row.imageAttached ? 'Chart attached' : 'Chart needed'} · Updated {new Date(row.updatedAt).toLocaleString()}</small></span><span className="review-state review-state-needs_review">{row.status.replaceAll('_', ' ')}</span></button>)}</div></div>}
  </section>

  if (!detail || !intake) return <section className="posttrade-flow"><button type="button" className="back-button" onClick={() => setIntakeId(null)}>Back to {mode === 'mt5' ? 'closed trades' : 'screenshot drafts'}</button><p className="posttrade-inline-state" role="status">Loading the saved post-trade review…</p></section>

  const sourceFills = detail.executions.length ? detail.executions : detail.trade ? [
    { action: detail.trade.side === 'Long' ? 'Buy' as const : 'Sell' as const, date: detail.trade.date, time: detail.trade.entryTime, price: detail.trade.entry, lots: detail.trade.lots },
    { action: detail.trade.side === 'Long' ? 'Sell' as const : 'Buy' as const, date: detail.trade.exitDate ?? detail.trade.date, time: detail.trade.exitTime, price: detail.trade.exit ?? detail.trade.entry, lots: detail.trade.lots },
  ] : []
  const strategyIsCurrent = strategyConfirmed
  const analysisCanRun = !!detail.image && strategyIsCurrent && !isReadOnly
  const recentRun = latestRun
  const suggestedFills = activeAnalysis?.markers.filter((marker) => marker.kind === 'entry' || marker.kind === 'exit') ?? []

  return <section className="posttrade-flow" aria-labelledby="posttrade-flow-title">
    <div className="posttrade-flow-top"><button type="button" className="back-button" onClick={() => intake.status === 'confirmed' && intake.printId ? onOpenTrade(String(intake.printId)) : setIntakeId(null)}>{intake.status === 'confirmed' ? 'Open saved trade review' : 'Back to ' + (mode === 'mt5' ? 'closed trades' : 'screenshot drafts')}</button><span className={'posttrade-source-tag' + (intake.source === 'screenshot' ? ' posttrade-source-screenshot' : '')}>{intake.source === 'mt5' ? 'MT5 import' : 'Screenshot-only draft'}</span>{intake.source === 'mt5' && intake.printId && <button type="button" className="button button-quiet" onClick={() => onOpenTrade(String(intake.printId))}>Open execution reflection</button>}</div>
    <div className="posttrade-flow-heading"><div><span className="posttrade-kicker">{detail.account.name}</span><h2 id="posttrade-flow-title">{intake.source === 'mt5' && detail.trade ? detail.trade.pair + ' · ' + detail.trade.side : 'Review the screenshot, then confirm the trade'}</h2><p>{intake.source === 'mt5' ? 'Broker execution values are source facts. Chart markers and strategy observations are editable analysis.' : 'The chart can suggest locations; only your confirmed values become journal execution facts.'}</p></div><span className={'review-state review-state-' + intake.status}>{intake.status.replaceAll('_', ' ')}</span></div>
    {error && <p className="review-feedback review-feedback-error" role="alert">{error}</p>}{message && <p className="review-feedback" role="status">{message}</p>}
    {imageSection}

    {intake.source === 'mt5' && detail.trade && <section className="posttrade-section" aria-labelledby="posttrade-source-heading"><div className="posttrade-section-heading"><div><span className="posttrade-kicker">Source record</span><h2 id="posttrade-source-heading">Read-only MT5 execution</h2><p>These values are sent as limited context for chart matching. Account identifiers, broker identifiers, fees, and credentials are not sent.</p></div></div><div className="posttrade-source-facts"><div><span>Position</span><strong>{detail.trade.side} · {detail.trade.lots} lots</strong></div><div><span>Entry</span><strong>{detail.trade.entry} · {detail.trade.date} {detail.trade.entryTime} UTC</strong></div><div><span>Exit</span><strong>{detail.trade.exit} · {detail.trade.exitDate ?? detail.trade.date} {detail.trade.exitTime} UTC</strong></div><div><span>Commission + swap</span><strong>{(detail.trade.commission ?? 0).toFixed(2)} + {(detail.trade.swap ?? 0).toFixed(2)} USD</strong></div></div></section>}

    <section className="posttrade-section" aria-labelledby="posttrade-strategy-heading"><div className="posttrade-section-heading"><div><span className="posttrade-kicker">Strategy context</span><h2 id="posttrade-strategy-heading">Choose the version to compare</h2><p>Any plan suggestion is a convenience only. Confirm a specific strategy version or explicitly continue without one.</p></div></div><div className="posttrade-strategy-controls"><label className="review-answer-field"><span>Strategy version</span><select value={strategyVersionId} disabled={isReadOnly || actionBusy} onChange={(event) => setStrategyVersionId(event.target.value)}><option value="">No strategy</option>{data.strategyChoices?.map((choice) => <option key={choice.id} value={choice.id}>{choice.name} · v{choice.version}</option>)}</select></label><button type="button" className="button button-quiet" disabled={isReadOnly || actionBusy || strategyIsCurrent} onClick={() => void confirmStrategy(strategyVersionId || undefined)}>{strategyIsCurrent ? 'Strategy choice confirmed' : strategyVersionId ? 'Confirm strategy version' : 'Continue without a strategy'}</button></div>{selectedStrategy && <div className="posttrade-strategy-summary"><strong>{selectedStrategy.name} · Version {selectedStrategy.version}</strong>{selectedStrategy.description && <p>{selectedStrategy.description}</p>}{selectedStrategy.signals.length > 0 && <ul>{selectedStrategy.signals.map((signal) => <li key={signal.name}><strong>{signal.name}</strong>{signal.description ? ' — ' + signal.description : ''}</li>)}</ul>}</div>}
    </section>

    <section className="posttrade-section" aria-labelledby="posttrade-analysis-heading"><div className="posttrade-section-heading"><div><span className="posttrade-kicker">AI-assisted chart review</span><h2 id="posttrade-analysis-heading">Inspect markers and strategy signals</h2><p>Locations are approximate image annotations. Drag a marker or focus it and use arrow keys to adjust; Shift + arrow moves it farther.</p></div><span className="review-state review-state-needs_review">Suggestions need your review</span></div><div className="posttrade-analysis-controls"><label className="review-answer-field"><span>Analysis provider</span><select value={providerId} disabled={actionBusy || isReadOnly} onChange={(event) => { const next = chartAnalysisProviderCatalog.find((item) => item.id === event.target.value); if (next) { setProviderId(next.id); setModelId(next.models[0].id) } }}>{chartAnalysisProviderCatalog.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}</select></label><label className="review-answer-field"><span>Model</span><select value={modelId} disabled={actionBusy || isReadOnly} onChange={(event) => setModelId(event.target.value)}>{currentProvider.models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}</select></label><button className="button button-primary" type="button" disabled={!analysisCanRun || actionBusy || uploadBusy} onClick={() => void analyzeChart()}>{actionBusy ? 'Analyzing…' : recentRun ? 'Analyze again' : 'Analyze chart'}</button></div><p className="posttrade-inline-state">{currentProvider.dataUseNotice} Provider API requests may incur usage charges.</p>
      {!detail.image && <p className="posttrade-inline-state">Attach a chart to start analysis.</p>}{detail.image && !strategyIsCurrent && <p className="posttrade-inline-state">Confirm your strategy choice, including “No strategy,” before sending the chart for analysis.</p>}
      {recentRun && <div className="posttrade-analysis-result"><div className="posttrade-analysis-result-heading"><div><strong>{recentRun.provider} · {recentRun.model}</strong><span>{analysisStatus(recentRun)} · {new Date(recentRun.createdAt).toLocaleString()}</span></div>{recentRun.usage?.totalTokens !== undefined && <small>{recentRun.usage.totalTokens.toLocaleString()} tokens</small>}</div>{activeAnalysis && <>
        <div className="posttrade-marker-evidence"><h3>Chart markers</h3>{activeAnalysis.markers.length ? activeAnalysis.markers.map((marker, index) => { const fill = marker.sourceFillIndex === undefined ? undefined : sourceFills[marker.sourceFillIndex]; return <article key={index}><span className={'posttrade-marker-key posttrade-marker-key-' + marker.kind}>{markerName(marker)}</span><div><strong>{marker.signalName ?? (fill ? fill.action + ' fill ' + (marker.sourceFillIndex! + 1) : markerName(marker))}</strong><p>{marker.evidence}</p><small>{fill ? 'MT5 source fact · ' + fill.date + ' ' + fill.time + ' UTC · ' + fill.price + ' · ' + fill.lots + ' lots' : 'AI suggestion · ' + (marker.price !== undefined ? 'price ' + marker.price.toLocaleString(undefined, { maximumFractionDigits: 5 }) : 'price not readable') + ' · ' + (marker.time ? 'time ' + marker.time + ' (verify chart timezone)' : 'time not readable') + ' · ' + marker.confidence + ' confidence'}</small></div></article> }) : <p className="posttrade-inline-state">No entry, exit, or signal markers were identified.</p>}</div>
        <div className="posttrade-signal-list"><h3>Strategy signals</h3>{activeAnalysis.signalObservations.length ? activeAnalysis.signalObservations.map((signal, index) => <article key={signal.signalName + index}><span className={'posttrade-signal-state posttrade-signal-' + signal.status}>{signal.status.replaceAll('_', ' ')}</span><div><strong>{signal.signalName}</strong><p>{signal.evidence}</p></div></article>) : <p className="posttrade-inline-state">No strategy signal observations were returned for this image.</p>}</div>
        {intake.source === 'mt5' && <div className="posttrade-fill-annotations"><h3>Matched MT5 fills</h3>{activeAnalysis.markers.filter((marker) => marker.sourceFillIndex !== undefined).map((marker, index) => { const fill = sourceFills[marker.sourceFillIndex!]; return <p key={index}><strong>{markerName(marker)}</strong> · {fill ? fillLabel(fill.action) + ' ' + fill.date + ' ' + fill.time + ' UTC at ' + fill.price + ' (' + fill.lots + ' lots)' : 'Source fill unavailable'} · chart point is approximate</p> })}{!activeAnalysis.markers.some((marker) => marker.sourceFillIndex !== undefined) && <p className="posttrade-inline-state">No exact fill-to-marker match was clear. Execution facts remain available in the source record.</p>}</div>}
        <div className="posttrade-analysis-actions"><span>Saving a reviewed version does not change MT5 facts or self-reported adherence.</span><div><button type="button" className="button button-primary" disabled={actionBusy || isReadOnly || !latestRun} onClick={() => void saveAnalysis('accept')}>{actionBusy ? 'Saving…' : 'Accept reviewed analysis'}</button></div></div>
      </>}</div>}
    </section>

    {intake.source === 'screenshot' && intake.status !== 'confirmed' && intake.status !== 'dismissed' && <section className="posttrade-section" aria-labelledby="posttrade-draft-heading"><div className="posttrade-section-heading"><div><span className="posttrade-kicker">Unconfirmed draft</span><h2 id="posttrade-draft-heading">Enter the execution details</h2><p>AI marker prices and times are suggestions only. Check them against your records, add every partial entry and exit, and confirm all costs including zero.</p></div></div><div className="posttrade-draft-fields"><label className="review-answer-field"><span>Instrument</span><select value={draft.pair ?? ''} disabled={isReadOnly} onChange={(event) => setDraft({ ...draft, pair: (event.target.value || undefined) as Pair | undefined })}><option value="">Choose instrument</option>{supportedPairs.map((pair) => <option key={pair} value={pair}>{pair}</option>)}</select></label><label className="review-answer-field"><span>Position direction</span><select value={draft.side ?? ''} disabled={isReadOnly} onChange={(event) => setDraft({ ...draft, side: (event.target.value || undefined) as Side | undefined })}><option value="">Choose direction</option><option value="Long">Long</option><option value="Short">Short</option></select></label><label className="review-answer-field"><span>Setup / strategy label</span><input value={draft.setup} maxLength={120} disabled={isReadOnly} onChange={(event) => setDraft({ ...draft, setup: event.target.value })} placeholder={selectedStrategy?.name ?? 'Optional setup name'}/></label><label className="review-answer-field"><span>Commission (USD)</span><input type="number" min="0" step="any" value={draft.commission ?? ''} disabled={isReadOnly} onChange={(event) => setDraft({ ...draft, commission: numberValue(event.target.value) })} placeholder="Enter 0 if none"/></label><label className="review-answer-field"><span>Swap (USD)</span><input type="number" step="any" value={draft.swap ?? ''} disabled={isReadOnly} onChange={(event) => setDraft({ ...draft, swap: numberValue(event.target.value) })} placeholder="Enter 0 if none"/></label></div>
      {activeAnalysis && suggestedFills.length > 0 && <div className="posttrade-suggestion-tools"><span>{suggestedFills.length} AI entry/exit marker{suggestedFills.length === 1 ? '' : 's'} available. Prices can be copied as suggestions; confirm each date, UTC time, and size.</span><div><button type="button" className="text-button" disabled={isReadOnly} onClick={() => setDraft({ ...draft, markers: activeAnalysis.markers })}>Save annotations with draft</button><button type="button" className="text-button" disabled={isReadOnly || draft.fills.length > 0 || suggestedFills.length < 2} onClick={startFillDraftFromMarkers}>Use markers to start fills</button></div></div>}
      <div className="posttrade-fill-editor"><div className="posttrade-fill-editor-heading"><div><h3>Execution fills</h3><p>Scale in before the first exit. Fill times are UTC with minute precision.</p></div><div><button type="button" className="button button-quiet" disabled={isReadOnly || draft.fills.some((fill) => fill.kind === 'exit') || draft.fills.length >= 100} onClick={() => setDraft({ ...draft, fills: [...draft.fills, { kind: 'entry', date: '', time: '' }] })}>Add entry</button><button type="button" className="button button-quiet" disabled={isReadOnly || !draft.fills.some((fill) => fill.kind === 'entry') || draft.fills.length >= 100} onClick={() => setDraft({ ...draft, fills: [...draft.fills, { kind: 'exit', date: '', time: '' }] })}>Add exit</button></div></div>
        {draft.fills.length === 0 ? <div className="posttrade-empty-chart"><strong>No fills recorded</strong><span>Add the first entry fill, then add any additional scale-ins and exits in order.</span></div> : <div className="posttrade-fill-list">{draft.fills.map((fill, index) => <div className="posttrade-fill-row" key={index}><span className={'posttrade-fill-index posttrade-fill-' + fill.kind}>{String(index + 1).padStart(2, '0')}</span><label><span>Type</span><select value={fill.kind} disabled={isReadOnly || draft.fills.slice(0, index).some((previous) => previous.kind === 'exit')} onChange={(event) => setDraft({ ...draft, fills: draft.fills.map((row, rowIndex) => rowIndex === index ? { ...row, kind: event.target.value as 'entry' | 'exit' } : row) })}><option value="entry">Entry</option><option value="exit">Exit</option></select></label><label><span>Date (UTC)</span><input type="date" value={fill.date} disabled={isReadOnly} onChange={(event) => setDraft({ ...draft, fills: draft.fills.map((row, rowIndex) => rowIndex === index ? { ...row, date: event.target.value } : row) })}/></label><label><span>Time (UTC)</span><input type="time" value={fill.time} disabled={isReadOnly} onChange={(event) => setDraft({ ...draft, fills: draft.fills.map((row, rowIndex) => rowIndex === index ? { ...row, time: event.target.value } : row) })}/></label><label><span>Price</span><input type="number" min="0" step="any" value={fill.price ?? ''} disabled={isReadOnly} onChange={(event) => setDraft({ ...draft, fills: draft.fills.map((row, rowIndex) => rowIndex === index ? { ...row, price: numberValue(event.target.value) } : row) })} placeholder="Execution price"/></label><label><span>Lots</span><input type="number" min="0" step="any" value={fill.lots ?? ''} disabled={isReadOnly} onChange={(event) => setDraft({ ...draft, fills: draft.fills.map((row, rowIndex) => rowIndex === index ? { ...row, lots: numberValue(event.target.value) } : row) })} placeholder="Size"/></label><button type="button" className="text-button" aria-label={'Remove fill ' + (index + 1)} disabled={isReadOnly} onClick={() => setDraft({ ...draft, fills: draft.fills.filter((_, rowIndex) => rowIndex !== index) })}>Remove</button></div>)}</div>}
      </div>
      {!!draftIssues.length && <ul className="posttrade-validation-list" aria-label="Trade details still needed">{draftIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
      <div className="posttrade-analysis-actions"><span>Save keeps this as an unconfirmed draft. Confirming creates a closed trade and a screenshot-origin Trade Print.</span><div><button type="button" className="button button-quiet" disabled={actionBusy || isReadOnly} onClick={() => void saveScreenshotDraft()}>{actionBusy ? 'Saving…' : 'Save draft'}</button><button type="button" className="button button-primary" disabled={actionBusy || isReadOnly || !detail.image || !strategyIsCurrent || draftIssues.length > 0} onClick={() => void confirmScreenshot()}>{actionBusy ? 'Confirming…' : 'Confirm trade and open review'}</button></div></div>
      {!strategyIsCurrent && <p className="posttrade-inline-state">Confirm a strategy choice or choose “No strategy” before creating the journal trade.</p>}
    </section>}

    {intake.status === 'confirmed' && detail.trade && <section className="posttrade-confirmed-card"><div><span className="posttrade-kicker">Trade created</span><h2>{detail.trade.pair} · {detail.trade.side}</h2><p>{detail.trade.date} {detail.trade.entryTime} UTC to {detail.trade.exitDate ?? detail.trade.date} {detail.trade.exitTime} UTC · Screenshot-origin Trade Print</p></div><button type="button" className="button button-primary" onClick={() => detail.intake.printId && onOpenTrade(String(detail.intake.printId))}>Open post-trade review</button></section>}
    {!isReadOnly && <div className="posttrade-flow-footer"><button type="button" className="text-button" disabled={actionBusy} onClick={() => { if (!intakeId) return; void perform(() => data.dismiss({ intakeId, expectedRevision: intake.revision }), 'Post-trade intake dismissed.') }}>Dismiss this intake</button><button type="button" className="text-button" onClick={() => setIntakeId(null)}>Save progress and return to list</button></div>}
  </section>
}
