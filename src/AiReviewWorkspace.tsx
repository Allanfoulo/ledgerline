import { useEffect, useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { acceptChartAnalysis } from './application/acceptChartAnalysis'
import type { ChartAnalysisDraft } from './domain/chartAnalysis'
import { blankExecutionPlan } from './domain/executionPlan'
import PlanImageWorkflow from './PlanImageWorkflow'

type ReviewState = 'draft' | 'needs_review' | 'accepted' | 'dismissed' | 'superseded'
type ReviewItem = { id: string; accountId?: string; title: string; revision: number; updatedAt: number; analysisRunId?: string; imageId?: string; provider?: string; model?: string; reviewState: ReviewState }
type PlanDetail = { id: string; draft?: ReturnType<typeof blankExecutionPlan>; revision: number; status: string; workflowStage: string }

function stateLabel(state: ReviewState) {
  return state === 'needs_review' ? 'Needs review' : state === 'dismissed' ? 'Dismissed' : state === 'accepted' ? 'Moved to pre-market' : state === 'superseded' ? 'Replaced by a newer analysis' : 'Draft'
}

export default function AiReviewWorkspace({ accountId }: { accountId: string }) {
  const queue = useQuery(api.planImages.reviewQueue, accountId ? { accountId: accountId as Id<'tradingAccounts'> } : 'skip') as ReviewItem[] | undefined
  const [selectedPlanId, setSelectedPlanId] = useState('')
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const createDraft = useMutation(api.executionPlans.createDraft)
  const handoff = useMutation(api.executionPlans.handoffReview)
  const detail = useQuery(api.executionPlans.get, selectedPlanId ? { planId: selectedPlanId as Id<'executionPlans'> } : 'skip') as PlanDetail | undefined
  const selected = queue?.find((item) => item.id === selectedPlanId)

  useEffect(() => {
    if (selected) setRevision(selected.revision)
  }, [selected?.id, selected?.revision])

  useEffect(() => {
    if (!selectedPlanId && queue?.length) setSelectedPlanId(queue[0].id)
  }, [queue, selectedPlanId])

  async function createReview() {
    if (!accountId) return
    setBusy(true); setError(''); setMessage('')
    try {
      const id = await createDraft({ accountId: accountId as Id<'tradingAccounts'>, workflowStage: 'ai_review', content: blankExecutionPlan() })
      setSelectedPlanId(id)
      setRevision(0)
      setMessage('Review draft started. Add a chart to begin extraction.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not start a chart review.')
    } finally { setBusy(false) }
  }

  async function useInPreMarket(suggestions: ChartAnalysisDraft, analysisRunId: string, expectedRevision: number) {
    if (!accountId || !selectedPlanId) return
    const base = detail?.id === selectedPlanId ? detail.draft ?? blankExecutionPlan() : blankExecutionPlan()
    setBusy(true); setError(''); setMessage('')
    try {
      await handoff({ planId: selectedPlanId as Id<'executionPlans'>, accountId: accountId as Id<'tradingAccounts'>, analysisRunId: analysisRunId as Id<'planAnalysisRuns'>, expectedRevision, reviewedSuggestions: suggestions, content: acceptChartAnalysis(base, suggestions) })
      setSelectedPlanId('')
      setMessage('Reviewed details moved to Pre-market. Check the draft before committing a plan version.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The review could not be moved to Pre-market.')
    } finally { setBusy(false) }
  }

  if (!accountId) return <section className="panel trade-workspace-empty"><h2>Select an account to review chart analysis</h2><p>Private chart reviews are always associated with one trading account.</p></section>

  const pendingCount = queue?.filter((item) => item.reviewState === 'needs_review').length ?? 0
  const draftCount = queue?.filter((item) => item.reviewState === 'draft').length ?? 0
  const dismissedCount = queue?.filter((item) => item.reviewState === 'dismissed').length ?? 0

  return <section className="trade-tab-workspace ai-review-workspace" aria-label="AI chart review">
    <div className="trade-workspace-heading"><div><h2>Check what the image says</h2><p>Review extracted context, then choose if any of it belongs in a pre-market plan.</p></div><button className="button button-primary" type="button" disabled={busy} onClick={() => { void createReview() }}>New chart review</button></div>
    <div className="review-workspace-grid">
      <aside className="panel review-queue-panel" aria-label="Chart review queue">
        <div className="panel-heading"><div><h3>Review queue</h3><p>{pendingCount} awaiting review · {draftCount} drafts{dismissedCount ? ` · ${dismissedCount} dismissed` : ''}</p></div><span>{queue?.length ?? '—'}</span></div>
        {queue === undefined ? <p className="trade-workspace-loading" role="status">Loading reviews…</p> : queue.length ? <div className="review-queue-list">{queue.map((item) => <button key={item.id} type="button" className={`review-queue-item ${selectedPlanId === item.id ? 'selected' : ''}`} aria-current={selectedPlanId === item.id ? 'true' : undefined} onClick={() => { setSelectedPlanId(item.id); setRevision(item.revision); setMessage(''); setError('') }}>
          <span className={`review-state review-state-${item.reviewState}`}>{stateLabel(item.reviewState)}</span><strong>{item.title || 'Untitled chart review'}</strong><small>{item.provider && item.model ? `${item.provider} · ${item.model}` : item.imageId ? 'Chart ready for analysis' : 'Add a chart to begin'} · Updated {new Date(item.updatedAt).toLocaleDateString()}</small>
        </button>)}</div> : <div className="review-queue-empty"><strong>No chart reviews yet</strong><p>Start with an image from your pre-market analysis. You can review the extracted values before using them.</p><button className="button button-quiet" type="button" disabled={busy} onClick={() => { void createReview() }}>Start a review</button></div>}
      </aside>
      <div className="panel review-workspace-panel">
        {!selectedPlanId ? <div className="trade-workspace-empty"><h3>Choose a review or start one</h3><p>Your source image, provider details, and editable suggestions stay together here.</p></div> : detail?.id !== selectedPlanId ? <p className="trade-workspace-loading" role="status">Opening review…</p> : <>
          <div className="review-workspace-title"><div><span className="section-label">{selected ? stateLabel(selected.reviewState).toUpperCase() : 'NEW DRAFT'}</span><h3>{detail.draft?.title || 'Untitled chart review'}</h3><p>Account linked · analysis is advisory and does not place orders</p></div></div>
          <PlanImageWorkflow key={selectedPlanId} planId={selectedPlanId} revision={revision} onRevisionChange={setRevision} reviewMode onUseInPreMarket={(suggestions, analysisRunId, expectedRevision) => { void useInPreMarket(suggestions, analysisRunId, expectedRevision) }} onApply={() => {}} onAddRules={() => {}}/>
        </>}
        {message && <p className="review-workspace-message" role="status">{message}</p>}{error && <p className="review-workspace-error" role="alert">{error}</p>}
      </div>
    </div>
  </section>
}
