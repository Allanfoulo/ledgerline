import { supportedPairs, type Pair, type Side } from './trade'

export type PositionFillKind = 'entry' | 'exit'
export type PositionFillInput = { date: string; time: string; price: number; lots: number }
export type PositionFill = PositionFillInput & { action: 'Buy' | 'Sell'; sequence: number }

export type PositionLifecycle = {
  openedLots: number
  exitedLots: number
  openLots: number
  averageEntry: number
  averageExit?: number
  closed: boolean
}

const lotTolerance = 1e-6

export function fillAction(side: Side, kind: PositionFillKind): PositionFill['action'] {
  return side === 'Long' ? kind === 'entry' ? 'Buy' : 'Sell' : kind === 'entry' ? 'Sell' : 'Buy'
}

export function validatePositionStart(input: { pair: Pair; side: Side; fill: PositionFillInput; setup: string }): string[] {
  const errors = validateFill(input.fill)
  if (!supportedPairs.includes(input.pair)) errors.push('Choose a supported Forex pair or XAU/USD.')
  if (!['Long', 'Short'].includes(input.side)) errors.push('Choose Long or Short.')
  if (input.setup.length > 120) errors.push('Strategy name is too long.')
  return errors
}

export function validatePositionFill(fills: PositionFill[], side: Side, kind: PositionFillKind, next: PositionFillInput): string[] {
  const errors = validateFill(next)
  const lifecycle = positionLifecycle(fills, side)
  if (kind === 'entry' && lifecycle.exitedLots > 0) errors.push('Entry fills must all be recorded before the first exit.')
  const last = fills.at(-1)
  if (last && `${next.date}T${next.time}` < `${last.date}T${last.time}`) errors.push('Fill time must be at or after the previous fill time (UTC).')
  if (kind === 'exit' && next.lots > lifecycle.openLots + lotTolerance) errors.push(`Exit size exceeds the ${formatLots(lifecycle.openLots)} lots still open.`)
  return errors
}

export function positionLifecycle(fills: PositionFill[], side: Side): PositionLifecycle {
  const entries = fills.filter((fill) => fill.action === fillAction(side, 'entry'))
  const exits = fills.filter((fill) => fill.action === fillAction(side, 'exit'))
  const openedLots = entries.reduce((sum, fill) => sum + fill.lots, 0)
  const exitedLots = exits.reduce((sum, fill) => sum + fill.lots, 0)
  const openLots = Math.max(0, openedLots - exitedLots)
  const averageEntry = weightedAverage(entries)
  const averageExit = exits.length ? weightedAverage(exits) : undefined
  return { openedLots, exitedLots, openLots, averageEntry, averageExit, closed: openedLots > 0 && openLots <= lotTolerance }
}

export function weightedAverage(fills: Array<Pick<PositionFillInput, 'price' | 'lots'>>): number {
  const total = fills.reduce((sum, fill) => sum + fill.lots, 0)
  return total > 0 ? fills.reduce((sum, fill) => sum + fill.price * fill.lots, 0) / total : 0
}

export function isValidPositionDateTime(date: string, time: string) {
  const dateValue = new Date(`${date}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(dateValue.getTime()) && dateValue.toISOString().slice(0, 10) === date && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
}

export function validateFill(fill: PositionFillInput): string[] {
  const errors: string[] = []
  if (!isValidPositionDateTime(fill.date, fill.time)) errors.push('Use a valid UTC date and time.')
  if (!Number.isFinite(fill.lots) || fill.lots <= 0 || fill.lots > 10_000) errors.push('Fill lots must be greater than zero and no more than 10,000.')
  if (!Number.isFinite(fill.price) || fill.price <= 0 || fill.price >= 1_000_000) errors.push('Fill price must be positive and within the supported range.')
  return errors
}

function formatLots(value: number) {
  return value.toLocaleString(undefined, { maximumFractionDigits: 6 })
}
