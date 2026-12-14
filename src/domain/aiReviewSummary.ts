import type { ExecutionPlanContent } from './executionPlan'
import type { TradePrintReviewContent } from './printReview'

export type ReviewSummaryContextSelection = {
  execution: boolean
  reflection: boolean
  pinnedPlan: boolean
}

export type ReviewSummaryFactKind = 'execution' | 'reflection' | 'plan'

/** A request-scoped evidence item. The fact ID is the only citation token the model sees. */
export type ReviewSummaryFact = {
  id: string
  label: string
  value: string
  kind: ReviewSummaryFactKind
  sourceId: string
  sourceVersionId?: string
  sourceField: string
}

export type ReviewSummaryObservation = {
  text: string
  evidenceFactIds: string[]
}

export type ReviewSummaryDraft = {
  recap: string
  recapEvidenceFactIds: string[]
  observations: ReviewSummaryObservation[]
  reflectiveQuestions: string[]
}

export type ReviewSummaryTradeInput = {
  tradeId: string
  pair: string
  side: 'Long' | 'Short'
  origin: 'mt5' | 'screenshot'
  setup: string
  executions: Array<{ id: string; action: 'Buy' | 'Sell'; date: string; time: string; price: number; lots: number }>
  aggregate?: { date: string; exitDate?: string; entryTime: string; exitTime: string; entry: number; exit: number; lots: number }
}

export type ReviewSummaryPlanInput = {
  planId: string
  planVersionId: string
  version: number
  content: ExecutionPlanContent
}

const MAX_FACTS = 56
const MAX_TOTAL_CONTEXT = 18_000
const BLOCKED_LANGUAGE = /\b(?:recommend(?:s|ed|ation)?|predict(?:s|ion)?|forecast|go long|go short|buy now|sell now|will (?:rise|fall|reach|increase|decrease)|should (?:buy|sell|enter|exit|trade)|adheren\w*|compliance|compliant|aligned|alignment|followed the plan|deviated from the plan|discipline score|expected return|guaranteed profit)\b/i

export function buildReviewSummaryFacts(input: {
  trade: ReviewSummaryTradeInput
  review: Pick<TradePrintReviewContent, 'deviationReason' | 'takeaway'>
  reviewId: string
  reviewVersionId: string
  plan?: ReviewSummaryPlanInput
  selection: ReviewSummaryContextSelection
}): ReviewSummaryFact[] {
  const facts: ReviewSummaryFact[] = []
  const add = (fact: ReviewSummaryFact) => {
    const value = fact.value.trim()
    if (value) facts.push({ ...fact, value: value.slice(0, 2_000) })
  }

  if (input.selection.execution) {
    const source = input.trade.origin === 'mt5' ? 'MetaTrader 5 import' : 'user-confirmed screenshot entry'
    add({ id: 'E1', label: 'Instrument', value: input.trade.pair, kind: 'execution', sourceId: input.trade.tradeId, sourceField: 'pair' })
    add({ id: 'E2', label: 'Position direction', value: input.trade.side, kind: 'execution', sourceId: input.trade.tradeId, sourceField: 'side' })
    add({ id: 'E3', label: 'Execution source', value: source, kind: 'execution', sourceId: input.trade.tradeId, sourceField: 'origin' })
    if (input.trade.setup) add({ id: 'E4', label: 'Recorded setup label', value: input.trade.setup, kind: 'execution', sourceId: input.trade.tradeId, sourceField: 'setup' })
    if (input.trade.executions.length) {
      input.trade.executions.slice(0, 20).forEach((fill, index) => add({
        id: `F${index + 1}`,
        label: `${fill.action} fill ${index + 1}`,
        value: `${fill.action} · ${fill.date} ${fill.time} UTC · ${fill.price} · ${fill.lots} lots`,
        kind: 'execution', sourceId: fill.id, sourceField: 'action,date,time,price,lots',
      }))
    } else if (input.trade.aggregate) {
      const fill = input.trade.aggregate
      add({ id: 'F1', label: 'Recorded execution summary', value: `Entry ${fill.date} ${fill.entryTime} UTC at ${fill.entry}; exit ${fill.exitDate ?? fill.date} ${fill.exitTime} UTC at ${fill.exit}; ${fill.lots} lots`, kind: 'execution', sourceId: input.trade.tradeId, sourceField: 'date,entryTime,entry,exitDate,exitTime,exit,lots' })
    }
  }

  if (input.selection.reflection) {
    if (input.review.deviationReason.trim()) add({ id: 'R1', label: 'Trader’s written deviation note', value: input.review.deviationReason, kind: 'reflection', sourceId: input.reviewId, sourceVersionId: input.reviewVersionId, sourceField: 'content.deviationReason' })
    if (input.review.takeaway.trim()) add({ id: 'R2', label: 'Trader’s recorded takeaway', value: input.review.takeaway, kind: 'reflection', sourceId: input.reviewId, sourceVersionId: input.reviewVersionId, sourceField: 'content.takeaway' })
  }

  if (input.selection.pinnedPlan && input.plan) {
    const content = input.plan.content
    const planFields: Array<[string, string, string, string]> = [
      ['P1', 'Pinned plan title', content.title, 'title'],
      ['P2', 'Pinned plan instrument', content.instrument, 'instrument'],
      ['P3', 'Pinned plan timeframe', content.timeframe, 'timeframe'],
      ['P4', 'Pinned plan hypothesis', content.hypothesis, 'hypothesis'],
      ['P5', 'Pinned plan thesis', content.thesis, 'thesis'],
      ['P6', 'Pinned plan context', content.context, 'context'],
      ['P7', 'Pinned plan entry conditions', content.entryConditions, 'entryConditions'],
      ['P8', 'Pinned plan invalidation condition', content.invalidationCondition, 'invalidationCondition'],
      ['P9', 'Pinned plan invalidation action', content.invalidationAction, 'invalidationAction'],
      ['P10', 'Pinned plan management notes', content.managementPlan, 'managementPlan'],
      ['P11', 'Pinned plan exit rationale', content.exitRationale, 'exitRationale'],
      ['P12', 'Pinned plan abort conditions', content.abortConditions, 'abortConditions'],
      ...content.confirmations.slice(0, 12).map((confirmation, index): [string, string, string, string] => [`PC${index + 1}`, `Pinned plan condition ${index + 1}`, confirmation.condition, `confirmations.${index}.condition`]),
    ]
    for (const [id, label, value, field] of planFields) {
      add({ id, label, value, kind: 'plan', sourceId: input.plan.planId, sourceVersionId: input.plan.planVersionId, sourceField: `content.${field}` })
    }
  }

  if (!facts.length) throw new Error('Select at least one context section before generating a summary.')
  if (facts.length > MAX_FACTS || facts.reduce((sum, fact) => sum + fact.value.length, 0) > MAX_TOTAL_CONTEXT) throw new Error('Selected context is too large for one summary. Reduce the included notes or plan context.')
  return facts
}

