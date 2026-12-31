import type { ChartAnalysisDraft } from '../domain/chartAnalysis'
import type { ExecutionPlanContent, PlanConfirmation } from '../domain/executionPlan'

export function acceptChartAnalysis(base: ExecutionPlanContent, draft: ChartAnalysisDraft): ExecutionPlanContent {
  const signals = draft.signals.slice(0, Math.max(0, 20 - base.confirmations.length)).map((signal): PlanConfirmation => ({
    condition: signal.signalName?.trim() ? `${signal.signalName.trim()}: ${signal.value}` : signal.value,
    role: 'supporting',
    status: 'not_seen',
    source: 'user',
    sourceReference: `${signal.location ? `Approx. chart location ${Math.round(signal.location.xPercent)}% from left and ${Math.round(signal.location.yPercent)}% from top. ` : ''}${signal.basis}: ${signal.evidence}`.slice(0, 500),
  }))
  const protectiveStop = parsePrice(draft.protectiveStop?.value)
  const invalidationRange = draft.invalidation?.priceRange
  const instrument = draft.instrument?.value.trim()
  const timeframe = draft.timeframe?.value.trim()
  const title = [instrument, timeframe, 'pre-market'].filter(Boolean).join(' ').slice(0, 120)
  return {
    ...base,
    title: base.title.trim() ? base.title : title || base.title,
    instrument: instrument && instrument.length <= 32 ? instrument : base.instrument,
    timeframe: timeframe && timeframe.length <= 24 ? timeframe : base.timeframe,
    hypothesis: draft.bias?.value ?? base.hypothesis,
    thesis: base.thesis || draft.bias?.value || base.thesis,
    entryConditions: draft.entry?.value ?? base.entryConditions,
    entryRange: draft.entry?.priceRange ?? base.entryRange,
    invalidationCondition: draft.invalidation?.value ?? base.invalidationCondition,
    invalidationRange: invalidationRange ?? base.invalidationRange,
    invalidationLevel: invalidationRange && invalidationRange.low === invalidationRange.high ? invalidationRange.low : base.invalidationLevel,
    targetRange: draft.target?.priceRange ?? base.targetRange,
    exitRationale: draft.target?.value ?? base.exitRationale,
    protectiveStop: protectiveStop ?? base.protectiveStop,
    confirmations: [...base.confirmations, ...signals],
  }
}

function parsePrice(value?: string) {
  if (!value?.trim()) return undefined
  const price = Number(value.replaceAll(',', '').trim())
  return Number.isFinite(price) && price > 0 ? price : undefined
}
