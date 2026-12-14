import { v } from 'convex/values'

export const blindReplayCandle = v.object({ time: v.string(), open: v.number(), high: v.number(), low: v.number(), close: v.number() })
export const blindReplayBias = v.union(v.literal('bullish'), v.literal('bearish'), v.literal('neutral'))
export const blindReplayThesis = v.object({ bias: blindReplayBias, thesis: v.string(), entryCondition: v.string(), invalidation: v.string(), target: v.string() })
export const blindReplayPosition = v.object({ id: v.string(), side: v.union(v.literal('Long'), v.literal('Short')), openedLots: v.number(), remainingLots: v.number(), entry: v.number(), entryDate: v.string(), entryTime: v.string() })
export const blindReplayFill = v.object({ id: v.string(), action: v.union(v.literal('entry'), v.literal('exit')), positionId: v.string(), side: v.union(v.literal('Long'), v.literal('Short')), lots: v.number(), price: v.number(), date: v.string(), time: v.string() })
export const blindReplayTrade = v.object({ date: v.string(), exitDate: v.optional(v.string()), pair: v.union(v.literal('EUR/USD'), v.literal('GBP/USD'), v.literal('AUD/USD'), v.literal('XAU/USD')), side: v.union(v.literal('Long'), v.literal('Short')), lots: v.number(), entry: v.number(), exit: v.number(), entryTime: v.string(), exitTime: v.string(), commission: v.number(), swap: v.number(), setup: v.string() })
export const blindReplayCommandKind = v.union(v.literal('start'), v.literal('thesis'), v.literal('step'), v.literal('entry'), v.literal('exit'), v.literal('finish'))
