import type { Pair, TradeInput } from './trade'

export type ReplayCandleSnapshot = { time: string; open: number; high: number; low: number; close: number }
export type ArchivedChartInterval = 1 | 5 | 15 | 60

export type BacktestArchiveDraft = {
  candles: ReplayCandleSnapshot[]
  interval: ArchivedChartInterval
  drawingCount: number
  drawingsJson: string
  libraryVersion: string
  candleSource: 'twelve-data'
  candleSourceRevision: string
  anchorSemantics: 'utc-time-price'
  planVersionId?: string
}

export type BacktestArchive = Omit<BacktestArchiveDraft, 'candleSource'> & {
  id: string
  sessionId: string
  pair: Pair
  date: string
  startTime: string
  endTime: string
  schemaVersion: 1
  planVersionId?: string
  planTitle?: string
  planVersion?: number
  candleSource?: 'twelve-data'
  createdAt: number
}

export const MAX_ARCHIVE_CANDLES = 1500
export const MAX_ARCHIVE_DRAWINGS = 100
export const MAX_DRAWING_SNAPSHOT_BYTES = 65_536
export const DRAWING_LIBRARY_VERSION = 'lightweight-charts-drawing@0.6.3'
const intervals = new Set<number>([1, 5, 15, 60])
const candleTime = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/

/** Stable content fingerprint for the archived candle window (identity, not an auth token). */
export function candleSnapshotRevision(candles: ReplayCandleSnapshot[]): string {
  const canonical = JSON.stringify(candles.map(({ time, open, high, low, close }) => [time, open, high, low, close]))
  let hash = 0xcbf29ce484222325n
  for (const byte of new TextEncoder().encode(canonical)) {
    hash ^= BigInt(byte)
    hash = BigInt.asUintN(64, hash * 0x100000001b3n)
  }
  return `fnv1a64:v1:${hash.toString(16).padStart(16, '0')}`
}

function isDrawingRecord(value: unknown): value is { id: string; kind: string; points: { time: number; price: number }[]; style: Record<string, unknown> } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const drawing = value as Record<string, unknown>
  if (typeof drawing.id !== 'string' || !drawing.id.trim() || typeof drawing.kind !== 'string' || !drawing.kind.trim() || !drawing.style || typeof drawing.style !== 'object' || Array.isArray(drawing.style) || !Array.isArray(drawing.points) || drawing.points.length < 1) return false
  return drawing.points.every((point) => {
    if (!point || typeof point !== 'object' || Array.isArray(point)) return false
    const anchor = point as Record<string, unknown>
    return typeof anchor.time === 'number' && Number.isSafeInteger(anchor.time) && typeof anchor.price === 'number' && Number.isFinite(anchor.price)
  })
}

export function validateBacktestArchive(archive: BacktestArchiveDraft, session: { date: string; pair: Pair; startTime: string; endTime: string }, trades: TradeInput[]): string[] {
  const errors: string[] = []
  if (!intervals.has(archive.interval)) errors.push('Choose a supported chart interval.')
  if (archive.libraryVersion !== DRAWING_LIBRARY_VERSION || archive.anchorSemantics !== 'utc-time-price' || archive.candleSource !== 'twelve-data') errors.push('The drawing snapshot is missing its chart source or format identity.')
  if (!Number.isInteger(archive.drawingCount) || archive.drawingCount < 1 || archive.drawingCount > MAX_ARCHIVE_DRAWINGS) errors.push(`A saved chart needs 1 to ${MAX_ARCHIVE_DRAWINGS} drawings.`)
  if (new TextEncoder().encode(archive.drawingsJson).length > MAX_DRAWING_SNAPSHOT_BYTES) errors.push('The chart annotations are too large to archive. Remove some drawings and try again.')
  try {
    const parsed: unknown = JSON.parse(archive.drawingsJson)
    if (!Array.isArray(parsed) || parsed.length !== archive.drawingCount || !parsed.every(isDrawingRecord) || new Set(parsed.map((drawing) => drawing.id)).size !== parsed.length) errors.push('The chart annotation snapshot is invalid or does not match its drawing count.')
  } catch { errors.push('The chart annotation snapshot is invalid.') }
  if (archive.candles.length < 2 || archive.candles.length > MAX_ARCHIVE_CANDLES) errors.push(`The saved chart must contain 2 to ${MAX_ARCHIVE_CANDLES} candles.`)
  let previous = ''
  for (const candle of archive.candles) {
    const validPrices = [candle.open, candle.high, candle.low, candle.close].every((price) => Number.isFinite(price) && price > 0)
    if (!candleTime.test(candle.time) || candle.time.slice(0, 10) !== session.date || !validPrices || candle.high < Math.max(candle.open, candle.close, candle.low) || candle.low > Math.min(candle.open, candle.close, candle.high) || (previous && candle.time <= previous)) {
      errors.push('The saved candle snapshot has invalid or out-of-order price data.')
      break
    }
    if (candle.time.slice(11) < session.startTime || candle.time.slice(11) > session.endTime) {
      errors.push('The saved candle snapshot extends outside the replay window.')
      break
    }
    previous = candle.time
  }
  const lastCandle = archive.candles.at(-1)
  if (lastCandle && trades.some((trade) => trade.exitTime > lastCandle.time.slice(11))) errors.push('The saved chart ends before one or more simulated exits.')
  if (archive.candleSourceRevision !== candleSnapshotRevision(archive.candles)) errors.push('The saved candle fingerprint does not match its archived price data.')
  return errors
}
