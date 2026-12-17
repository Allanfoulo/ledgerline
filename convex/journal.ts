import { v } from 'convex/values'
import { mutation, query } from './_generated/server'
import { tradeFingerprint, validateTrade, type TradeInput } from '../src/domain/trade'
import { fillAction, positionLifecycle, validatePositionFill, validatePositionStart, type PositionFill } from '../src/domain/position'
import { belongsTo, requireOwner } from './identity'

const trade = v.object({ date: v.string(), exitDate: v.optional(v.string()), pair: v.union(v.literal('EUR/USD'), v.literal('GBP/USD'), v.literal('AUD/USD'), v.literal('XAU/USD')), side: v.union(v.literal('Long'), v.literal('Short')), lots: v.number(), entry: v.number(), exit: v.number(), entryTime: v.string(), exitTime: v.string(), commission: v.number(), swap: v.number(), setup: v.string() })

export const accounts = query({ args: {}, handler: async (ctx) => {
  const user = await requireOwner(ctx)
  return (await ctx.db.query('tradingAccounts').withIndex('by_owner', (q) => q.gte('owner', user).lt('owner', `${user}}`)).collect()).filter((account) => belongsTo(account.owner, user)).map(({ _id, name, currency }) => ({ id: _id, name, currency }))
} })
export const createAccount = mutation({ args: { name: v.string() }, handler: async (ctx, { name }) => {
  const user = await requireOwner(ctx)
  const clean = name.trim()
  if (!clean || clean.length > 80) throw new Error('Account name must be 1–80 characters')
  return ctx.db.insert('tradingAccounts', { owner: user, name: clean, currency: 'USD' })
} })
export const list = query({ args: { accountId: v.id('tradingAccounts') }, handler: async (ctx, { accountId }) => {
  const user = await requireOwner(ctx)
  const account = await ctx.db.get(accountId)
  if (!account || !belongsTo(account.owner, user)) throw new Error('Account not found')
  const trades = await ctx.db.query('journalTrades').withIndex('by_owner_account', (q) => q.eq('owner', account.owner).eq('accountId', accountId)).collect()
  return Promise.all(trades.filter((trade) => trade.state !== 'open' && trade.exit !== undefined && trade.exitTime !== undefined).map(async ({ _id, date, exitDate, brokerSymbol, manualCreationToken, pair, side, lots, entry, exit, entryTime, exitTime, commission, swap, setup }) => {
    const fills = await ctx.db.query('tradeExecutions').withIndex('by_owner_trade', (q) => q.eq('owner', account.owner).eq('tradeId', _id)).collect()
    return { id: _id, date, ...(exitDate ? { exitDate } : {}), ...(brokerSymbol ? { brokerSymbol } : {}), manualPosition: !!manualCreationToken, pair, side, lots, entry, exit: exit!, entryTime, exitTime: exitTime!, commission, swap, setup, executions: fills.map(({ date: fillDate, time, action, price, lots: size }) => ({ ...(fillDate ? { date: fillDate } : {}), time, action, price, lots: size })) }
  }))
} })
export const save = mutation({ args: { accountId: v.id('tradingAccounts'), trades: v.array(trade), allowDuplicates: v.optional(v.boolean()) }, handler: async (ctx, { accountId, trades, allowDuplicates }) => {
  const user = await requireOwner(ctx)
  const account = await ctx.db.get(accountId)
  if (!account || !belongsTo(account.owner, user)) throw new Error('Account not found')
  if (!trades.length || trades.length > 100) throw new Error('Submit 1–100 trades at a time')
  for (const item of trades) { const errors = validateTrade(item); if (errors.length) throw new Error(errors.join(' ')) }
  const existing = await ctx.db.query('journalTrades').withIndex('by_owner_account', (q) => q.eq('owner', account.owner).eq('accountId', accountId)).collect()
  const known = new Set(existing.map((item) => item.fingerprint))
  let inserted = 0; let duplicates = 0
  for (const item of trades) {
    const fingerprint = tradeFingerprint(item)
    if (known.has(fingerprint) && allowDuplicates !== true) { duplicates++; continue }
    const tradeId = await ctx.db.insert('journalTrades', { owner: account.owner, accountId, fingerprint, ...item })
    await ctx.db.insert('tradeExecutions', { owner: account.owner, accountId, tradeId, date: item.date, time: item.entryTime, action: item.side === 'Long' ? 'Buy' : 'Sell', price: item.entry, lots: item.lots })
    await ctx.db.insert('tradeExecutions', { owner: account.owner, accountId, tradeId, date: item.exitDate ?? item.date, time: item.exitTime, action: item.side === 'Long' ? 'Sell' : 'Buy', price: item.exit, lots: item.lots })
    known.add(fingerprint); inserted++
  }
  return { inserted, duplicates }
} })

