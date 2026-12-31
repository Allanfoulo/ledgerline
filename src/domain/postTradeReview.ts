import { supportedPairs, validateTrade, type Pair, type Side, type TradeInput } from './trade'
import { fillAction, positionLifecycle, validatePositionFill, validatePositionStart, type PositionFill, type PositionFillKind } from './position'

export type EvidenceLocation = { xPercent: number; yPercent: number }
export type SignalObservationStatus = 'observed' | 'not_visible' | 'uncertain'
export type MarkerConfidence = 'high' | 'medium' | 'low'

export type PostTradeMarker = {
  kind: 'entry' | 'exit' | 'signal'
  xPercent: number
  yPercent: number
  evidence: string
  confidence: MarkerConfidence
  price?: number
  time?: string
  sourceFillIndex?: number
  signalName?: string
}

export type PostTradeSignalObservation = {
  signalName: string
  status: SignalObservationStatus
  evidence: string
  location?: EvidenceLocation
}

export type PostTradeAnalysis = {
  instrument?: { value: string; evidence: string }
  timeframe?: { value: string; evidence: string }
  side?: { value: Side; evidence: string }
  markers: PostTradeMarker[]
  signalObservations: PostTradeSignalObservation[]
}

export type SourceExecutionFill = {
  action: 'Buy' | 'Sell'
  date: string
  time: string
  price: number
}

export type ScreenshotDraftFill = {
  kind: PositionFillKind
  date: string
  time: string
  price?: number
  lots?: number
}

export type ScreenshotTradeDraft = {
  pair?: Pair
  side?: Side
  setup: string
  commission?: number
  swap?: number
  fills: ScreenshotDraftFill[]
  markers: PostTradeMarker[]
}

export type ConfirmedScreenshotTrade = {
  trade: TradeInput
  executions: Array<{ date: string; time: string; action: 'Buy' | 'Sell'; price: number; lots: number }>
}

const allowedAnalysisKeys = new Set(['instrument', 'timeframe', 'side', 'markers', 'signalObservations'])

export function parsePostTradeAnalysis(value: unknown, sourceFillCount?: number): PostTradeAnalysis {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The post-trade analysis response is invalid.')
  const record = value as Record<string, unknown>
  if (Object.keys(record).some((key) => !allowedAnalysisKeys.has(key))) throw new Error('The post-trade analysis response contains unsupported fields.')
  const readText = (key: 'instrument' | 'timeframe') => {
    const raw = record[key]
    if (raw === undefined || raw === null) return undefined
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`Invalid ${key} suggestion.`)
    const item = raw as Record<string, unknown>
    if (Object.keys(item).some((field) => !['value', 'evidence'].includes(field))) throw new Error(`Invalid ${key} suggestion.`)
    return { value: boundedString(item.value, 100, `${key} value`), evidence: boundedString(item.evidence, 600, `${key} evidence`) }
  }
  let side: PostTradeAnalysis['side']
  if (record.side !== undefined && record.side !== null) {
    if (typeof record.side !== 'object' || Array.isArray(record.side)) throw new Error('Invalid side suggestion.')
    const item = record.side as Record<string, unknown>
    if (Object.keys(item).some((field) => !['value', 'evidence'].includes(field)) || (item.value !== 'Long' && item.value !== 'Short')) throw new Error('Invalid side suggestion.')
    side = { value: item.value, evidence: boundedString(item.evidence, 600, 'side evidence') }
  }
  // Providers sometimes omit an empty collection despite the requested JSON shape. Treat
  // absence as no findings, while still rejecting malformed non-array values.
  const rawMarkers = record.markers === undefined ? [] : record.markers
  const rawSignalObservations = record.signalObservations === undefined ? [] : record.signalObservations
  if (!Array.isArray(rawMarkers) || rawMarkers.length > 100) throw new Error('Invalid execution markers.')
  if (!Array.isArray(rawSignalObservations) || rawSignalObservations.length > 30) throw new Error('Invalid strategy signal observations.')
  return {
    instrument: readText('instrument'),
    timeframe: readText('timeframe'),
    side,
    markers: rawMarkers.map((marker) => parseMarker(marker, sourceFillCount)),
    signalObservations: rawSignalObservations.map(parseSignalObservation),
  }
}

