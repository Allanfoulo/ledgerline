import { useAction, useMutation, useQuery } from 'convex/react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { PostTradeAnalysis, ScreenshotTradeDraft } from '../domain/postTradeReview'
import type { ChartAnalysisUsage } from '../domain/chartAnalysis'
import type { Pair, Side } from '../domain/trade'

const postTradeApi = api.postTradeReviews

export type PostTradeIntakeId = Id<'postTradeIntakes'>
export type PostTradeImageId = Id<'postTradeImages'>
export type PostTradeMt5Trade = { printId: string; tradeId: string; date: string; exitDate?: string; pair: Pair; side: Side; lots: number; entry: number; exit: number; entryTime: string; exitTime: string; status: 'pending_chart' | 'pending_capture' | 'captured' | 'needs_data' | 'failed' | 'user_uploaded'; intakeId?: string; intakeStatus?: 'draft' | 'needs_review' | 'accepted' | 'confirmed' | 'dismissed'; createdAt: number }
export type PostTradeStrategyChoice = { id: string; name: string; version: number; description?: string; rules: string[]; signals: Array<{ name: string; description: string }> }
export type PostTradeScreenshotDraft = { id: string; status: string; revision: number; createdAt: number; updatedAt: number; imageAttached: boolean; pair?: Pair; side?: Side }
export type PostTradeDetail = {
  intake: { id: string; source: 'mt5' | 'screenshot'; accountId: string; printId?: string; tradeId?: string; status: 'draft' | 'needs_review' | 'accepted' | 'confirmed' | 'dismissed'; revision: number; suggestedStrategyVersionId?: string; strategyVersionId?: string; strategyContextConfirmed: boolean; imageId?: string; draft?: ScreenshotTradeDraft; latestAnalysisRunId?: string; confirmedTradeId?: string; createdAt: number; updatedAt: number }
  account: { id: string; name: string }
  trade: null | { id: string; pair: Pair; side: Side; lots: number; entry: number; exit?: number; entryTime: string; exitTime: string; date: string; exitDate?: string; commission?: number; swap?: number }
  executions: Array<{ action: 'Buy' | 'Sell'; date: string; time: string; price: number; lots: number }>
  image: null | { id: string; mimeType: string; size: number; createdAt: number }
  strategy: null | { id: string; name: string; version: number; description?: string; rules: string[]; signals: Array<{ name: string; description: string }> }
  analyses: Array<{ id: string; imageId: string; strategyVersionId?: string; provider: string; model: string; suggestions: PostTradeAnalysis; reviewedSuggestions?: PostTradeAnalysis; reviewState: 'needs_review' | 'accepted' | 'dismissed' | 'superseded'; usage?: ChartAnalysisUsage; createdAt: number }>
  versions: Array<{ id: string; version: number; status: string; createdAt: number; previousVersionId?: string }>
}

export function useConvexPostTradeReviews(authenticated: boolean, accountId: string | undefined, intakeId: string | null) {
  const account = accountId ? { accountId: accountId as Id<'tradingAccounts'> } : undefined
  const mt5Trades = useQuery(postTradeApi.mt5Trades, authenticated && account ? account : 'skip') as PostTradeMt5Trade[] | undefined
  const screenshotDrafts = useQuery(postTradeApi.screenshotDrafts, authenticated && account ? account : 'skip') as PostTradeScreenshotDraft[] | undefined
  const strategyChoices = useQuery(postTradeApi.strategyChoices, authenticated ? {} : 'skip') as PostTradeStrategyChoice[] | undefined
  const detail = useQuery(postTradeApi.detail, authenticated && intakeId ? { intakeId: intakeId as PostTradeIntakeId } : 'skip') as PostTradeDetail | null | undefined

  const imageGet = useAction(postTradeApi.getImage)
  const analyzeMutation = useAction(postTradeApi.analyze)
  const createMt5 = useMutation(postTradeApi.createMt5Intake)
  const createScreenshot = useMutation(postTradeApi.createScreenshotDraft)
  const createUploadUrl = useMutation(postTradeApi.createUploadUrl)
  const addImage = useMutation(postTradeApi.addImage)
  const selectStrategy = useMutation(postTradeApi.selectStrategy)
  const saveDraft = useMutation(postTradeApi.saveDraft)
  const saveReviewDraft = useMutation(postTradeApi.saveReviewDraft)
  const confirmTrade = useMutation(postTradeApi.confirmScreenshotTrade)
  const dismiss = useMutation(postTradeApi.dismiss)

  return {
    mt5Trades,
    screenshotDrafts,
    strategyChoices,
    detail,
    createMt5Intake: (printId: string) => createMt5({ printId: printId as Id<'tradePrints'> }),
    createScreenshotDraft: (id: string) => createScreenshot({ accountId: id as Id<'tradingAccounts'> }),
    createUploadUrl: (id: string) => createUploadUrl({ intakeId: id as PostTradeIntakeId }),
    addImage: (input: { intakeId: string; reservationId: string; storageId: string; previewBase64: string }) => addImage({ intakeId: input.intakeId as PostTradeIntakeId, reservationId: input.reservationId as Id<'pendingPostTradeUploads'>, storageId: input.storageId as Id<'_storage'>, previewBase64: input.previewBase64 }),
    selectStrategy: (input: { intakeId: string; expectedRevision: number; strategyVersionId?: string }) => selectStrategy({ intakeId: input.intakeId as PostTradeIntakeId, expectedRevision: input.expectedRevision, strategyVersionId: input.strategyVersionId as Id<'strategyVersions'> | undefined }),
    saveDraft: (input: { intakeId: string; expectedRevision: number; draft: ScreenshotTradeDraft }) => saveDraft({ intakeId: input.intakeId as PostTradeIntakeId, expectedRevision: input.expectedRevision, draft: input.draft }),
    saveReviewDraft: (input: { intakeId: string; expectedRevision: number; analysisRunId: string; decision: 'accept' | 'dismiss'; reviewedSuggestions: PostTradeAnalysis }) => saveReviewDraft({ intakeId: input.intakeId as PostTradeIntakeId, expectedRevision: input.expectedRevision, analysisRunId: input.analysisRunId as Id<'postTradeAnalysisRuns'>, decision: input.decision, reviewedSuggestions: input.reviewedSuggestions }),
    confirmScreenshotTrade: (input: { intakeId: string; expectedRevision: number }) => confirmTrade({ intakeId: input.intakeId as PostTradeIntakeId, expectedRevision: input.expectedRevision }),
    dismiss: (input: { intakeId: string; expectedRevision: number }) => dismiss({ intakeId: input.intakeId as PostTradeIntakeId, expectedRevision: input.expectedRevision }),
    analyze: (input: { intakeId: string; provider: string; model: string }) => analyzeMutation({ intakeId: input.intakeId as PostTradeIntakeId, provider: input.provider, model: input.model }),
    getImage: (id: string) => imageGet({ imageId: id as PostTradeImageId }),
  }
}