export function parseReviewSummary(value: unknown, allowedFactIds: string[]): ReviewSummaryDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The summary response is not an object.')
  const row = value as Record<string, unknown>
  if (Object.keys(row).some((key) => !['recap', 'recapEvidenceFactIds', 'observations', 'reflectiveQuestions'].includes(key))) throw new Error('The summary response contains unsupported fields.')
  const recap = boundedText(row.recap, 900, 'recap')
  const recapEvidenceFactIds = readCitations(row.recapEvidenceFactIds, allowedFactIds, 'recap')
  if (!Array.isArray(row.observations) || row.observations.length > 4) throw new Error('The summary observations are invalid.')
  const observations = row.observations.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('A summary observation is invalid.')
    const observation = item as Record<string, unknown>
    if (Object.keys(observation).some((key) => !['text', 'evidenceFactIds'].includes(key))) throw new Error('A summary observation contains unsupported fields.')
    const text = boundedText(observation.text, 280, 'observation')
    return { text, evidenceFactIds: readCitations(observation.evidenceFactIds, allowedFactIds, 'observation') }
  })
  if (!Array.isArray(row.reflectiveQuestions) || row.reflectiveQuestions.length > 3) throw new Error('The reflective questions are invalid.')
  const reflectiveQuestions = row.reflectiveQuestions.map((question) => boundedText(question, 180, 'reflective question'))
  const allText = [recap, ...observations.map((item) => item.text), ...reflectiveQuestions].join('\n')
  if (BLOCKED_LANGUAGE.test(allText)) throw new Error('The summary includes trading advice or a prediction.')
  return { recap, recapEvidenceFactIds, observations, reflectiveQuestions }
}

function readCitations(value: unknown, allowedIds: string[], label: string): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 5) throw new Error(`The ${label} needs evidence citations.`)
  const unique = [...new Set(value)]
  if (unique.some((id) => typeof id !== 'string' || !allowedIds.includes(id))) throw new Error(`The ${label} cites evidence that was not sent for this run.`)
  return unique as string[]
}

function boundedText(value: unknown, maximum: number, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw new Error(`The ${label} is empty or too long.`)
  return value.trim()
}
