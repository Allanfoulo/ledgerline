import { v } from 'convex/values'
import { mutation, query } from './_generated/server'
import { validateTrade } from '../src/domain/trade'
import { candleSnapshotRevision, validateBacktestArchive } from '../src/domain/backtestArchive'
import { belongsTo, requireOwner } from './identity'

const pair = v.union(v.literal('EUR/USD'), v.literal('GBP/USD'), v.literal('AUD/USD'), v.literal('XAU/USD'))
const trade = v.object({ date: v.string(), pair, side: v.union(v.literal('Long'), v.literal('Short')), lots: v.number(), entry: v.number(), exit: v.number(), entryTime: v.string(), exitTime: v.string(), commission: v.number(), swap: v.number(), setup: v.string() })
const candle = v.object({ time: v.string(), open: v.number(), high: v.number(), low: v.number(), close: v.number() })
const archiveInput = v.object({ interval: v.union(v.literal(1), v.literal(5), v.literal(15), v.literal(60)), candles: v.array(candle), drawingsJson: v.string(), drawingCount: v.number(), libraryVersion: v.string(), candleSource: v.literal('twelve-data'), candleSourceRevision: v.string(), anchorSemantics: v.literal('utc-time-price'), planVersionId: v.optional(v.id('executionPlanVersions')) })
export const list = query({ args: { accountId: v.id('tradingAccounts') }, handler: async (ctx, { accountId }) => {
  const user = await requireOwner(ctx)
  const account = await ctx.db.get(accountId); if (!account || !belongsTo(account.owner, user)) throw new Error('Account not found')
  return (await ctx.db.query('backtestSessions').withIndex('by_owner_account', (q) => q.eq('owner', account.owner).eq('accountId', accountId)).order('desc').take(30)).map(({ _id, date, pair: symbol, startTime, endTime, trades, chartArchiveId }) => ({ id: _id, date, pair: symbol, startTime, endTime, trades, hasChartArchive: !!chartArchiveId }))
} })
export const archive = query({ args: { sessionId: v.id('backtestSessions') }, handler: async (ctx, { sessionId }) => {
  const user = await requireOwner(ctx)
  const session = await ctx.db.get(sessionId)
  const account = session && await ctx.db.get(session.accountId)
  if (!session || !account || !belongsTo(session.owner, user) || !belongsTo(account.owner, user)) throw new Error('Saved replay session not found')
  if (!session.chartArchiveId) return null
  const stored = await ctx.db.get(session.chartArchiveId)
  if (!stored || stored.sessionId !== session._id || stored.accountId !== session.accountId || !belongsTo(stored.owner, user)) return null
  return { id: String(stored._id), sessionId: String(stored.sessionId), schemaVersion: stored.schemaVersion, pair: stored.pair, date: stored.date, startTime: stored.startTime, endTime: stored.endTime, interval: stored.interval, candles: stored.candles, drawingsJson: stored.drawingsJson, drawingCount: stored.drawingCount, libraryVersion: stored.libraryVersion, candleSource: stored.candleSource, candleSourceRevision: stored.candleSourceRevision, anchorSemantics: stored.anchorSemantics, planVersionId: stored.planVersionId ? String(stored.planVersionId) : undefined, planTitle: stored.planTitle, planVersion: stored.planVersion, createdAt: stored.createdAt }
} })
export const save = mutation({ args: { accountId: v.id('tradingAccounts'), sessionKey: v.string(), date: v.string(), pair, startTime: v.string(), endTime: v.string(), trades: v.array(trade), archive: v.optional(archiveInput) }, handler: async (ctx, args) => {
  const user = await requireOwner(ctx)
  const account = await ctx.db.get(args.accountId); if (!account || !belongsTo(account.owner, user)) throw new Error('Account not found')
  if (!/^[0-9a-f-]{36}$/i.test(args.sessionKey) || (!args.trades.length && !args.archive) || args.trades.length > 100 || !/^\d{4}-\d{2}-\d{2}$/.test(args.date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(args.startTime) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(args.endTime) || args.endTime <= args.startTime) throw new Error('Invalid session')
  for (const item of args.trades) if (item.date !== args.date || item.pair !== args.pair || item.entryTime < args.startTime || item.exitTime > args.endTime || validateTrade(item).length) throw new Error('Invalid simulated trade')
  if (args.archive) {
    const errors = validateBacktestArchive(args.archive, args, args.trades)
    if (errors.length) throw new Error(errors[0])
  }
  const { archive: archiveData, ...sessionData } = args
  const old = (await ctx.db.query('backtestSessions').withIndex('by_owner_account', (q) => q.eq('owner', account.owner).eq('accountId', args.accountId)).collect()).find((session) => session.sessionKey === args.sessionKey)
  const sameTrades = (old?.trades.length ?? 0) === args.trades.length && (old?.trades ?? []).every((saved, index) => {
    const incoming = args.trades[index]
    return saved.date === incoming.date && saved.pair === incoming.pair && saved.side === incoming.side && saved.lots === incoming.lots && saved.entry === incoming.entry && saved.exit === incoming.exit && saved.entryTime === incoming.entryTime && saved.exitTime === incoming.exitTime && saved.commission === incoming.commission && saved.swap === incoming.swap && saved.setup === incoming.setup
  })
  if (old && (old.date !== args.date || old.pair !== args.pair || old.startTime !== args.startTime || old.endTime !== args.endTime || !sameTrades)) throw new Error('This session key is already bound to different replay data')
  if (old && archiveData && !old.chartArchiveId) throw new Error('This replay session was already saved without a chart archive. Start a new session to save annotations.')
  const sessionId = old?._id ?? await ctx.db.insert('backtestSessions', { owner: account.owner, ...sessionData })
  if (!archiveData || old?.chartArchiveId) return sessionId
  let planTitle: string | undefined
  let planVersion: number | undefined
  if (archiveData.planVersionId) {
    const selectedVersion = await ctx.db.get(archiveData.planVersionId)
    const plan = selectedVersion && await ctx.db.get(selectedVersion.planId)
    if (!selectedVersion || !plan || selectedVersion.planId !== plan._id || selectedVersion.accountId !== account._id || plan.accountId !== account._id || !belongsTo(selectedVersion.owner, user) || !belongsTo(plan.owner, user)) throw new Error('The selected committed plan version is unavailable for this account.')
    planTitle = selectedVersion.content.title
    planVersion = selectedVersion.version
  }
  if (archiveData.candleSourceRevision !== candleSnapshotRevision(archiveData.candles)) throw new Error('The archived candle fingerprint does not match its price data.')
  const archiveId = await ctx.db.insert('backtestChartArchives', { owner: account.owner, accountId: account._id, sessionId, schemaVersion: 1, pair: args.pair, date: args.date, startTime: args.startTime, endTime: args.endTime, interval: archiveData.interval, candles: archiveData.candles, drawingsJson: archiveData.drawingsJson, drawingCount: archiveData.drawingCount, libraryVersion: archiveData.libraryVersion, candleSource: archiveData.candleSource, candleSourceRevision: archiveData.candleSourceRevision, anchorSemantics: archiveData.anchorSemantics, planVersionId: archiveData.planVersionId, planTitle, planVersion, createdAt: Date.now() })
  await ctx.db.patch(sessionId, { chartArchiveId: archiveId })
  return sessionId
} })
