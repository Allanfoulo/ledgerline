import { useAction, useQuery } from 'convex/react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { ReviewSummaryContextSelection, ReviewSummaryDraft, ReviewSummaryFact } from '../domain/aiReviewSummary'
import { aiReviewSummariesEnabled } from '../config/features'

const summariesApi = (api as any).aiReviewSummaries

export type ReviewSummaryFactPreview = Pick<ReviewSummaryFact, 'id' | 'label' | 'value' | 'kind'>
export type ReviewSummaryDraftView = {
  id: string
  status: 'draft' | 'dismissed'
  selection: ReviewSummaryContextSelection
  provider: string
  model: string
  summary: ReviewSummaryDraft
  editedRecap?: string
  facts: ReviewSummaryFactPreview[]
  createdAt: number
  updatedAt: number
}
export type AiReviewSummaryState = {
  eligible: boolean
  reason?: string
  printId?: string
  reviewId?: string
  reviewVersionId?: string
  revision?: number
  pinnedPlan?: null | { versionId: string; version: number; title: string }
  previewFacts: ReviewSummaryFactPreview[]
  previewError?: string
  drafts: ReviewSummaryDraftView[]
}

export function useConvexAiReviewSummaries(authenticated: boolean, printId: string, selection: ReviewSummaryContextSelection) {
  const state = useQuery(summariesApi.state, authenticated && aiReviewSummariesEnabled ? { printId: printId as Id<'tradePrints'>, selection } : 'skip') as AiReviewSummaryState | undefined
  const generateAction = useAction(summariesApi.generate)
  const saveRecapAction = useAction(summariesApi.saveRecap)
  const dismissAction = useAction(summariesApi.dismiss)
  return {
    state,
    generate: (input: { reviewId: string; reviewVersionId: string; expectedRevision: number; consentConfirmed: boolean }) => {
      if (!aiReviewSummariesEnabled) return Promise.reject(new Error('AI review summaries are disabled in this deployment.'))
      return generateAction({
        printId: printId as Id<'tradePrints'>,
        reviewId: input.reviewId as Id<'printReviews'>,
        reviewVersionId: input.reviewVersionId as Id<'printReviewVersions'>,
        expectedRevision: input.expectedRevision,
        selection,
        consentConfirmed: input.consentConfirmed,
      })
    },
    saveRecap: (draftId: string, recap: string) => aiReviewSummariesEnabled ? saveRecapAction({ draftId: draftId as Id<'aiReviewSummaryDrafts'>, recap }) : Promise.reject(new Error('AI review summaries are disabled in this deployment.')),
    dismiss: (draftId: string) => aiReviewSummariesEnabled ? dismissAction({ draftId: draftId as Id<'aiReviewSummaryDrafts'> }) : Promise.reject(new Error('AI review summaries are disabled in this deployment.')),
  }
}