export const openPositions = query({ args: { accountId: v.id('tradingAccounts') }, handler: async (ctx, { accountId }) => {
  const owner = await requireOwner(ctx)
  const account = await ctx.db.get(accountId)
  if (!account || !belongsTo(account.owner, owner)) throw new Error('Account not found')
  const rows = await ctx.db.query('journalTrades').withIndex('by_owner_account', (q) => q.eq('owner', account.owner).eq('accountId', accountId)).collect()
  const positions = []
  for (const row of rows) {
    if (!belongsTo(row.owner, owner) || row.state !== 'open') continue
    const [storedFills, version] = await Promise.all([
      ctx.db.query('tradeExecutions').withIndex('by_owner_trade', (q) => q.eq('owner', row.owner).eq('tradeId', row._id)).collect(),
      row.planVersionId ? ctx.db.get(row.planVersionId) : null,
    ])
    const fills = storedFills.map((fill, index) => ({ date: fill.date ?? row.date, time: fill.time, action: fill.action, price: fill.price, lots: fill.lots, sequence: fill.sequence ?? index + 1 }))
      .sort((a, b) => `${a.date}T${a.time}`.localeCompare(`${b.date}T${b.time}`) || a.sequence - b.sequence)
    const plan = version && belongsTo(version.owner, owner) ? await ctx.db.get(version.planId) : null
    const lifecycle = positionLifecycle(fills as PositionFill[], row.side)
    positions.push({ id: row._id, accountId, date: row.date, pair: row.pair, side: row.side, lots: row.lots, entry: row.entry, commission: row.commission, swap: row.swap, setup: row.setup, planVersionId: version && belongsTo(version.owner, owner) ? version._id : undefined, planTitle: plan && belongsTo(plan.owner, owner) ? plan.title : undefined, planVersion: version && belongsTo(version.owner, owner) ? version.version : undefined, openedLots: lifecycle.openedLots, exitedLots: lifecycle.exitedLots, openLots: lifecycle.openLots, fills })
  }
  return positions.sort((a, b) => b.date.localeCompare(a.date))
} })

export const openPosition = mutation({ args: {
  accountId: v.id('tradingAccounts'), pair: v.union(v.literal('EUR/USD'), v.literal('GBP/USD'), v.literal('AUD/USD'), v.literal('XAU/USD')),
  side: v.union(v.literal('Long'), v.literal('Short')), fill: v.object({ date: v.string(), time: v.string(), price: v.number(), lots: v.number() }),
  setup: v.string(), commission: v.number(), swap: v.number(), planVersionId: v.optional(v.id('executionPlanVersions')), creationToken: v.string(),
}, handler: async (ctx, input) => {
  const owner = await requireOwner(ctx)
  const account = await ctx.db.get(input.accountId)
  if (!account || !belongsTo(account.owner, owner)) throw new Error('Account not found')
  if (!input.creationToken || input.creationToken.length > 100) throw new Error('Invalid position request token.')
  const errors = validatePositionStart({ pair: input.pair, side: input.side, fill: input.fill, setup: input.setup })
  if (errors.length) throw new Error(errors.join(' '))
  if (!Number.isFinite(input.commission) || input.commission < 0 || input.commission > 1_000_000 || !Number.isFinite(input.swap) || Math.abs(input.swap) > 1_000_000) throw new Error('Enter valid commission and swap amounts in USD.')
  const prior = await ctx.db.query('journalTrades').withIndex('by_owner_manual_token', (q) => q.eq('owner', owner).eq('manualCreationToken', input.creationToken)).first()
  if (prior) {
    if (prior.accountId !== input.accountId || prior.pair !== input.pair || prior.side !== input.side || prior.date !== input.fill.date || prior.entryTime !== input.fill.time || prior.entry !== input.fill.price || prior.lots !== input.fill.lots) throw new Error('This request token was already used for different position details.')
    return { tradeId: prior._id, duplicate: true }
  }
  if (input.planVersionId) {
    const version = await ctx.db.get(input.planVersionId)
    const plan = version && await ctx.db.get(version.planId)
    if (!version || !plan || plan.status !== 'committed' || !belongsTo(version.owner, owner) || !belongsTo(plan.owner, owner) || version.planId !== plan._id || version.accountId !== input.accountId || plan.accountId !== input.accountId) throw new Error('Choose a committed plan version linked to this account.')
  }
  const tradeId = await ctx.db.insert('journalTrades', { owner, accountId: input.accountId, manualCreationToken: input.creationToken, state: 'open', planVersionId: input.planVersionId, date: input.fill.date, pair: input.pair, side: input.side, lots: input.fill.lots, entry: input.fill.price, entryTime: input.fill.time, commission: input.commission, swap: input.swap, setup: input.setup.trim().slice(0, 120) })
  await ctx.db.insert('tradeExecutions', { owner, accountId: input.accountId, tradeId, date: input.fill.date, time: input.fill.time, action: fillAction(input.side, 'entry'), price: input.fill.price, lots: input.fill.lots, sequence: 1, idempotencyKey: input.creationToken })
  return { tradeId, duplicate: false }
} })

