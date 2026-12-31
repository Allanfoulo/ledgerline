import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parsePostTradeAnalysis } from '../src/domain/postTradeReview'

test('post-trade analysis treats omitted findings as empty arrays', () => {
  assert.deepEqual(parsePostTradeAnalysis({}), {
    instrument: undefined,
    timeframe: undefined,
    side: undefined,
    markers: [],
    signalObservations: [],
  })
})

test('post-trade analysis still requires a readable name for signal markers', () => {
  assert.throws(() => parsePostTradeAnalysis({ markers: [{
    kind: 'signal', xPercent: 42, yPercent: 52, evidence: 'A small chart label', confidence: 'medium',
  }] }), /signal marker needs a signal name/)
})

test('post-trade analysis rejects malformed finding collections', () => {
  assert.throws(() => parsePostTradeAnalysis({ markers: null }), /Invalid execution markers/)
  assert.throws(() => parsePostTradeAnalysis({ signalObservations: {} }), /Invalid strategy signal observations/)
})
