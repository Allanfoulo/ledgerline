import { validateTrade } from './trade'
import type { Pair, Side, TradeInput } from './trade'

export type BlindReplayCandle = { time: string; open: number; high: number; low: number; close: number }
export type BlindReplayBias = 'bullish' | 'bearish' | 'neutral'
export type BlindReplayThesis = { bias: BlindReplayBias; thesis: string; entryCondition: string; invalidation: string; target: string }
export type BlindReplayPosition = { id: string; side: Side; openedLots: number; remainingLots: number; entry: number; entryDate: string; entryTime: string }
export type BlindReplayFill = { id: string; action: 'entry' | 'exit'; positionId: string; side: Side; lots: number; price: number; date: string; time: string }

export const blindReplayContextBars = 30
export const blindReplayAfterExitBars = 15
export const blindReplayMaxBars = 5000

export type BlindReplayWindow = { candles: BlindReplayCandle[]; startIndex: number; cutoffIndex: number; endIndex: number; cutoffTime: string }

function minuteIndex(candles: BlindReplayCandle[], timestamp: string) {
  return candles.findIndex((candle) => candle.time === timestamp)
}

export function deriveBlindReplayWindow(candles: BlindReplayCandle[], entryTimestamp: string, exitTimestamp: string): BlindReplayWindow {
  if (candles.length > blindReplayMaxBars) throw new Error('This Trade Print has more candle history than a single blind drill can safely use.')
  if (candles.length < blindReplayContextBars + blindReplayAfterExitBars + 2) throw new Error('This Trade Print does not contain enough one-minute candles for a blind drill.')
  let previousTime = ''
  for (const candle of candles) {
    const parsed = Date.parse(`${candle.time}Z`)
    if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:00$/.test(candle.time) || !Number.isFinite(parsed) || candle.time <= previousTime || ![candle.open, candle.high, candle.low, candle.close].every((value) => Number.isFinite(value) && value > 0) || candle.high < Math.max(candle.open, candle.close) || candle.low > Math.min(candle.open, candle.close)) {
      throw new Error('This Trade Print candle history is incomplete or invalid for a blind drill.')
    }
    previousTime = candle.time
  }
  const entryIndex = minuteIndex(candles, entryTimestamp)
  const exitIndex = minuteIndex(candles, exitTimestamp)
  if (entryIndex < blindReplayContextBars || exitIndex <= entryIndex || exitIndex + blindReplayAfterExitBars >= candles.length) {
    throw new Error('This Trade Print does not have enough recorded candle context before entry and after exit to support a fair blind drill.')
  }
  const startIndex = entryIndex - blindReplayContextBars
  const cutoffIndex = entryIndex - 1
  const endIndex = exitIndex + blindReplayAfterExitBars
  const scenario = candles.slice(startIndex, endIndex + 1)
  if (scenario.length > blindReplayMaxBars) throw new Error('The historical window is too long for a blind drill.')
  return { candles: scenario, startIndex, cutoffIndex: cutoffIndex - startIndex, endIndex: endIndex - startIndex, cutoffTime: candles[cutoffIndex].time }
}

export function validateBlindReplayThesis(value: BlindReplayThesis): string[] {
  const errors: string[] = []
  if (!['bullish', 'bearish', 'neutral'].includes(value.bias)) errors.push('Choose a directional thesis.')
  if (value.thesis.trim().length < 8 || value.thesis.length > 2000) errors.push('Write a thesis between 8 and 2,000 characters.')
  if (value.entryCondition.length > 800 || value.invalidation.length > 800 || value.target.length > 800) errors.push('Keep each thesis detail under 800 characters.')
  return errors
}

function timeParts(candle: BlindReplayCandle) {
  return { date: candle.time.slice(0, 10), time: candle.time.slice(11, 16) }
}

export function openBlindReplayPosition(side: Side, lots: number, current: BlindReplayCandle, id: string): { position: BlindReplayPosition; fill: BlindReplayFill } {
  if (!Number.isFinite(lots) || lots <= 0 || lots > 10000 || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Enter a valid practice position size.')
  const { date, time } = timeParts(current)
  const position: BlindReplayPosition = { id, side, openedLots: lots, remainingLots: lots, entry: current.open, entryDate: date, entryTime: time }
  return { position, fill: { id, action: 'entry', positionId: id, side, lots, price: current.open, date, time } }
}

export function closeBlindReplayPosition(position: BlindReplayPosition, pair: Pair, current: BlindReplayCandle, lots: number, commission: number, commandId: string): { position?: BlindReplayPosition; trade: TradeInput; fill: BlindReplayFill } {
  if (!Number.isFinite(lots) || lots <= 0 || lots - position.remainingLots > 1e-8 || !Number.isFinite(commission) || commission < 0 || commandId.length < 1) throw new Error('Enter a valid close size and nonnegative commission.')
  const { date, time } = timeParts(current)
  const trade: TradeInput = { date: position.entryDate, ...(position.entryDate !== date ? { exitDate: date } : {}), pair, side: position.side, lots, entry: position.entry, exit: current.open, entryTime: position.entryTime, exitTime: time, commission, swap: 0, setup: 'Blind replay practice' }
  const errors = validateTrade(trade)
  if (errors.length) throw new Error(errors.join(' '))
  const remainingLots = Math.max(0, position.remainingLots - lots)
  const fill: BlindReplayFill = { id: commandId, action: 'exit', positionId: position.id, side: position.side, lots, price: current.open, date, time }
  return { ...(remainingLots > 1e-8 ? { position: { ...position, remainingLots } } : {}), trade, fill }
}

export function replayBlindCandlesThrough(candles: BlindReplayCandle[], cursor: number): BlindReplayCandle[] {
  const current = candles[cursor]
  if (!current || cursor < 0 || cursor >= candles.length) return []
  return [...candles.slice(0, cursor), { time: current.time, open: current.open, high: current.open, low: current.open, close: current.open }]
}
