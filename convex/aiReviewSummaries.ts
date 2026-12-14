import { getAuthUserId } from '@convex-dev/auth/server'
import { v, type Infer } from 'convex/values'
import { internal } from './_generated/api'
import { action, internalMutation, internalQuery, query, type ActionCtx, type MutationCtx, type QueryCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { belongsTo } from './identity'
import { decryptKey } from './providerKeys'
import type { ChartAnalysisUsage } from '../src/domain/chartAnalysis'
import { buildReviewSummaryFacts, parseReviewSummary, type ReviewSummaryFact, type ReviewSummaryPlanInput, type ReviewSummaryTradeInput } from '../src/domain/aiReviewSummary'
import type { TradePrintReviewContent } from '../src/domain/printReview'
import { generateReviewSummary, REVIEW_SUMMARY_MODEL_ID, REVIEW_SUMMARY_PROVIDER_ID, ReviewSummaryProviderError } from './reviewSummaryProviders'
import { reviewSummaryContextSelection, reviewSummaryDraft, reviewSummaryFact, reviewSummaryUsage } from './aiReviewSummaryValidators'

const selectionValidator = reviewSummaryContextSelection
type Ctx = QueryCtx | MutationCtx
type Selection = Infer<typeof selectionValidator>
type TradeId = Id<'journalTrades'>
type PrintId = Id<'tradePrints'>
type ReviewId = Id<'printReviews'>
type ReviewVersionId = Id<'printReviewVersions'>
type SummaryInput = {
  owner: string
  printId: PrintId
  accountId: Id<'tradingAccounts'>
  tradeId: TradeId
  reviewId: ReviewId
  reviewVersionId: ReviewVersionId
  revision: number
  trade: ReviewSummaryTradeInput
  review: Pick<TradePrintReviewContent, 'deviationReason' | 'takeaway'>
  plan?: ReviewSummaryPlanInput
  facts: ReviewSummaryFact[]
}

function validSelection(selection: Selection) {
  return selection.execution || selection.reflection || selection.pinnedPlan
}

function requireSummaryFeatureEnabled() {
  if (process.env.AI_REVIEW_SUMMARIES_ENABLED !== 'true') throw new Error('AI review summaries are disabled for this backend deployment.')
}

async function requireOwnerAction(ctx: ActionCtx) {
  const userId = await getAuthUserId(ctx)
  if (!userId) throw new Error('Sign in required.')
  return String(userId)
}

async function readReviewSummaryInput(ctx: Ctx, args: {
  owner: string
  printId: PrintId
  reviewId: ReviewId
  reviewVersionId: ReviewVersionId
  expectedRevision: number
  selection: Selection
}): Promise<SummaryInput> {
  if (!validSelection(args.selection)) throw new Error('Select at least one context section before generating a summary.')
  const print = await ctx.db.get(args.printId)
  const trade = print ? await ctx.db.get(print.tradeId) : null
  const account = print ? await ctx.db.get(print.accountId) : null
  if (!print || !trade || !account || !belongsTo(print.owner, args.owner) || !belongsTo(trade.owner, args.owner) || !belongsTo(account.owner, args.owner) || print.origin !== 'mt5' && print.origin !== 'screenshot' || trade.state === 'open' || trade.exit === undefined || !trade.exitTime || trade.accountId !== print.accountId) {
    throw new Error('Completed closed Trade Print not found.')
  }

  const reviews = await ctx.db.query('printReviews')
    .withIndex('by_owner_print', (q) => q.eq('owner', args.owner).eq('printId', args.printId))
    .collect()
  const review = reviews.filter((row) => row.targetKind === 'trade_print' && belongsTo(row.owner, args.owner))
    .sort((a, b) => b.revision - a.revision || String(b._id).localeCompare(String(a._id)))[0]
  if (!review || review._id !== args.reviewId || review.revision !== args.expectedRevision || review.status !== 'complete' || review.latestVersionId !== args.reviewVersionId) {
    throw new Error('This completed review changed. Reload it before generating a summary.')
  }
  const reviewVersion = await ctx.db.get(args.reviewVersionId)
  if (!reviewVersion || reviewVersion.reviewId !== review._id || reviewVersion.status !== 'complete' || !belongsTo(reviewVersion.owner, args.owner) || reviewVersion.content.kind !== 'trade') {
    throw new Error('The selected review version is not a completed trade review.')
  }

  let plan: ReviewSummaryPlanInput | undefined
  if (args.selection.pinnedPlan) {
    if (!reviewVersion.planVersionId) throw new Error('This review has no pinned plan version to include.')
    const planVersion = await ctx.db.get(reviewVersion.planVersionId)
    const planDoc = planVersion ? await ctx.db.get(planVersion.planId) : null
    const decisions = await ctx.db.query('printPlanDecisions')
      .withIndex('by_owner_print', (q) => q.eq('owner', args.owner).eq('printId', args.printId))
      .collect()
    const boundToThisPrint = decisions.some((decision) => decision.decision === 'linked' && decision.accountId === account._id && decision.planVersionId === reviewVersion.planVersionId && decision.planId === planVersion?.planId && belongsTo(decision.owner, args.owner))
    if (!planVersion || !planDoc || !belongsTo(planVersion.owner, args.owner) || !belongsTo(planDoc.owner, args.owner) || planDoc.accountId && planDoc.accountId !== account._id || !boundToThisPrint) {
      throw new Error('The exact plan version pinned to this review is unavailable.')
    }
    plan = { planId: String(planDoc._id), planVersionId: String(planVersion._id), version: planVersion.version, content: planVersion.content }
  }

  const executionRows = await ctx.db.query('tradeExecutions')
    .withIndex('by_owner_trade', (q) => q.eq('owner', trade.owner).eq('tradeId', trade._id))
    .collect()
  const executions = executionRows.filter((row) => belongsTo(row.owner, args.owner))
    .sort((a, b) => `${a.date ?? trade.date}T${a.time}`.localeCompare(`${b.date ?? trade.date}T${b.time}`))
    .slice(0, 20)
    .map((row) => ({ id: String(row._id), action: row.action, date: row.date ?? trade.date, time: row.time, price: row.price, lots: row.lots }))
  const tradeInput: ReviewSummaryTradeInput = {
    tradeId: String(trade._id), pair: trade.pair, side: trade.side, origin: print.origin,
    setup: trade.setup, executions,
    aggregate: executions.length ? undefined : { date: trade.date, exitDate: trade.exitDate, entryTime: trade.entryTime, exitTime: trade.exitTime, entry: trade.entry, exit: trade.exit, lots: trade.lots },
  }
  const reviewContent = reviewVersion.content
  // Adherence selections are deliberately excluded from every provider fact.
  const reflectionContent = reviewContent.kind === 'trade' ? {
    deviationReason: reviewContent.deviationReason,
    takeaway: reviewContent.takeaway,
  } : null
  if (!reflectionContent) throw new Error('Only completed trade reviews can use this summary.')
  const facts = buildReviewSummaryFacts({
    trade: tradeInput,
    review: reflectionContent,
    reviewId: String(review._id),
    reviewVersionId: String(reviewVersion._id),
    plan,
    selection: args.selection,
  })
  return {
    owner: args.owner, printId: print._id, accountId: account._id, tradeId: trade._id,
    reviewId: review._id, reviewVersionId: reviewVersion._id, revision: review.revision,
    trade: tradeInput, review: reflectionContent, plan, facts,
  }
}

export const state = query({
  args: { printId: v.id('tradePrints'), selection: selectionValidator },
  handler: async (ctx, { printId, selection }) => {
    const ownerId = await getAuthUserId(ctx)
    if (!ownerId) return { eligible: false, reason: 'Sign in to use the private review assistant.', previewFacts: [], drafts: [] }
    if (process.env.AI_REVIEW_SUMMARIES_ENABLED !== 'true') return { eligible: false, reason: 'AI review summaries are disabled for this backend deployment.', previewFacts: [], drafts: [] }
    const owner = String(ownerId)
    const print = await ctx.db.get(printId)
    const trade = print ? await ctx.db.get(print.tradeId) : null
    const account = print ? await ctx.db.get(print.accountId) : null
    if (!print || !trade || !account || !belongsTo(print.owner, owner) || !belongsTo(trade.owner, owner) || !belongsTo(account.owner, owner)) throw new Error('Trade Print not found.')
    if ((trade.state === 'open' || trade.exit === undefined || !trade.exitTime) || (print.origin !== 'mt5' && print.origin !== 'screenshot')) return { eligible: false, reason: 'AI summaries are available for completed closed Trade Prints only.', previewFacts: [], drafts: [] }
    const reviews = await ctx.db.query('printReviews')
      .withIndex('by_owner_print', (q) => q.eq('owner', owner).eq('printId', printId))
      .collect()
    const review = reviews.filter((row) => row.targetKind === 'trade_print' && belongsTo(row.owner, owner))
      .sort((a, b) => b.revision - a.revision || String(b._id).localeCompare(String(a._id)))[0]
    const reviewVersion = review?.latestVersionId ? await ctx.db.get(review.latestVersionId) : null
    if (!review || review.status !== 'complete' || !reviewVersion || reviewVersion.status !== 'complete' || reviewVersion.reviewId !== review._id || reviewVersion.content.kind !== 'trade' || !belongsTo(reviewVersion.owner, owner)) return { eligible: false, reason: 'Complete this Trade Print review before requesting a private summary.', previewFacts: [], drafts: [] }
    const pinnedPlan = reviewVersion.planVersionId ? await ctx.db.get(reviewVersion.planVersionId) : null
    const args = { owner, printId, reviewId: review._id, reviewVersionId: reviewVersion._id, expectedRevision: review.revision, selection }
    let previewFacts: ReviewSummaryFact[] = []
    let previewError: string | undefined
    try {
      const input = await readReviewSummaryInput(ctx, args)
      previewFacts = input.facts
    } catch (error) {
      previewError = error instanceof Error ? error.message : 'Selected context is unavailable.'
    }
    const rows = await ctx.db.query('aiReviewSummaryDrafts')
      .withIndex('by_owner_review_version', (q) => q.eq('owner', owner).eq('reviewVersionId', reviewVersion._id))
      .order('desc').take(20)
    const drafts = rows.filter((row) => belongsTo(row.owner, owner)).slice(0, 6).map((row) => ({
      id: String(row._id), status: row.status, selection: row.selection, provider: row.provider, model: row.model,
      summary: row.summary, editedRecap: row.editedRecap, facts: row.facts.map(({ id, label, value, kind }) => ({ id, label, value, kind })),
      createdAt: row.createdAt, updatedAt: row.updatedAt,
    }))
    return {
      eligible: true,
      printId: String(print._id), reviewId: String(review._id), reviewVersionId: String(reviewVersion._id), revision: review.revision,
      pinnedPlan: pinnedPlan && belongsTo(pinnedPlan.owner, owner) ? { versionId: String(pinnedPlan._id), version: pinnedPlan.version, title: pinnedPlan.content.title } : null,
      previewFacts: previewFacts.map(({ id, label, value, kind }) => ({ id, label, value, kind })), previewError, drafts,
    }
  },
})

export const generate = action({
  args: {
    printId: v.id('tradePrints'), reviewId: v.id('printReviews'), reviewVersionId: v.id('printReviewVersions'),
    expectedRevision: v.number(), selection: selectionValidator, consentConfirmed: v.literal(true),
  },
  handler: async (ctx, args) => {
    const owner = await requireOwnerAction(ctx)
    requireSummaryFeatureEnabled()
    const summaryInput = await ctx.runQuery((internal as any).aiReviewSummaries.readInput, {
      owner, printId: args.printId, reviewId: args.reviewId, reviewVersionId: args.reviewVersionId,
      expectedRevision: args.expectedRevision, selection: args.selection,
    }) as SummaryInput
    const keyRow = await ctx.runQuery((internal as any).aiCalibration.readProviderKeyInternal, { provider: REVIEW_SUMMARY_PROVIDER_ID }) as { ciphertext: string; iv: string } | null
    if (!keyRow) throw new Error('OpenRouter is not configured. Add its server key in AI Calibration first.')
    let apiKey: string
    try { apiKey = await decryptKey({ ...keyRow, owner: 'system', provider: REVIEW_SUMMARY_PROVIDER_ID }) }
    catch { throw new Error('The configured OpenRouter key could not be decrypted. Check the server encryption configuration.') }

  let usage: ChartAnalysisUsage | undefined
    let result: Awaited<ReturnType<typeof generateReviewSummary>>
    let summary
    try {
      result = await generateReviewSummary({ providerId: REVIEW_SUMMARY_PROVIDER_ID, modelId: REVIEW_SUMMARY_MODEL_ID, apiKey, facts: summaryInput.facts })
      usage = result.usage
      summary = parseReviewSummary(JSON.parse(result.text), summaryInput.facts.map((fact) => fact.id))
    } catch (error) {
      const providerError = error instanceof ReviewSummaryProviderError ? error : null
      usage = providerError?.usage ?? usage
      await ctx.runMutation((internal as any).aiCalibration.recordUsageInternal, {
        provider: REVIEW_SUMMARY_PROVIDER_ID, model: REVIEW_SUMMARY_MODEL_ID, status: 'failed', usage,
      })
      if (providerError) throw new Error(providerError.message)
      throw new Error('The summary did not meet the evidence and safety checks. Try again or review the record manually.')
    }

    await ctx.runMutation((internal as any).aiCalibration.recordUsageInternal, {
      provider: REVIEW_SUMMARY_PROVIDER_ID, model: REVIEW_SUMMARY_MODEL_ID, status: 'completed', usage,
    })
    const draftId = await ctx.runMutation((internal as any).aiReviewSummaries.persistDraft, {
      owner, printId: args.printId, reviewId: args.reviewId, reviewVersionId: args.reviewVersionId,
      expectedRevision: args.expectedRevision, selection: args.selection, facts: summaryInput.facts,
      summary, usage,
    }) as string
    return { draftId }
  },
})

export const readInput = internalQuery({
  args: {
    owner: v.string(), printId: v.id('tradePrints'), reviewId: v.id('printReviews'), reviewVersionId: v.id('printReviewVersions'),
    expectedRevision: v.number(), selection: selectionValidator,
  },
  handler: (ctx, args) => readReviewSummaryInput(ctx, args),
})

export const persistDraft = internalMutation({
  args: {
    owner: v.string(), printId: v.id('tradePrints'), reviewId: v.id('printReviews'), reviewVersionId: v.id('printReviewVersions'),
    expectedRevision: v.number(), selection: selectionValidator, facts: v.array(reviewSummaryFact),
    summary: reviewSummaryDraft, usage: v.optional(reviewSummaryUsage),
  },
  handler: async (ctx, args) => {
    const current = await readReviewSummaryInput(ctx, args)
    if (JSON.stringify(current.facts) !== JSON.stringify(args.facts)) throw new Error('The selected journal context changed while the summary was generating. Reload the review before trying again.')
    const now = Date.now()
    const id = await ctx.db.insert('aiReviewSummaryDrafts', {
      owner: args.owner, accountId: current.accountId, printId: args.printId, tradeId: current.tradeId,
      reviewId: args.reviewId, reviewVersionId: args.reviewVersionId,
      ...(args.selection.pinnedPlan && current.plan ? { planId: current.plan.planId as Id<'executionPlans'>, planVersionId: current.plan.planVersionId as Id<'executionPlanVersions'> } : {}),
      selection: args.selection, provider: REVIEW_SUMMARY_PROVIDER_ID, model: REVIEW_SUMMARY_MODEL_ID,
      facts: args.facts, summary: args.summary, usage: args.usage, status: 'draft', createdAt: now, updatedAt: now,
    })
    return String(id)
  },
})

export const saveRecap = action({
  args: { draftId: v.id('aiReviewSummaryDrafts'), recap: v.string() },
  handler: async (ctx, { draftId, recap }): Promise<{ saved: boolean }> => {
    const owner = await requireOwnerAction(ctx)
    requireSummaryFeatureEnabled()
    return await ctx.runMutation((internal as any).aiReviewSummaries.saveRecapInternal, { owner, draftId, recap })
  },
})

export const dismiss = action({
  args: { draftId: v.id('aiReviewSummaryDrafts') },
  handler: async (ctx, { draftId }): Promise<{ dismissed: boolean }> => {
    const owner = await requireOwnerAction(ctx)
    requireSummaryFeatureEnabled()
    return await ctx.runMutation((internal as any).aiReviewSummaries.dismissInternal, { owner, draftId })
  },
})

export const saveRecapInternal = internalMutation({
  args: { owner: v.string(), draftId: v.id('aiReviewSummaryDrafts'), recap: v.string() },
  handler: async (ctx, { owner, draftId, recap }) => {
    if (recap.trim().length > 1_200) throw new Error('Keep the edited recap under 1,200 characters.')
    const row = await ctx.db.get(draftId)
    if (!row || !belongsTo(row.owner, owner) || row.status !== 'draft') throw new Error('AI summary draft not found.')
    const review = await ctx.db.get(row.reviewId)
    const version = await ctx.db.get(row.reviewVersionId)
    const print = await ctx.db.get(row.printId)
    const trade = print ? await ctx.db.get(print.tradeId) : null
    const account = print ? await ctx.db.get(print.accountId) : null
    if (!review || !version || !print || !trade || !account || !belongsTo(review.owner, owner) || !belongsTo(version.owner, owner) || !belongsTo(print.owner, owner) || !belongsTo(trade.owner, owner) || !belongsTo(account.owner, owner) || review.targetKind !== 'trade_print' || review.printId !== print._id || print._id !== row.printId || print.tradeId !== row.tradeId || print.accountId !== row.accountId || trade.accountId !== row.accountId || trade.state === 'open' || trade.exit === undefined || !trade.exitTime || version.reviewId !== review._id || review.latestVersionId !== version._id || review.status !== 'complete' || version.status !== 'complete' || version.content.kind !== 'trade' || row.selection.pinnedPlan && version.planVersionId !== row.planVersionId) {
      throw new Error('This AI summary belongs to an older review or execution. Reload the latest completed review.')
    }
    await ctx.db.patch(row._id, { editedRecap: recap.trim(), updatedAt: Date.now() })
    return { saved: true }
  },
})

export const dismissInternal = internalMutation({
  args: { owner: v.string(), draftId: v.id('aiReviewSummaryDrafts') },
  handler: async (ctx, { owner, draftId }) => {
    const row = await ctx.db.get(draftId)
    if (!row || !belongsTo(row.owner, owner)) throw new Error('AI summary draft not found.')
    await ctx.db.patch(row._id, { status: 'dismissed', updatedAt: Date.now() })
    return { dismissed: true }
  },
})
