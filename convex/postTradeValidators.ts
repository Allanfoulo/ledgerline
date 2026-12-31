import { v } from 'convex/values'
import { chartAnalysisUsage } from './planValidators'

export const evidenceLocation = v.object({ xPercent: v.number(), yPercent: v.number() })

export const postTradeMarker = v.object({
  kind: v.union(v.literal('entry'), v.literal('exit'), v.literal('signal')),
  xPercent: v.number(),
  yPercent: v.number(),
  evidence: v.string(),
  confidence: v.union(v.literal('high'), v.literal('medium'), v.literal('low')),
  price: v.optional(v.number()),
  time: v.optional(v.string()),
  sourceFillIndex: v.optional(v.number()),
  signalName: v.optional(v.string()),
})

export const postTradeAnalysis = v.object({
  instrument: v.optional(v.object({ value: v.string(), evidence: v.string() })),
  timeframe: v.optional(v.object({ value: v.string(), evidence: v.string() })),
  side: v.optional(v.object({ value: v.union(v.literal('Long'), v.literal('Short')), evidence: v.string() })),
  markers: v.array(postTradeMarker),
  signalObservations: v.array(v.object({
    signalName: v.string(),
    status: v.union(v.literal('observed'), v.literal('not_visible'), v.literal('uncertain')),
    evidence: v.string(),
    location: v.optional(evidenceLocation),
  })),
})

export const screenshotDraft = v.object({
  pair: v.optional(v.union(v.literal('EUR/USD'), v.literal('GBP/USD'), v.literal('AUD/USD'), v.literal('XAU/USD'))),
  side: v.optional(v.union(v.literal('Long'), v.literal('Short'))),
  setup: v.string(),
  commission: v.optional(v.number()),
  swap: v.optional(v.number()),
  fills: v.array(v.object({
    kind: v.union(v.literal('entry'), v.literal('exit')),
    date: v.string(),
    time: v.string(),
    price: v.optional(v.number()),
    lots: v.optional(v.number()),
  })),
  markers: v.array(postTradeMarker),
})

export const analysisUsage = chartAnalysisUsage
