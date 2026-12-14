import { v } from 'convex/values'
import { mutation, query } from './_generated/server'
import type { MutationCtx, QueryCtx } from './_generated/server'
import type { Doc, Id } from './_generated/dataModel'
import { belongsTo, requireOwner } from './identity'
import { deriveBlindReplayWindow, openBlindReplayPosition, closeBlindReplayPosition, replayBlindCandlesThrough, validateBlindReplayThesis } from '../src/domain/blindReplayDrill'
import type { BlindReplayCandle, BlindReplayThesis } from '../src/domain/blindReplayDrill'
import { forexPnl } from '../src/domain/trade'
import type { TradeInput } from '../src/domain/trade'
import { blindReplayThesis as thesisValidator } from './blindReplayValidators'

const sideValidator = v.union(v.literal('Long'), v.literal('Short'))
const commandIdValidator = v.string()

function requireCommandId(value: string) {
  if (!/^[0-9a-f-]{36}$/i.test(value)) throw new Error('This practice action needs a valid request ID. Retry the action.')
}

async function ownedDrill(ctx: QueryCtx, drillId: Id<'blindReplayDrills'>, owner: string) {
  const drill = await ctx.db.get(drillId)
  const account = drill && await ctx.db.get(drill.accountId)
  if (!drill || !account || !belongsTo(drill.owner, owner) || !belongsTo(account.owner, owner) || account._id !== drill.accountId) throw new Error('Blind replay drill not found.')
  const candleData = drill.candleDataId && await ctx.db.get(drill.candleDataId)
  if (!candleData || candleData.drillId !== drill._id || candleData.accountId !== drill.accountId || candleData.sourcePrintId !== drill.printId || !belongsTo(candleData.owner, owner)) throw new Error('The private practice candle window is unavailable.')
  if (!Number.isSafeInteger(drill.cursor) || drill.cursor < 0 || drill.cursor >= candleData.candles.length) throw new Error('Practice candle cursor is invalid. Reload the drill.')
  return { drill, account, candleData }
}

async function commandAlreadyApplied(ctx: QueryCtx, owner: string, drillId: Id<'blindReplayDrills'>, commandId: string, kind: Doc<'blindReplayCommands'>['kind']) {
  const previous = await ctx.db.query('blindReplayCommands').withIndex('by_owner_command', (q) => q.eq('owner', owner).eq('commandId', commandId)).unique()
  if (!previous) return null
  if (previous.drillId !== drillId || previous.kind !== kind || !belongsTo(previous.owner, owner)) throw new Error('This request ID was already used for a different practice action.')
  return previous
}

function assertRevision(drill: Doc<'blindReplayDrills'>, expectedRevision: number) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== drill.revision) throw new Error('This practice drill changed in another session. Reload it before continuing.')
}

async function recordCommand(ctx: MutationCtx, args: { owner: string; accountId: Id<'tradingAccounts'>; drillId: Id<'blindReplayDrills'>; commandId: string; kind: Doc<'blindReplayCommands'>['kind']; revision: number }) {
  const { revision, ...command } = args
  await ctx.db.insert('blindReplayCommands', { ...command, resultRevision: revision, createdAt: Date.now() })
}

function asCandle(candle: { time: string; open: number; high: number; low: number; close: number }): BlindReplayCandle {
  return { time: candle.time, open: candle.open, high: candle.high, low: candle.low, close: candle.close }
}

