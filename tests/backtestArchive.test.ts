import assert from 'node:assert/strict'
import test from 'node:test'
import {
  candleSnapshotRevision,
  DRAWING_LIBRARY_VERSION,
  validateBacktestArchive,
  type BacktestArchiveDraft,
  type ReplayCandleSnapshot,
} from '../src/domain/backtestArchive'

const candles: ReplayCandleSnapshot[] = [
  { time: '2026-11-17T08:00', open: 4000, high: 4004, low: 3998, close: 4002 },
  { time: '2026-11-17T08:01', open: 4002, high: 4006, low: 4001, close: 4005 },
]

const drawing = (id = 'line-1') => ({
  id,
  kind: 'trend-line',
  points: [{ time: 1794902400, price: 4000 }, { time: 1794902460, price: 4005 }],
  style: { color: '#8dd8a4' },
})

function validArchive(overrides: Partial<BacktestArchiveDraft> = {}): BacktestArchiveDraft {
  return {
    interval: 1,
    candles,
    drawingCount: 1,
    drawingsJson: JSON.stringify([drawing()]),
    libraryVersion: DRAWING_LIBRARY_VERSION,
    candleSource: 'twelve-data',
    candleSourceRevision: candleSnapshotRevision(candles),
    anchorSemantics: 'utc-time-price',
    ...overrides,
  }
}

const session = { date: '2026-11-17', pair: 'XAU/USD' as const, startTime: '08:00', endTime: '08:02' }

test('valid chart archives match their bounded candles and drawing snapshot', () => {
  assert.deepEqual(validateBacktestArchive(validArchive(), session, []), [])
})

test('candle fingerprint changes with candle content and rejects a stale revision', () => {
  const changedCandles = candles.map((candle, index) => index === 1 ? { ...candle, close: 4005.5 } : candle)
  assert.notEqual(candleSnapshotRevision(changedCandles), candleSnapshotRevision(candles))
  assert.ok(validateBacktestArchive(validArchive({ candles: changedCandles }), session, []).includes('The saved candle fingerprint does not match its archived price data.'))
})

test('archive rejects invalid drawing JSON, count mismatches, and duplicate drawing IDs', () => {
  assert.ok(validateBacktestArchive(validArchive({ drawingsJson: '{bad json' }), session, []).includes('The chart annotation snapshot is invalid.'))
  assert.ok(validateBacktestArchive(validArchive({ drawingCount: 2 }), session, []).includes('The chart annotation snapshot is invalid or does not match its drawing count.'))
  assert.ok(validateBacktestArchive(validArchive({ drawingsJson: JSON.stringify([drawing(), drawing()]), drawingCount: 2 }), session, []).includes('The chart annotation snapshot is invalid or does not match its drawing count.'))
})

test('archive rejects candles outside the selected day, replay window, or chronological order', () => {
  const outsideWindow = candles.map((candle, index) => index === 1 ? { ...candle, time: '2026-11-17T08:03' } : candle)
  const wrongDay = candles.map((candle, index) => index === 0 ? { ...candle, time: '2026-11-18T08:00' } : candle)
  const outOfOrder = [...candles].reverse()

  for (const [invalid, expected] of [
    [outsideWindow, 'The saved candle snapshot extends outside the replay window.'],
    [wrongDay, 'The saved candle snapshot has invalid or out-of-order price data.'],
    [outOfOrder, 'The saved candle snapshot has invalid or out-of-order price data.'],
  ] as const) {
    const archive = validArchive({ candles: invalid, candleSourceRevision: candleSnapshotRevision(invalid) })
    assert.ok(validateBacktestArchive(archive, session, []).includes(expected))
  }
})