function parseMarker(value: unknown, sourceFillCount?: number): PostTradeMarker {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid execution marker.')
  const row = value as Record<string, unknown>
  const allowed = ['kind', 'xPercent', 'yPercent', 'evidence', 'confidence', 'price', 'time', 'sourceFillIndex', 'signalName']
  if (Object.keys(row).some((key) => !allowed.includes(key))) throw new Error('Execution marker contains unsupported fields.')
  if (!['entry', 'exit', 'signal'].includes(String(row.kind))) throw new Error('Invalid marker kind.')
  const kind = row.kind as PostTradeMarker['kind']
  const sourceFillIndex = row.sourceFillIndex
  if (sourceFillIndex !== undefined && (!Number.isInteger(sourceFillIndex) || (sourceFillIndex as number) < 0 || sourceFillCount === undefined || (sourceFillIndex as number) >= sourceFillCount || kind === 'signal')) throw new Error('Marker does not match a source execution fill.')
  const confidence = row.confidence
  if (!['high', 'medium', 'low'].includes(String(confidence))) throw new Error('Invalid marker confidence.')
  const price = optionalPositiveNumber(row.price, 'marker price')
  const time = optionalText(row.time, 80, 'marker time')
  const signalName = optionalText(row.signalName, 100, 'signal name')
  if (kind === 'signal' && !signalName) throw new Error('A signal marker needs a signal name.')
  if (kind !== 'signal' && signalName) throw new Error('Only signal markers can have a signal name.')
  return {
    kind,
    xPercent: percent(row.xPercent, 'marker x position'),
    yPercent: percent(row.yPercent, 'marker y position'),
    evidence: boundedString(row.evidence, 600, 'marker evidence'),
    confidence: confidence as MarkerConfidence,
    ...(price !== undefined ? { price } : {}),
    ...(time ? { time } : {}),
    ...(sourceFillIndex !== undefined ? { sourceFillIndex: sourceFillIndex as number } : {}),
    ...(signalName ? { signalName } : {}),
  }
}

function parseSignalObservation(value: unknown): PostTradeSignalObservation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid strategy signal observation.')
  const row = value as Record<string, unknown>
  if (Object.keys(row).some((key) => !['signalName', 'status', 'evidence', 'location'].includes(key))) throw new Error('Strategy signal observation contains unsupported fields.')
  if (!['observed', 'not_visible', 'uncertain'].includes(String(row.status))) throw new Error('Invalid strategy signal status.')
  const location = row.location === undefined || row.location === null ? undefined : parseLocation(row.location)
  return {
    signalName: boundedString(row.signalName, 100, 'signal name'),
    status: row.status as SignalObservationStatus,
    evidence: boundedString(row.evidence, 600, 'signal evidence'),
    ...(location ? { location } : {}),
  }
}

function parseLocation(value: unknown): EvidenceLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid evidence location.')
  const row = value as Record<string, unknown>
  if (Object.keys(row).some((key) => !['xPercent', 'yPercent'].includes(key))) throw new Error('Invalid evidence location.')
  return { xPercent: percent(row.xPercent, 'evidence x position'), yPercent: percent(row.yPercent, 'evidence y position') }
}

function boundedString(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`Invalid ${label}.`)
  return value.trim()
}

function optionalText(value: unknown, max: number, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  return boundedString(value, max, label)
}

function optionalPositiveNumber(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value >= 1_000_000) throw new Error(`Invalid ${label}.`)
  return value
}

function percent(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) throw new Error(`Invalid ${label}.`)
  return value
}