async function scenarioFingerprint(candles: BlindReplayCandle[]) {
  const canonical = candles.map(({ time, open, high, low, close }) => `${time}|${open}|${high}|${low}|${close}`).join('\n')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export const listForPrint = query({ args: { printId: v.id('tradePrints') }, handler: async (ctx, { printId }) => {
  const owner = await requireOwner(ctx)
  const print = await ctx.db.get(printId)
  const account = print && await ctx.db.get(print.accountId)
  if (!print || !account || !belongsTo(print.owner, owner) || !belongsTo(account.owner, owner)) throw new Error('Trade Print not found.')
  const drills = await ctx.db.query('blindReplayDrills').withIndex('by_print', (q) => q.eq('printId', printId)).order('desc').take(20)
  const summaries = []
  for (const drill of drills) {
    if (!belongsTo(drill.owner, owner) || drill.accountId !== account._id) continue
    const [review, version] = await Promise.all([ctx.db.get(drill.reviewId), ctx.db.get(drill.reviewVersionId)])
    if (!review || review.targetKind !== 'trade_print' || review.printId !== print._id || review.accountId !== account._id || !belongsTo(review.owner, owner) || !version || version.reviewId !== review._id || version.status !== 'complete' || version.version !== drill.reviewVersion || !belongsTo(version.owner, owner)) continue
    summaries.push({ id: String(drill._id), status: drill.status, revision: drill.revision, reviewVersion: drill.reviewVersion, planVersion: drill.planVersion, strategyVersion: drill.strategyVersion, createdAt: drill.createdAt, completedAt: drill.completedAt, simulatedNetPnl: drill.status === 'completed' ? drill.closedTrades.reduce((total, trade) => total + forexPnl(trade).netPnl, 0) : undefined })
  }
  return summaries
} })

export const get = query({ args: { drillId: v.id('blindReplayDrills') }, handler: async (ctx, { drillId }) => {
  const owner = await requireOwner(ctx)
  const { drill, candleData } = await ownedDrill(ctx, drillId, owner)
  const candles = candleData.candles.map(asCandle)
  if (drill.cursor < 0 || drill.cursor >= candles.length) throw new Error('Practice candle cursor is invalid. Reload the drill.')
  const visibleCandles = replayBlindCandlesThrough(candles, drill.cursor)
  const currentCandle = candles[drill.cursor]
  const nextCandle = drill.cursor < candles.length - 1 ? candles[drill.cursor + 1] : undefined
  const timeGapMinutes = nextCandle ? Math.round((Date.parse(`${nextCandle.time}Z`) - Date.parse(`${currentCandle.time}Z`)) / 60_000) : 1
  const result: Record<string, unknown> = {
    id: String(drill._id), pair: drill.pair, status: drill.status, revision: drill.revision,
    cutoffTime: drill.cutoffTime, currentTime: currentCandle.time, timeGapMinutes,
    hasNext: drill.cursor < candles.length - 1, canFinish: drill.cursor === candles.length - 1 && drill.positions.length === 0,
    candles: visibleCandles, thesis: drill.thesis, positions: drill.positions, fills: drill.fills, closedTrades: drill.closedTrades,
    reviewVersion: drill.reviewVersion, planVersion: drill.planVersion, strategyVersion: drill.strategyVersion,
    simulatedNetPnl: drill.closedTrades.reduce((total, trade) => total + forexPnl(trade).netPnl, 0),
    reflection: drill.reflection,
  }
  if (drill.status === 'completed') {
    const [review, reviewVersion, trade] = await Promise.all([ctx.db.get(drill.reviewId), ctx.db.get(drill.reviewVersionId), ctx.db.get(drill.tradeId)])
    if (review && review._id === drill.reviewId && review.targetKind === 'trade_print' && review.printId === drill.printId && review.accountId === drill.accountId && belongsTo(review.owner, owner) && reviewVersion && reviewVersion.reviewId === drill.reviewId && reviewVersion.version === drill.reviewVersion && reviewVersion.status === 'complete' && belongsTo(reviewVersion.owner, owner) && trade && trade.accountId === drill.accountId && belongsTo(trade.owner, owner) && trade.exit !== undefined && trade.exitTime) {
      const original = { date: trade.date, exitDate: trade.exitDate, pair: trade.pair, side: trade.side, lots: trade.lots, entry: trade.entry, exit: trade.exit, entryTime: trade.entryTime, exitTime: trade.exitTime, commission: trade.commission, swap: trade.swap, setup: trade.setup }
      result.originalReview = reviewVersion.content
      result.originalOutcome = { side: trade.side, pair: trade.pair, entryDate: trade.date, exitDate: trade.exitDate ?? trade.date, entry: trade.entry, exit: trade.exit, netPnl: forexPnl(original).netPnl }
    }
  }
  return result
} })

export const start = mutation({ args: { printId: v.id('tradePrints'), reviewVersionId: v.id('printReviewVersions'), expectedReviewRevision: v.number(), commandId: commandIdValidator }, handler: async (ctx, { printId, reviewVersionId, expectedReviewRevision, commandId }) => {
  const owner = await requireOwner(ctx)
  requireCommandId(commandId)
  const previousCommand = await ctx.db.query('blindReplayCommands').withIndex('by_owner_command', (q) => q.eq('owner', owner).eq('commandId', commandId)).unique()
  if (previousCommand) {
    const existing = await ctx.db.get(previousCommand.drillId)
    if (!existing || previousCommand.kind !== 'start' || existing.printId !== printId || existing.reviewVersionId !== reviewVersionId || !belongsTo(previousCommand.owner, owner)) throw new Error('This start request ID was already used for a different drill.')
    return String(existing._id)
  }
  const print = await ctx.db.get(printId)
  const account = print && await ctx.db.get(print.accountId)
  if (!print || !account || !belongsTo(print.owner, owner) || !belongsTo(account.owner, owner) || account._id !== print.accountId) throw new Error('Trade Print not found.')
  if (print.origin !== 'mt5') throw new Error('Blind replay currently needs an MT5 Trade Print with server-held one-minute candles.')
  if (print.coverage !== 'complete' || !print.candles?.length) throw new Error('This Trade Print does not have complete server-held candle history for a blind replay.')
  const trade = await ctx.db.get(print.tradeId)
  if (!trade || !belongsTo(trade.owner, owner) || trade.accountId !== account._id || trade.state === 'open' || trade.exit === undefined || !trade.exitTime) throw new Error('This Trade Print does not contain a closed execution for this account.')
  const reviewVersion = await ctx.db.get(reviewVersionId)
  const review = reviewVersion && await ctx.db.get(reviewVersion.reviewId)
  if (!reviewVersion || !review || review.targetKind !== 'trade_print' || review.printId !== print._id || review.accountId !== account._id || review.status !== 'complete' || review.latestVersionId !== reviewVersion._id || reviewVersion.status !== 'complete' || reviewVersion.content.kind !== 'trade' || !belongsTo(reviewVersion.owner, owner) || !belongsTo(review.owner, owner) || review.revision !== expectedReviewRevision) throw new Error('Open the latest completed review for this Trade Print before starting practice.')

  const entryTimestamp = `${trade.date}T${trade.entryTime}:00`
  const exitTimestamp = `${trade.exitDate ?? trade.date}T${trade.exitTime}:00`
  const window = deriveBlindReplayWindow(print.candles.map(asCandle), entryTimestamp, exitTimestamp)
  let planVersionId: Id<'executionPlanVersions'> | undefined
  let planVersion: number | undefined
  let strategyVersionId: Id<'strategyVersions'> | undefined
  let strategyVersion: number | undefined
  if (reviewVersion.planVersionId) {
    const pinnedPlanVersion = await ctx.db.get(reviewVersion.planVersionId)
    const parentPlan = pinnedPlanVersion && await ctx.db.get(pinnedPlanVersion.planId)
    if (!pinnedPlanVersion || !parentPlan || !belongsTo(pinnedPlanVersion.owner, owner) || !belongsTo(parentPlan.owner, owner) || pinnedPlanVersion.accountId !== parentPlan.accountId || (parentPlan.accountId && parentPlan.accountId !== account._id)) throw new Error('The completed review’s pinned plan version is not available for this account.')
    planVersionId = pinnedPlanVersion._id
    planVersion = pinnedPlanVersion.version
    const strategyLink = await ctx.db.query('planVersionStrategies').withIndex('by_plan_version', (q) => q.eq('planVersionId', pinnedPlanVersion._id)).unique()
    if (strategyLink) {
      const strategy = await ctx.db.get(strategyLink.strategyVersionId)
      const parentStrategy = strategy && await ctx.db.get(strategy.strategyId)
      if (!belongsTo(strategyLink.owner, owner) || strategyLink.planId !== pinnedPlanVersion.planId || strategyLink.planVersionId !== pinnedPlanVersion._id || !strategy || !parentStrategy || !belongsTo(strategy.owner, owner) || !belongsTo(parentStrategy.owner, owner)) throw new Error('The completed review’s pinned strategy version is not available.')
      strategyVersionId = strategy._id
      strategyVersion = strategy.version
    }
  }

  const now = Date.now()
  const drillId = await ctx.db.insert('blindReplayDrills', { owner, accountId: account._id, printId: print._id, tradeId: trade._id, reviewId: review._id, reviewVersionId: reviewVersion._id, reviewVersion: reviewVersion.version, ...(planVersionId ? { planVersionId, planVersion } : {}), ...(strategyVersionId ? { strategyVersionId, strategyVersion } : {}), pair: trade.pair, cutoffTime: window.cutoffTime, cursor: window.cutoffIndex, status: 'awaiting_thesis', revision: 0, positions: [], fills: [], closedTrades: [], startCommandId: commandId, createdAt: now, updatedAt: now })
  const scenarioRevision = await scenarioFingerprint(window.candles)
  const candleDataId = await ctx.db.insert('blindReplayCandleData', { owner, accountId: account._id, drillId, sourcePrintId: print._id, scenarioRevision, candles: window.candles, createdAt: now })
  await ctx.db.patch(drillId, { candleDataId })
  await recordCommand(ctx, { owner, accountId: account._id, drillId, commandId, kind: 'start', revision: 0 })
  return String(drillId)
} })

export const commitThesis = mutation({ args: { drillId: v.id('blindReplayDrills'), expectedRevision: v.number(), commandId: commandIdValidator, thesis: thesisValidator }, handler: async (ctx, { drillId, expectedRevision, commandId, thesis }) => {
  const owner = await requireOwner(ctx)
  requireCommandId(commandId)
  const { drill, account } = await ownedDrill(ctx, drillId, owner)
  const duplicate = await commandAlreadyApplied(ctx, owner, drillId, commandId, 'thesis')
  if (duplicate) return { revision: duplicate.resultRevision }
  assertRevision(drill, expectedRevision)
  if (drill.status !== 'awaiting_thesis') throw new Error('The cutoff thesis has already been committed.')
  const errors = validateBlindReplayThesis(thesis as BlindReplayThesis)
  if (errors.length) throw new Error(errors.join(' '))
  const revision = drill.revision + 1
  await ctx.db.patch(drillId, { thesis, status: 'active', revision, updatedAt: Date.now() })
  await recordCommand(ctx, { owner, accountId: account._id, drillId, commandId, kind: 'thesis', revision })
  return { revision }
} })

export const step = mutation({ args: { drillId: v.id('blindReplayDrills'), expectedRevision: v.number(), commandId: commandIdValidator }, handler: async (ctx, { drillId, expectedRevision, commandId }) => {
  const owner = await requireOwner(ctx)
  requireCommandId(commandId)
  const { drill, account, candleData } = await ownedDrill(ctx, drillId, owner)
  const duplicate = await commandAlreadyApplied(ctx, owner, drillId, commandId, 'step')
  if (duplicate) return { revision: duplicate.resultRevision }
  assertRevision(drill, expectedRevision)
  if (drill.status !== 'active' || drill.cursor >= candleData.candles.length - 1) throw new Error('There is no later candle to reveal.')
  const revision = drill.revision + 1
  await ctx.db.patch(drillId, { cursor: drill.cursor + 1, revision, updatedAt: Date.now() })
  await recordCommand(ctx, { owner, accountId: account._id, drillId, commandId, kind: 'step', revision })
  return { revision }
} })

export const enter = mutation({ args: { drillId: v.id('blindReplayDrills'), expectedRevision: v.number(), commandId: commandIdValidator, side: sideValidator, lots: v.number() }, handler: async (ctx, { drillId, expectedRevision, commandId, side, lots }) => {
  const owner = await requireOwner(ctx)
  requireCommandId(commandId)
  const { drill, account, candleData } = await ownedDrill(ctx, drillId, owner)
  const duplicate = await commandAlreadyApplied(ctx, owner, drillId, commandId, 'entry')
  if (duplicate) return { revision: duplicate.resultRevision }
  assertRevision(drill, expectedRevision)
  if (drill.status !== 'active' || !drill.thesis || drill.cursor >= candleData.candles.length - 1) throw new Error('Practice entries are available after the thesis is committed and before the final candle.')
  if (candleData.candles[drill.cursor].time <= drill.cutoffTime) throw new Error('Reveal at least one candle after the cutoff before placing a practice entry.')
  if (drill.positions.length >= 20 || drill.fills.length >= 200) throw new Error('This drill has reached its practice position limit.')
  const opened = openBlindReplayPosition(side, lots, asCandle(candleData.candles[drill.cursor]), commandId)
  const revision = drill.revision + 1
  await ctx.db.patch(drillId, { positions: [...drill.positions, opened.position], fills: [...drill.fills, opened.fill], revision, updatedAt: Date.now() })
  await recordCommand(ctx, { owner, accountId: account._id, drillId, commandId, kind: 'entry', revision })
  return { revision }
} })

export const exit = mutation({ args: { drillId: v.id('blindReplayDrills'), expectedRevision: v.number(), commandId: commandIdValidator, positionId: v.string(), lots: v.number(), commission: v.number() }, handler: async (ctx, { drillId, expectedRevision, commandId, positionId, lots, commission }) => {
  const owner = await requireOwner(ctx)
  requireCommandId(commandId)
  const { drill, account, candleData } = await ownedDrill(ctx, drillId, owner)
  const duplicate = await commandAlreadyApplied(ctx, owner, drillId, commandId, 'exit')
  if (duplicate) return { revision: duplicate.resultRevision }
  assertRevision(drill, expectedRevision)
  if (drill.status !== 'active') throw new Error('This drill is no longer active.')
  if (drill.fills.length >= 200 || drill.closedTrades.length >= 100) throw new Error('This drill has reached its practice fill limit.')
  const position = drill.positions.find((item) => item.id === positionId)
  if (!position) throw new Error('That practice position is not open.')
  const current = asCandle(candleData.candles[drill.cursor])
  const entryTimestamp = `${position.entryDate}T${position.entryTime}:00`
  if (Date.parse(`${current.time}Z`) <= Date.parse(`${entryTimestamp}Z`)) throw new Error('Advance at least one minute before closing. One-minute replay cannot represent an intraminute close.')
  const closed = closeBlindReplayPosition(position, drill.pair, current, lots, commission, commandId)
  const positions = drill.positions.filter((item) => item.id !== positionId)
  if (closed.position) positions.push(closed.position)
  const revision = drill.revision + 1
  await ctx.db.patch(drillId, { positions, fills: [...drill.fills, closed.fill], closedTrades: [...drill.closedTrades, closed.trade], revision, updatedAt: Date.now() })
  await recordCommand(ctx, { owner, accountId: account._id, drillId, commandId, kind: 'exit', revision })
  return { revision }
} })

export const finish = mutation({ args: { drillId: v.id('blindReplayDrills'), expectedRevision: v.number(), commandId: commandIdValidator, reflection: v.string() }, handler: async (ctx, { drillId, expectedRevision, commandId, reflection }) => {
  const owner = await requireOwner(ctx)
  requireCommandId(commandId)
  const { drill, account, candleData } = await ownedDrill(ctx, drillId, owner)
  const duplicate = await commandAlreadyApplied(ctx, owner, drillId, commandId, 'finish')
  if (duplicate) return { revision: duplicate.resultRevision }
  assertRevision(drill, expectedRevision)
  if (drill.status !== 'active' || drill.cursor !== candleData.candles.length - 1 || drill.positions.length) throw new Error('Reach the end of the drill and close all simulated positions before finishing.')
  if (reflection.trim().length < 5 || reflection.length > 2000) throw new Error('Write a short reflection before saving this practice drill.')
  const now = Date.now()
  const revision = drill.revision + 1
  await ctx.db.patch(drillId, { status: 'completed', reflection: reflection.trim(), completedAt: now, revision, updatedAt: now })
  await recordCommand(ctx, { owner, accountId: account._id, drillId, commandId, kind: 'finish', revision })
  return { revision }
} })