export const addPositionFill = mutation({ args: {
  tradeId: v.id('journalTrades'), kind: v.union(v.literal('entry'), v.literal('exit')),
  fill: v.object({ date: v.string(), time: v.string(), price: v.number(), lots: v.number() }), idempotencyKey: v.string(),
}, handler: async (ctx, { tradeId, kind, fill, idempotencyKey }) => {
  const owner = await requireOwner(ctx)
  const trade = await ctx.db.get(tradeId)
  if (!trade || !belongsTo(trade.owner, owner) || !trade.manualCreationToken) throw new Error('Position not found')
  if (!idempotencyKey || idempotencyKey.length > 100) throw new Error('Invalid fill request token.')
  const duplicate = await ctx.db.query('tradeExecutions').withIndex('by_owner_idempotency', (q) => q.eq('owner', owner).eq('idempotencyKey', idempotencyKey)).first()
  if (duplicate) {
    if (duplicate.tradeId !== tradeId) throw new Error('This fill request token was already used for another position.')
    return { closed: trade.state === 'closed', duplicate: true }
  }
  if (trade.state !== 'open') throw new Error('This position is already closed.')
  const account = await ctx.db.get(trade.accountId)
  if (!account || !belongsTo(account.owner, owner)) throw new Error('Account not found')
  const stored = await ctx.db.query('tradeExecutions').withIndex('by_owner_trade', (q) => q.eq('owner', owner).eq('tradeId', tradeId)).collect()
  const existingFills = stored.map((row, index) => ({ date: row.date ?? trade.date, time: row.time, action: row.action, price: row.price, lots: row.lots, sequence: row.sequence ?? index + 1 }))
    .sort((a, b) => `${a.date}T${a.time}`.localeCompare(`${b.date}T${b.time}`) || a.sequence - b.sequence) as PositionFill[]
  const errors = validatePositionFill(existingFills, trade.side, kind, fill)
  if (errors.length) throw new Error(errors.join(' '))
  const sequence = Math.max(0, ...existingFills.map((row) => row.sequence)) + 1
  await ctx.db.insert('tradeExecutions', { owner, accountId: trade.accountId, tradeId, date: fill.date, time: fill.time, action: fillAction(trade.side, kind), price: fill.price, lots: fill.lots, sequence, idempotencyKey })
  const allFills = [...existingFills, { ...fill, action: fillAction(trade.side, kind), sequence }]
  const lifecycle = positionLifecycle(allFills, trade.side)
  const entries = allFills.filter((row) => row.action === fillAction(trade.side, 'entry'))
  const exits = allFills.filter((row) => row.action === fillAction(trade.side, 'exit'))
  const firstEntry = entries[0]!
  const lastExit = exits.at(-1)
  const patchFields = {
    date: firstEntry.date, entryTime: firstEntry.time, lots: lifecycle.openedLots, entry: lifecycle.averageEntry,
    ...(lastExit ? { exitDate: lastExit.date, exitTime: lastExit.time, exit: lifecycle.averageExit } : {}),
    ...(lifecycle.closed ? { state: 'closed' as const } : {}),
  }
  await ctx.db.patch(tradeId, patchFields)
  if (lifecycle.closed && lifecycle.averageExit !== undefined && lastExit) {
    const closedTrade: TradeInput = { date: firstEntry.date, ...(lastExit.date !== firstEntry.date ? { exitDate: lastExit.date } : {}), pair: trade.pair, side: trade.side, lots: lifecycle.openedLots, entry: lifecycle.averageEntry, exit: lifecycle.averageExit, entryTime: firstEntry.time, exitTime: lastExit.time, commission: trade.commission, swap: trade.swap, setup: trade.setup }
    await ctx.db.patch(tradeId, { fingerprint: tradeFingerprint(closedTrade) })
  }
  return { closed: lifecycle.closed, duplicate: false }
} })

