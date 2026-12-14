import { v } from 'convex/values'

export const reviewSummaryContextSelection = v.object({
  execution: v.boolean(),
  reflection: v.boolean(),
  pinnedPlan: v.boolean(),
})

export const reviewSummaryFact = v.object({
  id: v.string(),
  label: v.string(),
  value: v.string(),
  kind: v.union(v.literal('execution'), v.literal('reflection'), v.literal('plan')),
  sourceId: v.string(),
  sourceVersionId: v.optional(v.string()),
  sourceField: v.string(),
})

export const reviewSummaryDraft = v.object({
  recap: v.string(),
  recapEvidenceFactIds: v.array(v.string()),
  observations: v.array(v.object({ text: v.string(), evidenceFactIds: v.array(v.string()) })),
  reflectiveQuestions: v.array(v.string()),
})

export const reviewSummaryUsage = v.object({
  inputTokens: v.optional(v.number()),
  outputTokens: v.optional(v.number()),
  totalTokens: v.optional(v.number()),
  costUsd: v.optional(v.number()),
  generationId: v.optional(v.string()),
})