export function validateScreenshotTradeDraft(draft: ScreenshotTradeDraft): string[] {
  const errors: string[] = []
  if (!draft.pair || !supportedPairs.includes(draft.pair)) errors.push('Choose the instrument.')
  if (draft.side !== 'Long' && draft.side !== 'Short') errors.push('Choose Long or Short.')
  if (draft.setup.trim().length > 120) errors.push('Keep the strategy name under 120 characters.')
  if (draft.commission === undefined || !Number.isFinite(draft.commission) || draft.commission < 0 || draft.commission > 1_000_000) errors.push('Confirm the commission amount, including zero if there was no commission.')
  if (draft.swap === undefined || !Number.isFinite(draft.swap) || Math.abs(draft.swap) > 1_000_000) errors.push('Confirm the swap amount, including zero if there was no swap.')
  if (draft.fills.length < 2 || draft.fills.length > 100) errors.push('Add at least one entry fill and one exit fill.')
  if (!draft.pair || !draft.side || draft.fills.length > 100) return [...new Set(errors)]
  const firstEntryIndex = draft.fills.findIndex((fill) => fill.kind === 'entry')
  if (firstEntryIndex !== 0) errors.push('The first execution fill must be an entry.')
  const positionFills: PositionFill[] = []
  for (let index = 0; index < draft.fills.length; index++) {
    const row = draft.fills[index]
    if (row.kind !== 'entry' && row.kind !== 'exit') { errors.push(`Fill ${index + 1}: choose entry or exit.`); continue }
    if (row.price === undefined || row.lots === undefined) { errors.push(`Fill ${index + 1}: confirm date, UTC time, price, and lot size.`); continue }
    const fill = { date: row.date, time: row.time, price: row.price, lots: row.lots }
    if (index === 0) {
      errors.push(...validatePositionStart({ pair: draft.pair, side: draft.side, fill, setup: draft.setup }).map((message) => `Fill 1: ${message}`))
    } else {
      errors.push(...validatePositionFill(positionFills, draft.side, row.kind, fill).map((message) => `Fill ${index + 1}: ${message}`))
    }
    positionFills.push({ ...fill, action: fillAction(draft.side, row.kind), sequence: index + 1 })
  }
  if (positionFills.length === draft.fills.length && positionFills.length > 0) {
    const lifecycle = positionLifecycle(positionFills, draft.side)
    if (!lifecycle.closed || lifecycle.averageExit === undefined) errors.push('Exit fills must close all of the position before confirming this screenshot trade.')
    else if (draft.commission !== undefined && draft.swap !== undefined && Number.isFinite(draft.commission) && Number.isFinite(draft.swap)) {
      const entries = draft.fills.filter((fill) => fill.kind === 'entry')
      const exits = draft.fills.filter((fill) => fill.kind === 'exit')
      const first = entries[0]
      const last = exits.at(-1)
      const candidate: TradeInput = {
        date: first.date,
        ...(last && last.date !== first.date ? { exitDate: last.date } : {}),
        pair: draft.pair,
        side: draft.side,
        lots: lifecycle.openedLots,
        entry: lifecycle.averageEntry,
        exit: lifecycle.averageExit,
        entryTime: first.time,
        exitTime: last?.time ?? '',
        commission: draft.commission,
        swap: draft.swap,
        setup: draft.setup.trim() || 'Screenshot entry',
      }
      errors.push(...validateTrade(candidate))
    }
  }
  return [...new Set(errors)]
}

export function confirmScreenshotTrade(draft: ScreenshotTradeDraft): { errors: string[]; value?: ConfirmedScreenshotTrade } {
  const errors = validateScreenshotTradeDraft(draft)
  if (errors.length || !draft.pair || !draft.side || draft.commission === undefined || draft.swap === undefined) return { errors }
  const fills: PositionFill[] = draft.fills.map((fill, index) => ({ date: fill.date, time: fill.time, price: fill.price!, lots: fill.lots!, action: fillAction(draft.side!, fill.kind), sequence: index + 1 }))
  const lifecycle = positionLifecycle(fills, draft.side)
  const entries = draft.fills.filter((fill) => fill.kind === 'entry')
  const exits = draft.fills.filter((fill) => fill.kind === 'exit')
  const first = entries[0]!
  const last = exits.at(-1)!
  const trade: TradeInput = {
    date: first.date,
    ...(last.date !== first.date ? { exitDate: last.date } : {}),
    pair: draft.pair,
    side: draft.side,
    lots: lifecycle.openedLots,
    entry: lifecycle.averageEntry,
    exit: lifecycle.averageExit!,
    entryTime: first.time,
    exitTime: last.time,
    commission: draft.commission,
    swap: draft.swap,
    setup: draft.setup.trim() || 'Screenshot entry',
  }
  return {
    errors: [],
    value: {
      trade,
      executions: draft.fills.map((fill) => ({ date: fill.date, time: fill.time, action: fillAction(draft.side!, fill.kind), price: fill.price!, lots: fill.lots! })),
    },
  }
}