export const updatePositionCosts = mutation({ args: { tradeId: v.id('journalTrades'), commission: v.number(), swap: v.number() }, handler: async (ctx, { tradeId, commission, swap }) => {
  const owner = await requireOwner(ctx)
  const trade = await ctx.db.get(tradeId)
  if (!trade || !belongsTo(trade.owner, owner) || !trade.manualCreationToken) throw new Error('Manual position not found')
  const account = await ctx.db.get(trade.accountId)
  if (!account || !belongsTo(account.owner, owner)) throw new Error('Account not found')
  if (!Number.isFinite(commission) || commission < 0 || commission > 1_000_000 || !Number.isFinite(swap) || Math.abs(swap) > 1_000_000) throw new Error('Enter valid commission and swap amounts in USD.')
  await ctx.db.patch(tradeId, { commission, swap })
} })


// Prints are visible only within the authenticated owner's selected account.
export const listPrints = query({ args: { accountId: v.id('tradingAccounts') }, handler: async (ctx, { accountId }) => {
  const user = await requireOwner(ctx)
  const account = await ctx.db.get(accountId)
  if (!account || !belongsTo(account.owner, user)) throw new Error('Account not found')
  const prints = await ctx.db.query('tradePrints').withIndex('by_owner_account', (q) => q.eq('owner', account.owner).eq('accountId', accountId)).collect()
  return prints.map(({ tradeId, status, origin, timePrecision, capturedAt, sourceRetrievedAt, coverage, imageStorageId, imageObjectKey }) => ({ tradeId, status, origin, timePrecision, capturedAt, sourceRetrievedAt, coverage, imageAvailable: !!(imageStorageId || imageObjectKey) }))
} })

// Explicit, resumable pages only; old manual/CSV rows have no trustworthy MT5 source key.
export const backfillPrints = mutation({ args: { accountId: v.id('tradingAccounts'), cursor: v.union(v.string(), v.null()) }, handler: async (ctx, { accountId, cursor }) => {
  const user = await requireOwner(ctx)
  const account = await ctx.db.get(accountId)
  if (!account || !belongsTo(account.owner, user)) throw new Error('Account not found')
  const page = await ctx.db.query('journalTrades').withIndex('by_owner_account', (q) => q.eq('owner', account.owner).eq('accountId', accountId)).paginate({ cursor, numItems: 100 })
  let created = 0
  for (const trade of page.page) {
    if (!trade.sourceKey || !/^mt5:[0-9a-f]{64}$/.test(trade.sourceKey)) continue
    const existing = await ctx.db.query('tradePrints').withIndex('by_trade', (q) => q.eq('tradeId', trade._id)).unique()
    const createdAt = Date.now()
    const printId = existing?._id ?? await ctx.db.insert('tradePrints', { owner: account.owner, accountId, tradeId: trade._id, origin: 'mt5', timePrecision: 'minute', status: 'pending_chart', createdAt, schemaVersion: 1 })
    if (!existing) created++
    const job = await ctx.db.query('printJobs').withIndex('by_print', (q) => q.eq('printId', printId)).unique()
    if (!job) await ctx.db.insert('printJobs', { owner: account.owner, accountId, tradeId: trade._id, printId, status: 'queued', attempts: 0, createdAt, schemaVersion: 1 })
  }
  return { created, isDone: page.isDone, continueCursor: page.continueCursor }
} })
