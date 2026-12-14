import { v } from 'convex/values'
import type { FieldTypeFromFieldPath, GenericDocument, IndexRangeBuilder } from 'convex/server'
import { action, internalAction, internalMutation, internalQuery, mutation, query } from './_generated/server'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { belongsTo, requireOwner } from './identity'
import { decryptKey } from './providerKeys'
import { analyzePostTradeChart, ChartAnalysisProviderError } from './chartAnalysisProviders'
import { chartAnalysisProvider, parseChartAnalysisUsage, supportsChartAnalysisProvider } from '../src/domain/chartAnalysis'
import { confirmScreenshotTrade as buildConfirmedScreenshotTrade, parsePostTradeAnalysis, type PostTradeAnalysis, type ScreenshotTradeDraft, type SourceExecutionFill } from '../src/domain/postTradeReview'
import { tradeFingerprint } from '../src/domain/trade'
import { fillAction } from '../src/domain/position'
import { analysisUsage, postTradeAnalysis as postTradeAnalysisValidator, screenshotDraft } from './postTradeValidators'
import { deletePrivateImage, getPrivateImage, newImageObjectKeys, putPrivateImage, signImageUpload } from './r2Storage'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_PREVIEW_BYTES = 450_000
const UPLOAD_RESERVATION_MS = 60 * 60 * 1000
const UPLOAD_STAGING_CLEANUP_MS = 10 * 60 * 1000
const ownerRange = (owner: string) => <Document extends GenericDocument & { owner: string }, IndexFields extends ['owner', ...string[]]>(q: IndexRangeBuilder<Document, IndexFields>) => q.gte('owner', owner as FieldTypeFromFieldPath<Document, IndexFields[0]>).lt('owner', `${owner}}` as FieldTypeFromFieldPath<Document, IndexFields[0]>)

type IntakeId = Id<'postTradeIntakes'>
type ImageId = Id<'postTradeImages'>
type PrintId = Id<'tradePrints'>
type StrategyVersionId = Id<'strategyVersions'>
type IntakeDoc = Doc<'postTradeIntakes'>

const draftArgument = screenshotDraft
async function ownedIntake(ctx: any, intakeId: IntakeId, owner: string) {
  const intake = await ctx.db.get(intakeId)
  const account = intake && await ctx.db.get(intake.accountId)
  if (!intake || !account || !belongsTo(intake.owner, owner) || !belongsTo(account.owner, owner)) throw new Error('Post-trade review not found')
  if (intake.source === 'mt5') {
    const print = intake.printId ? await ctx.db.get(intake.printId) : null
    const trade = intake.tradeId ? await ctx.db.get(intake.tradeId) : null
    if (!print || !trade || print.origin !== 'mt5' || print.tradeId !== trade._id || trade.accountId !== account._id || print.accountId !== account._id || !belongsTo(print.owner, owner) || !belongsTo(trade.owner, owner)) throw new Error('MT5 Trade Print not found')
  } else if (intake.confirmedTradeId || intake.tradeId || intake.printId) {
    const print = intake.printId ? await ctx.db.get(intake.printId) : null
    const trade = intake.confirmedTradeId ? await ctx.db.get(intake.confirmedTradeId) : null
    if (!print || !trade || intake.tradeId !== trade._id || print.origin !== 'screenshot' || print.tradeId !== trade._id || print.accountId !== account._id || trade.accountId !== account._id || !belongsTo(print.owner, owner) || !belongsTo(trade.owner, owner)) throw new Error('Screenshot trade record not found')
  }
  return { intake: intake as IntakeDoc, account }
}

async function sourceExecutionForIntake(ctx: any, intake: IntakeDoc, owner: string) {
  if (intake.source !== 'mt5' || !intake.tradeId) return undefined
  const trade = await ctx.db.get(intake.tradeId)
  if (!trade || !belongsTo(trade.owner, owner)) throw new Error('Closed MT5 execution not found')
  const stored = await ctx.db.query('tradeExecutions').withIndex('by_owner_trade', (q: any) => q.eq('owner', owner).eq('tradeId', trade._id)).collect()
  const fills: SourceExecutionFill[] = stored.filter((row: any) => belongsTo(row.owner, owner)).sort((a: any, b: any) => (a.sequence ?? 0) - (b.sequence ?? 0) || `${a.date ?? trade.date}T${a.time}`.localeCompare(`${b.date ?? trade.date}T${b.time}`)).map((row: any) => ({ action: row.action, date: row.date ?? trade.date, time: row.time, price: row.price }))
  return { side: trade.side as 'Long' | 'Short', fills: fills.length ? fills : [
    { action: trade.side === 'Long' ? 'Buy' as const : 'Sell' as const, date: trade.date, time: trade.entryTime, price: trade.entry },
    { action: trade.side === 'Long' ? 'Sell' as const : 'Buy' as const, date: trade.exitDate ?? trade.date, time: trade.exitTime, price: trade.exit },
  ] }
}

function validateSourceMarkerRoles(analysis: PostTradeAnalysis, source?: { side: 'Long' | 'Short'; fills: SourceExecutionFill[] }) {
  if (!source) return
  const entryAction = fillAction(source.side, 'entry')
  for (const marker of analysis.markers) {
    if (marker.sourceFillIndex === undefined) continue
    const fill = source.fills[marker.sourceFillIndex]
    const expectedKind = fill?.action === entryAction ? 'entry' : 'exit'
    if (!fill || marker.kind !== expectedKind) throw new Error('A reviewed marker does not match its MT5 entry or exit fill. Adjust the marker kind and save again.')
  }
}

async function appendVersion(ctx: any, intake: IntakeDoc, values: { status: IntakeDoc['status']; draft?: ScreenshotTradeDraft; analysisRunId?: Id<'postTradeAnalysisRuns'>; reviewedAnnotations?: PostTradeAnalysis }) {
  const versions = await ctx.db.query('postTradeReviewVersions').withIndex('by_intake', (q: any) => q.eq('intakeId', intake._id)).collect()
  const latest = versions.filter((row: any) => belongsTo(row.owner, intake.owner)).sort((a: any, b: any) => b.version - a.version)[0]
  return await ctx.db.insert('postTradeReviewVersions', {
    owner: intake.owner,
    intakeId: intake._id,
    version: (latest?.version ?? 0) + 1,
    status: values.status,
    strategyVersionId: intake.strategyVersionId,
    draft: values.draft,
    analysisRunId: values.analysisRunId,
    reviewedAnnotations: values.reviewedAnnotations,
    createdAt: Date.now(),
    previousVersionId: latest?._id,
  })
}

async function derivePlanStrategy(ctx: any, printId: PrintId, owner: string): Promise<StrategyVersionId | undefined> {
  const decisions = await ctx.db.query('printPlanDecisions').withIndex('by_owner_print', (q: any) => q.eq('owner', owner).eq('printId', printId)).collect()
  const decision = decisions.filter((row: any) => belongsTo(row.owner, owner)).sort((a: any, b: any) => b.version - a.version)[0]
  if (decision?.decision !== 'linked' || !decision.planVersionId) return undefined
  const selections = await ctx.db.query('planVersionStrategies').withIndex('by_plan_version', (q: any) => q.eq('planVersionId', decision.planVersionId)).collect()
  const selection = selections.find((row: any) => row.planId === decision.planId && row.planVersionId === decision.planVersionId && belongsTo(row.owner, owner))
  const strategyVersion = selection && await ctx.db.get(selection.strategyVersionId)
  const strategy = strategyVersion && await ctx.db.get(strategyVersion.strategyId)
  return strategyVersion && strategy && belongsTo(strategyVersion.owner, owner) && belongsTo(strategy.owner, owner) ? strategyVersion._id : undefined
}

export const strategyChoices = query({ args: {}, handler: async (ctx) => {
  const owner = await requireOwner(ctx)
  const versions = await ctx.db.query('strategyVersions').withIndex('by_owner', ownerRange(owner)).collect()
  const safeVersions = versions.filter((version) => belongsTo(version.owner, owner))
  return safeVersions.sort((a, b) => a.name.localeCompare(b.name) || b.version - a.version).map(({ _id, name, version, description, rules, signals }) => ({ id: _id, name, version, description, rules, signals }))
} })

export const mt5Trades = query({ args: { accountId: v.id('tradingAccounts') }, handler: async (ctx, { accountId }) => {
  const owner = await requireOwner(ctx)
  const account = await ctx.db.get(accountId)
  if (!account || !belongsTo(account.owner, owner)) throw new Error('Account not found')
  const prints = await ctx.db.query('tradePrints').withIndex('by_owner_account', (q) => q.eq('owner', account.owner).eq('accountId', accountId)).collect()
  const results = []
  for (const print of prints.filter((row) => row.origin === 'mt5' && belongsTo(row.owner, owner)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 100)) {
    const trade = await ctx.db.get(print.tradeId)
    if (!trade || trade.state === 'open' || trade.exit === undefined || !trade.exitTime || trade.accountId !== accountId || !belongsTo(trade.owner, owner)) continue
    const intakes = await ctx.db.query('postTradeIntakes').withIndex('by_print', (q) => q.eq('printId', print._id)).collect()
    const activeIntake = intakes.filter((row) => belongsTo(row.owner, owner) && row.status !== 'dismissed').sort((a, b) => b.updatedAt - a.updatedAt)[0]
    results.push({ printId: print._id, tradeId: trade._id, date: trade.date, exitDate: trade.exitDate, pair: trade.pair, side: trade.side, lots: trade.lots, entry: trade.entry, exit: trade.exit, entryTime: trade.entryTime, exitTime: trade.exitTime, status: print.status, intakeId: activeIntake?._id, intakeStatus: activeIntake?.status, createdAt: print.createdAt })
  }
  return results
} })

export const screenshotDrafts = query({ args: { accountId: v.id('tradingAccounts') }, handler: async (ctx, { accountId }) => {
  const owner = await requireOwner(ctx)
  const account = await ctx.db.get(accountId)
  if (!account || !belongsTo(account.owner, owner)) throw new Error('Account not found')
  const rows = await ctx.db.query('postTradeIntakes').withIndex('by_owner_account', (q) => q.eq('owner', account.owner).eq('accountId', accountId)).collect()
  return rows.filter((row) => row.source === 'screenshot' && row.status !== 'confirmed' && row.status !== 'dismissed' && belongsTo(row.owner, owner)).sort((a, b) => b.updatedAt - a.updatedAt).map((row) => ({ id: row._id, status: row.status, revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt, imageAttached: !!row.imageId, pair: row.draft?.pair, side: row.draft?.side }))
} })

export const createMt5Intake = mutation({ args: { printId: v.id('tradePrints') }, handler: async (ctx, { printId }) => {
  const owner = await requireOwner(ctx)
  const print = await ctx.db.get(printId)
  const trade = print && await ctx.db.get(print.tradeId)
  const account = print && await ctx.db.get(print.accountId)
  if (!print || !trade || !account || print.origin !== 'mt5' || trade.state === 'open' || trade.exit === undefined || !trade.exitTime || trade.accountId !== print.accountId || !belongsTo(print.owner, owner) || !belongsTo(trade.owner, owner) || !belongsTo(account.owner, owner)) throw new Error('Closed MT5 Trade Print not found')
  const existing = await ctx.db.query('postTradeIntakes').withIndex('by_print', (q) => q.eq('printId', printId)).collect()
  const active = existing.filter((row) => belongsTo(row.owner, owner) && row.status !== 'dismissed').sort((a, b) => b.updatedAt - a.updatedAt)[0]
  if (active) return active._id
  const now = Date.now()
  const suggestedStrategyVersionId = await derivePlanStrategy(ctx, printId, owner)
  const intakeId = await ctx.db.insert('postTradeIntakes', { owner, accountId: account._id, source: 'mt5', tradeId: trade._id, printId: print._id, suggestedStrategyVersionId, strategyContextConfirmed: false, status: 'draft', revision: 0, createdAt: now, updatedAt: now })
  const intake = await ctx.db.get(intakeId)
  if (intake) await appendVersion(ctx, intake as IntakeDoc, { status: 'draft' })
  return intakeId
} })

export const createScreenshotDraft = mutation({ args: { accountId: v.id('tradingAccounts') }, handler: async (ctx, { accountId }) => {
  const owner = await requireOwner(ctx)
  const account = await ctx.db.get(accountId)
  if (!account || !belongsTo(account.owner, owner)) throw new Error('Account not found')
  const now = Date.now()
  const draft: ScreenshotTradeDraft = { setup: '', fills: [], markers: [] }
  const intakeId = await ctx.db.insert('postTradeIntakes', { owner, accountId, source: 'screenshot', strategyContextConfirmed: false, status: 'draft', draft, revision: 0, createdAt: now, updatedAt: now })
  const intake = await ctx.db.get(intakeId)
  if (intake) await appendVersion(ctx, intake as IntakeDoc, { status: 'draft', draft })
  return intakeId
} })

export const reserveUpload = internalMutation({ args: { owner: v.string(), intakeId: v.id('postTradeIntakes'), uploadObjectKey: v.string(), objectKey: v.string(), previewObjectKey: v.string(), mimeType: v.union(v.literal('image/png'), v.literal('image/jpeg'), v.literal('image/webp')) }, handler: async (ctx, { owner, intakeId, uploadObjectKey, objectKey, previewObjectKey, mimeType }) => {
  const { intake } = await ownedIntake(ctx, intakeId, owner)
  if (intake.status === 'confirmed' || intake.status === 'dismissed') throw new Error('This post-trade review is no longer editable.')
  const now = Date.now()
  const pending = await ctx.db.query('pendingPostTradeUploads').withIndex('by_intake', (q) => q.eq('intakeId', intakeId)).collect()
  if (pending.filter((row) => row.expiresAt > now && belongsTo(row.owner, owner)).length >= 5) throw new Error('Finish or wait for an existing upload before starting another.')
  const reservationId = await ctx.db.insert('pendingPostTradeUploads', { owner, intakeId, uploadObjectKey, objectKey, previewObjectKey, mimeType, createdAt: now, expiresAt: now + UPLOAD_RESERVATION_MS })
  await ctx.scheduler.runAt(now + UPLOAD_STAGING_CLEANUP_MS, (internal as any).postTradeReviews.cleanupStagedUpload, { uploadObjectKey })
  await ctx.scheduler.runAt(now + UPLOAD_RESERVATION_MS, (internal as any).postTradeReviews.cleanupExpiredUpload, { reservationId })
  return reservationId
} })

export const uploadContext = internalQuery({ args: { owner: v.string(), intakeId: v.id('postTradeIntakes'), reservationId: v.id('pendingPostTradeUploads') }, handler: async (ctx, { owner, intakeId, reservationId }) => {
  const reservation = await ctx.db.get(reservationId)
  const { intake } = await ownedIntake(ctx, intakeId, owner)
  if (!reservation || reservation.intakeId !== intakeId || !belongsTo(reservation.owner, owner) || !reservation.uploadObjectKey || !reservation.objectKey || !reservation.previewObjectKey || !reservation.mimeType) return null
  return { uploadObjectKey: reservation.uploadObjectKey, objectKey: reservation.objectKey, previewObjectKey: reservation.previewObjectKey, mimeType: reservation.mimeType, expiresAt: reservation.expiresAt, status: intake.status }
} })

export const discardUpload = internalMutation({ args: { owner: v.string(), intakeId: v.id('postTradeIntakes'), reservationId: v.id('pendingPostTradeUploads') }, handler: async (ctx, { owner, intakeId, reservationId }) => {
  const reservation = await ctx.db.get(reservationId)
  if (reservation && reservation.intakeId === intakeId && belongsTo(reservation.owner, owner)) await ctx.db.delete(reservationId)
} })

export const findAttachedUpload = internalQuery({ args: { owner: v.string(), intakeId: v.id('postTradeIntakes'), objectKey: v.string(), previewObjectKey: v.string() }, handler: async (ctx, { owner, intakeId, objectKey, previewObjectKey }) => {
  const images = await ctx.db.query('postTradeImages').withIndex('by_intake', (q) => q.eq('intakeId', intakeId)).collect()
  const image = images.find((row) => belongsTo(row.owner, owner) && row.objectKey === objectKey && row.previewObjectKey === previewObjectKey)
  return image ? { imageId: image._id } : null
} })

export const expiredUploadContext = internalQuery({ args: { reservationId: v.id('pendingPostTradeUploads') }, handler: async (ctx, { reservationId }) => {
  const reservation = await ctx.db.get(reservationId)
  return reservation && reservation.expiresAt <= Date.now() ? { uploadObjectKey: reservation.uploadObjectKey, objectKey: reservation.objectKey, previewObjectKey: reservation.previewObjectKey } : null
} })

export const clearExpiredUpload = internalMutation({ args: { reservationId: v.id('pendingPostTradeUploads') }, handler: async (ctx, { reservationId }) => {
  const reservation = await ctx.db.get(reservationId)
  if (reservation && reservation.expiresAt <= Date.now()) await ctx.db.delete(reservationId)
} })

export const cleanupExpiredUpload = internalAction({ args: { reservationId: v.id('pendingPostTradeUploads') }, handler: async (ctx, { reservationId }) => {
  const refs: any = (internal as any).postTradeReviews
  const expired = await ctx.runQuery(refs.expiredUploadContext, { reservationId }) as { uploadObjectKey?: string; objectKey?: string; previewObjectKey?: string } | null
  if (!expired) return
  const keys = [expired.uploadObjectKey, expired.previewObjectKey, expired.objectKey].filter((key): key is string => Boolean(key))
  await Promise.all(keys.map(deletePrivateImage))
  await ctx.runMutation(refs.clearExpiredUpload, { reservationId })
} })

export const cleanupStagedUpload = internalAction({ args: { uploadObjectKey: v.string() }, handler: async (_ctx, { uploadObjectKey }) => {
  await deletePrivateImage(uploadObjectKey)
} })

export const attachUpload = internalMutation({ args: { owner: v.string(), intakeId: v.id('postTradeIntakes'), reservationId: v.id('pendingPostTradeUploads'), objectKey: v.string(), previewObjectKey: v.string(), mimeType: v.union(v.literal('image/png'), v.literal('image/jpeg'), v.literal('image/webp')), size: v.number() }, handler: async (ctx, { owner, intakeId, reservationId, objectKey, previewObjectKey, mimeType, size }) => {
  const reservation = await ctx.db.get(reservationId)
  const { intake } = await ownedIntake(ctx, intakeId, owner)
  if (!reservation || reservation.intakeId !== intakeId || !belongsTo(reservation.owner, owner) || reservation.objectKey !== objectKey || reservation.previewObjectKey !== previewObjectKey || reservation.mimeType !== mimeType) throw new Error('Upload reservation not found')
  if (reservation.expiresAt <= Date.now()) throw new Error('Upload expired. Choose the chart again.')
  if (intake.status === 'confirmed' || intake.status === 'dismissed') throw new Error('This post-trade review is no longer editable.')
  const images = await ctx.db.query('postTradeImages').withIndex('by_intake', (q) => q.eq('intakeId', intakeId)).collect()
  if (size <= 0 || size > MAX_IMAGE_BYTES) throw new Error('Choose a PNG, JPEG, or WebP chart image smaller than 8 MB.')
  if (images.filter((image) => belongsTo(image.owner, owner)).length >= 5) throw new Error('A post-trade review can keep up to five chart images.')
  const imageId = await ctx.db.insert('postTradeImages', { owner, intakeId, objectKey, previewObjectKey, mimeType, size, createdAt: Date.now() })
  await ctx.db.delete(reservationId)
  const previousAnalysis = intake.latestAnalysisRunId ? await ctx.db.get(intake.latestAnalysisRunId) : null
  if (previousAnalysis && belongsTo(previousAnalysis.owner, owner)) await ctx.db.patch(previousAnalysis._id, { reviewState: 'superseded' })
  const status = 'draft' as const
  await ctx.db.patch(intakeId, { imageId, latestAnalysisRunId: undefined, status, revision: intake.revision + 1, updatedAt: Date.now() })
  const updated = await ctx.db.get(intakeId)
  if (updated) await appendVersion(ctx, updated as IntakeDoc, { status, draft: updated.draft, analysisRunId: updated.latestAnalysisRunId })
  return { imageId }
} })

export const createUploadUrl = action({ args: { intakeId: v.id('postTradeIntakes'), mimeType: v.union(v.literal('image/png'), v.literal('image/jpeg'), v.literal('image/webp')) }, handler: async (ctx, { intakeId, mimeType }) => {
  const owner = await requireOwner(ctx)
  const refs: any = (internal as any).postTradeReviews
  const keys = newImageObjectKeys('post-trade', String(intakeId))
  const uploadUrl = await signImageUpload(keys.uploadObjectKey, mimeType)
  const reservationId: Id<'pendingPostTradeUploads'> = await ctx.runMutation(refs.reserveUpload, { owner, intakeId, ...keys, mimeType })
  return { uploadUrl, reservationId }
} })

export const addImage = action({ args: { intakeId: v.id('postTradeIntakes'), reservationId: v.id('pendingPostTradeUploads'), previewBase64: v.string() }, handler: async (ctx, { intakeId, reservationId, previewBase64 }) => {
  const owner = await requireOwner(ctx)
  const refs: any = (internal as any).postTradeReviews
  const reservation = await ctx.runQuery(refs.uploadContext, { owner, intakeId, reservationId }) as { uploadObjectKey: string; objectKey: string; previewObjectKey: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; expiresAt: number; status: string } | null
  if (!reservation) throw new Error('Upload reservation not found')
  const cleanup = async () => {
    const results = await Promise.allSettled([deletePrivateImage(reservation.uploadObjectKey), deletePrivateImage(reservation.objectKey), deletePrivateImage(reservation.previewObjectKey)])
    if (results.every((result) => result.status === 'fulfilled')) await ctx.runMutation(refs.discardUpload, { owner, intakeId, reservationId })
  }
  try {
    if (reservation.expiresAt <= Date.now()) throw new Error('Upload expired. Choose the chart again.')
    if (reservation.status === 'confirmed' || reservation.status === 'dismissed') throw new Error('This post-trade review is no longer editable.')
    if (previewBase64.length > 620_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(previewBase64)) throw new Error('Could not prepare the chart preview. Please choose it again.')
    let previewBytes: Uint8Array
    try { previewBytes = Uint8Array.from(atob(previewBase64), (character) => character.charCodeAt(0)) } catch { throw new Error('Could not prepare the chart preview. Please choose it again.') }
    if (previewBytes.length > MAX_PREVIEW_BYTES || previewBytes.length < 3 || previewBytes[0] !== 0xff || previewBytes[1] !== 0xd8 || previewBytes[2] !== 0xff) throw new Error('Could not prepare the chart preview. Please choose it again.')
    const original = await getPrivateImage(reservation.uploadObjectKey, MAX_IMAGE_BYTES)
    if (!original || original.contentType !== reservation.mimeType || !hasImageSignature(original.bytes, original.contentType)) throw new Error('The selected file is not a supported image.')
    await putPrivateImage(reservation.objectKey, reservation.mimeType, original.bytes)
    await putPrivateImage(reservation.previewObjectKey, 'image/jpeg', previewBytes)
    await deletePrivateImage(reservation.uploadObjectKey)
    return await ctx.runMutation(refs.attachUpload, { owner, intakeId, reservationId, objectKey: reservation.objectKey, previewObjectKey: reservation.previewObjectKey, mimeType: reservation.mimeType, size: original.size }) as { imageId: ImageId }
  } catch (error) {
    const attached = await ctx.runQuery(refs.findAttachedUpload, { owner, intakeId, objectKey: reservation.objectKey, previewObjectKey: reservation.previewObjectKey }) as { imageId: ImageId } | null
    if (attached) return attached
    await cleanup()
    throw error
  }
} })

export const selectStrategy = mutation({ args: { intakeId: v.id('postTradeIntakes'), expectedRevision: v.number(), strategyVersionId: v.optional(v.id('strategyVersions')) }, handler: async (ctx, { intakeId, expectedRevision, strategyVersionId }) => {
  const owner = await requireOwner(ctx)
  const { intake } = await ownedIntake(ctx, intakeId, owner)
  if (intake.status === 'confirmed' || intake.status === 'dismissed') throw new Error('This post-trade review is no longer editable.')
  if (intake.revision !== expectedRevision) throw new Error('This review changed in another session. Reload it before choosing a strategy.')
  if (strategyVersionId) {
    const version = await ctx.db.get(strategyVersionId)
    const strategy = version && await ctx.db.get(version.strategyId)
    if (!version || !strategy || !belongsTo(version.owner, owner) || !belongsTo(strategy.owner, owner)) throw new Error('Strategy version not found.')
  }
  const previousAnalysis = intake.latestAnalysisRunId ? await ctx.db.get(intake.latestAnalysisRunId) : null
  if (previousAnalysis && belongsTo(previousAnalysis.owner, owner)) await ctx.db.patch(previousAnalysis._id, { reviewState: 'superseded' })
  const revision = intake.revision + 1
  const status = 'draft' as const
  await ctx.db.patch(intakeId, { strategyVersionId, strategyContextConfirmed: true, latestAnalysisRunId: undefined, status, revision, updatedAt: Date.now() })
  const updated = await ctx.db.get(intakeId)
  if (updated) await appendVersion(ctx, updated as IntakeDoc, { status, draft: updated.draft, analysisRunId: updated.latestAnalysisRunId })
  return revision
} })

export const saveDraft = mutation({ args: { intakeId: v.id('postTradeIntakes'), expectedRevision: v.number(), draft: draftArgument }, handler: async (ctx, { intakeId, expectedRevision, draft }) => {
  const owner = await requireOwner(ctx)
  const { intake } = await ownedIntake(ctx, intakeId, owner)
  if (intake.source !== 'screenshot' || intake.status === 'confirmed' || intake.status === 'dismissed') throw new Error('This screenshot trade draft is no longer editable.')
  if (intake.revision !== expectedRevision) throw new Error('This review changed in another session. Reload it before saving.')
  if (draft.setup.length > 120 || draft.fills.length > 100 || draft.markers.length > 100) throw new Error('Keep the trade draft within the supported limits.')
  parsePostTradeAnalysis({ markers: draft.markers, signalObservations: [] })
  const revision = intake.revision + 1
  const status = intake.latestAnalysisRunId ? (intake.status === 'accepted' ? 'accepted' as const : 'needs_review' as const) : 'draft' as const
  await ctx.db.patch(intakeId, { draft, status, revision, updatedAt: Date.now() })
  const updated = await ctx.db.get(intakeId)
  if (updated) {
    const run = updated.latestAnalysisRunId ? await ctx.db.get(updated.latestAnalysisRunId) : null
    const annotations = run && belongsTo(run.owner, owner) ? run.reviewedSuggestions : undefined
    await appendVersion(ctx, updated as IntakeDoc, { status, draft, analysisRunId: updated.latestAnalysisRunId, reviewedAnnotations: annotations })
  }
  return revision
} })

export const dismiss = mutation({ args: { intakeId: v.id('postTradeIntakes'), expectedRevision: v.number() }, handler: async (ctx, { intakeId, expectedRevision }) => {
  const owner = await requireOwner(ctx)
  const { intake } = await ownedIntake(ctx, intakeId, owner)
  if (intake.status === 'confirmed') throw new Error('A confirmed trade cannot be dismissed.')
  if (intake.revision !== expectedRevision) throw new Error('This review changed in another session. Reload it before dismissing.')
  await ctx.db.patch(intakeId, { status: 'dismissed', revision: intake.revision + 1, updatedAt: Date.now() })
  const updated = await ctx.db.get(intakeId)
  if (updated) await appendVersion(ctx, updated as IntakeDoc, { status: 'dismissed', draft: updated.draft, analysisRunId: updated.latestAnalysisRunId })
} })

export const ownedImage = internalQuery({ args: { owner: v.string(), imageId: v.id('postTradeImages') }, handler: async (ctx, { owner, imageId }) => {
  const image = await ctx.db.get(imageId)
  const intake = image && await ctx.db.get(image.intakeId)
  const account = intake && await ctx.db.get(intake.accountId)
  return image && intake && account && belongsTo(image.owner, owner) && belongsTo(intake.owner, owner) && belongsTo(account.owner, owner) ? { storageId: image.storageId, previewStorageId: image.previewStorageId, objectKey: image.objectKey, previewObjectKey: image.previewObjectKey, mimeType: image.mimeType, size: image.size, intakeId: intake._id } : null
} })

export const getImage = action({ args: { imageId: v.id('postTradeImages') }, handler: async (ctx, { imageId }): Promise<string | null> => {
  const owner = await requireOwner(ctx)
  const image = await ctx.runQuery((internal as any).postTradeReviews.ownedImage, { owner, imageId }) as { previewStorageId?: Id<'_storage'>; previewObjectKey?: string } | null
  if (!image) return null
  const blob = image.previewObjectKey ? await getPrivateImage(image.previewObjectKey, MAX_PREVIEW_BYTES) : image.previewStorageId ? await ctx.storage.get(image.previewStorageId) : null
  if (!blob) return null
  let bytes: Uint8Array
  if ('contentType' in blob) {
    if (blob.contentType !== 'image/jpeg' || blob.size > MAX_PREVIEW_BYTES) return null
    bytes = blob.bytes
  } else {
    if (blob.type !== 'image/jpeg' || blob.size > MAX_PREVIEW_BYTES) return null
    bytes = new Uint8Array(await blob.arrayBuffer())
  }
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  return `data:image/jpeg;base64,${btoa(binary)}`
} })

export const detail = query({ args: { intakeId: v.id('postTradeIntakes') }, handler: async (ctx, { intakeId }) => {
  const owner = await requireOwner(ctx)
  const { intake, account } = await ownedIntake(ctx, intakeId, owner)
  const [image, allRuns, allVersions, trade] = await Promise.all([
    intake.imageId ? ctx.db.get(intake.imageId) : null,
    ctx.db.query('postTradeAnalysisRuns').withIndex('by_intake', (q) => q.eq('intakeId', intakeId)).collect(),
    ctx.db.query('postTradeReviewVersions').withIndex('by_intake', (q) => q.eq('intakeId', intakeId)).collect(),
    intake.tradeId ? ctx.db.get(intake.tradeId) : null,
  ])
  const runs = allRuns.filter((run) => belongsTo(run.owner, owner)).sort((a, b) => a.createdAt - b.createdAt)
  const safeImage = image && belongsTo(image.owner, owner) ? image : null
  let executions: Array<{ action: 'Buy' | 'Sell'; date: string; time: string; price: number; lots: number }> = []
  if (intake.source === 'mt5' && trade && belongsTo(trade.owner, owner)) {
    const stored = await ctx.db.query('tradeExecutions').withIndex('by_owner_trade', (q) => q.eq('owner', trade.owner).eq('tradeId', trade._id)).collect()
    executions = stored.filter((row) => belongsTo(row.owner, owner)).sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || `${a.date ?? trade.date}T${a.time}`.localeCompare(`${b.date ?? trade.date}T${b.time}`)).map((row) => ({ action: row.action, date: row.date ?? trade.date, time: row.time, price: row.price, lots: row.lots }))
  }
  const strategyVersion = intake.strategyVersionId ? await ctx.db.get(intake.strategyVersionId) : null
  const safeStrategy = strategyVersion && belongsTo(strategyVersion.owner, owner) ? strategyVersion : null
  const strategy = safeStrategy ? await ctx.db.get(safeStrategy.strategyId) : null
  const safeVersions = allVersions.filter((version) => belongsTo(version.owner, owner)).sort((a, b) => a.version - b.version).map(({ _id, version, status, createdAt, previousVersionId }) => ({ id: _id, version, status, createdAt, previousVersionId }))
  return {
    intake: { id: intake._id, source: intake.source, accountId: intake.accountId, printId: intake.printId, tradeId: intake.tradeId, status: intake.status, revision: intake.revision, suggestedStrategyVersionId: intake.suggestedStrategyVersionId, strategyVersionId: intake.strategyVersionId, strategyContextConfirmed: intake.strategyContextConfirmed, imageId: safeImage?._id, draft: intake.draft, latestAnalysisRunId: intake.latestAnalysisRunId, confirmedTradeId: intake.confirmedTradeId, createdAt: intake.createdAt, updatedAt: intake.updatedAt },
    account: { id: account._id, name: account.name },
    trade: trade && belongsTo(trade.owner, owner) ? { id: trade._id, pair: trade.pair, side: trade.side, lots: trade.lots, entry: trade.entry, exit: trade.exit, entryTime: trade.entryTime, exitTime: trade.exitTime, date: trade.date, exitDate: trade.exitDate, commission: trade.commission, swap: trade.swap } : null,
    executions,
    image: safeImage ? { id: safeImage._id, mimeType: safeImage.mimeType, size: safeImage.size, createdAt: safeImage.createdAt } : null,
    strategy: safeStrategy && strategy && belongsTo(strategy.owner, owner) ? { id: safeStrategy._id, name: safeStrategy.name, version: safeStrategy.version, description: safeStrategy.description, rules: safeStrategy.rules, signals: safeStrategy.signals } : null,
    analyses: runs.map(({ _id, imageId, strategyVersionId, provider, model, suggestions, reviewedSuggestions, reviewState, usage, createdAt }) => ({ id: _id, imageId, strategyVersionId, provider, model, suggestions, reviewedSuggestions, reviewState, usage, createdAt })),
    versions: safeVersions,
  }
} })

export const ownedAnalysisInput = internalQuery({ args: { owner: v.string(), intakeId: v.id('postTradeIntakes') }, handler: async (ctx, { owner, intakeId }) => {
  const { intake } = await ownedIntake(ctx, intakeId, owner)
  if (intake.status === 'confirmed' || intake.status === 'dismissed') throw new Error('This post-trade review is no longer editable.')
  if (!intake.imageId || !intake.strategyContextConfirmed) throw new Error('Add a chart and explicitly confirm the strategy context first.')
  const image = await ctx.db.get(intake.imageId)
  if (!image || !belongsTo(image.owner, owner) || image.intakeId !== intakeId) throw new Error('Chart image not found')
  const strategyVersion = intake.strategyVersionId ? await ctx.db.get(intake.strategyVersionId) : null
  let strategy: { name: string; description: string; rules: string[]; signals: Array<{ name: string; description: string }> } | null = null
  if (intake.strategyVersionId) {
    const strategyRecord = strategyVersion && await ctx.db.get(strategyVersion.strategyId)
    if (!strategyVersion || !strategyRecord || !belongsTo(strategyVersion.owner, owner) || !belongsTo(strategyRecord.owner, owner)) throw new Error('Confirmed strategy version not found')
    strategy = { name: strategyVersion.name, description: strategyVersion.description, rules: strategyVersion.rules, signals: strategyVersion.signals }
  }
  let execution: { instrument: string; side: 'Long' | 'Short'; fills: SourceExecutionFill[] } | undefined
  if (intake.source === 'mt5') {
    const trade = intake.tradeId && await ctx.db.get(intake.tradeId)
    const print = intake.printId && await ctx.db.get(intake.printId)
    if (!trade || !print || print.origin !== 'mt5' || trade.state === 'open' || trade.exit === undefined || !trade.exitTime || !belongsTo(trade.owner, owner) || !belongsTo(print.owner, owner) || trade.accountId !== intake.accountId || print.accountId !== intake.accountId) throw new Error('Closed MT5 execution not found')
    const source = await sourceExecutionForIntake(ctx, intake, owner)
    execution = { instrument: trade.pair, side: trade.side, fills: source?.fills ?? [] }
  }
  return { intakeId, revision: intake.revision, image: { storageId: image.storageId, objectKey: image.objectKey, mimeType: image.mimeType, size: image.size, imageId: image._id }, strategyVersionId: intake.strategyVersionId, strategy, execution }
} })

export const persistAnalysis = internalMutation({ args: { owner: v.string(), intakeId: v.id('postTradeIntakes'), expectedRevision: v.number(), imageId: v.id('postTradeImages'), strategyVersionId: v.optional(v.id('strategyVersions')), provider: v.string(), model: v.string(), suggestions: postTradeAnalysisValidator, usage: v.optional(analysisUsage) }, handler: async (ctx, args) => {
  const { intake } = await ownedIntake(ctx, args.intakeId, args.owner)
  if (intake.status === 'confirmed' || intake.status === 'dismissed' || intake.revision !== args.expectedRevision || intake.imageId !== args.imageId || !intake.strategyContextConfirmed || intake.strategyVersionId !== args.strategyVersionId) throw new Error('The review changed while analysis was running. Reload and try again.')
  const source = await sourceExecutionForIntake(ctx, intake, args.owner)
  const suggestions = parsePostTradeAnalysis(args.suggestions, source?.fills.length)
  validateSourceMarkerRoles(suggestions, source)
  const previous = intake.latestAnalysisRunId && await ctx.db.get(intake.latestAnalysisRunId)
  if (previous && belongsTo(previous.owner, args.owner)) await ctx.db.patch(previous._id, { reviewState: 'superseded' })
  const runId = await ctx.db.insert('postTradeAnalysisRuns', { owner: args.owner, intakeId: args.intakeId, imageId: args.imageId, strategyVersionId: args.strategyVersionId, provider: args.provider, model: args.model, suggestions, reviewState: 'needs_review', usage: args.usage, createdAt: Date.now() })
  const revision = intake.revision + 1
  await ctx.db.patch(args.intakeId, { latestAnalysisRunId: runId, status: 'needs_review', revision, updatedAt: Date.now() })
  const updated = await ctx.db.get(args.intakeId)
  if (updated) await appendVersion(ctx, updated as IntakeDoc, { status: 'needs_review', draft: updated.draft, analysisRunId: runId })
  return runId
} })

export const analyze = action({ args: { intakeId: v.id('postTradeIntakes'), provider: v.string(), model: v.string() }, handler: async (ctx, { intakeId, provider, model }) => {
  const owner = await requireOwner(ctx)
  const providerDetails = chartAnalysisProvider(provider)
  if (!providerDetails || !supportsChartAnalysisProvider(provider, model)) throw new Error('That chart analysis provider or model is not configured.')
  const refs = (internal as any).postTradeReviews
  const input = await ctx.runQuery(refs.ownedAnalysisInput, { owner, intakeId }) as {
    intakeId: IntakeId; revision: number; image: { storageId?: Id<'_storage'>; objectKey?: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; size: number; imageId: ImageId };
    strategyVersionId?: StrategyVersionId; strategy?: { name: string; description?: string; rules: string[]; signals: Array<{ name: string; description: string }> };
    execution?: { instrument: string; side: 'Long' | 'Short'; fills: SourceExecutionFill[] }
  }
  const keyRecord = providerDetails.credentialScope === 'super_admin'
    ? await ctx.runQuery((internal as any).aiCalibration.readProviderKeyInternal, { provider }) as { ciphertext: string; iv: string } | null
    : await ctx.runQuery((internal as any).providerKeys.readInternal, { owner, provider }) as { ciphertext: string; iv: string } | null
  if (!keyRecord) throw new Error(providerDetails.credentialScope === 'super_admin' ? 'OpenRouter is not configured yet. Ask the SidePrint super-admin to add its key in AI Calibration.' : `Add a ${providerDetails.label} API key in Settings first.`)
  let key: string
  try { key = await decryptKey({ ...keyRecord, owner: providerDetails.credentialScope === 'super_admin' ? 'system' : owner, provider }) }
  catch { throw new Error('The provider key could not be decrypted. Check the server encryption configuration.') }
  const blob = input.image.objectKey ? await getPrivateImage(input.image.objectKey, MAX_IMAGE_BYTES) : input.image.storageId ? await ctx.storage.get(input.image.storageId) : null
  if (!blob) throw new Error('Chart image is unavailable')
  let bytes: Uint8Array
  if ('contentType' in blob) {
    if (blob.contentType !== input.image.mimeType || blob.size !== input.image.size || blob.size > MAX_IMAGE_BYTES) throw new Error('Chart image is unavailable')
    bytes = blob.bytes
  } else {
    if (blob.type !== input.image.mimeType || blob.size !== input.image.size || blob.size > MAX_IMAGE_BYTES) throw new Error('Chart image is unavailable')
    bytes = new Uint8Array(await blob.arrayBuffer())
  }
  const recordUsage = (status: 'completed' | 'failed', usedModel: string, usage?: ReturnType<typeof parseChartAnalysisUsage>) => ctx.runMutation((internal as any).aiCalibration.recordUsageInternal, { provider, model: usedModel, status, usage })
  let result: Awaited<ReturnType<typeof analyzePostTradeChart>>
  try {
    result = await analyzePostTradeChart(provider, model, { image: bytes, mimeType: input.image.mimeType, strategy: input.strategy, execution: input.execution, apiKey: key })
  } catch (error) {
    const usage = error instanceof ChartAnalysisProviderError ? error.usage : undefined
    await recordUsage('failed', model, usage)
    if (error instanceof ChartAnalysisProviderError) throw new Error(error.message)
    throw new Error('Post-trade chart analysis failed. Your source record and draft are still saved.')
  }
  const servedModel = result.servedModel ?? model
  await recordUsage('completed', servedModel, result.usage)
  await ctx.runMutation(refs.persistAnalysis, { owner, intakeId, expectedRevision: input.revision, imageId: input.image.imageId, strategyVersionId: input.strategyVersionId, provider, model: servedModel, suggestions: result.suggestions, usage: result.usage })
  return { provider, model: servedModel, suggestions: result.suggestions, usage: result.usage }
} })

export const saveReviewDraft = mutation({ args: { intakeId: v.id('postTradeIntakes'), expectedRevision: v.number(), analysisRunId: v.id('postTradeAnalysisRuns'), decision: v.union(v.literal('accept'), v.literal('dismiss')), reviewedSuggestions: postTradeAnalysisValidator }, handler: async (ctx, { intakeId, expectedRevision, analysisRunId, decision, reviewedSuggestions }) => {
  const owner = await requireOwner(ctx)
  const { intake } = await ownedIntake(ctx, intakeId, owner)
  if (intake.status === 'confirmed' || intake.status === 'dismissed' || intake.revision !== expectedRevision) throw new Error('This review changed or is no longer editable. Reload it before saving.')
  const run = await ctx.db.get(analysisRunId)
  if (!run || run.intakeId !== intakeId || !belongsTo(run.owner, owner) || run._id !== intake.latestAnalysisRunId || run.imageId !== intake.imageId || run.strategyVersionId !== intake.strategyVersionId) throw new Error('Analysis version not found for this chart and strategy context.')
  const source = await sourceExecutionForIntake(ctx, intake, owner)
  const accepted = parsePostTradeAnalysis(reviewedSuggestions, source?.fills.length)
  validateSourceMarkerRoles(accepted, source)
  await ctx.db.patch(analysisRunId, { reviewedSuggestions: accepted, reviewState: decision === 'accept' ? 'accepted' : 'dismissed', reviewedAt: Date.now() })
  const status = decision === 'dismiss' ? 'dismissed' as const : intake.source === 'mt5' ? 'accepted' as const : 'accepted' as const
  const revision = intake.revision + 1
  const draft = intake.source === 'screenshot' && intake.draft ? { ...intake.draft, markers: accepted.markers } : intake.draft
  await ctx.db.patch(intakeId, { draft, status, revision, updatedAt: Date.now() })
  const updated = await ctx.db.get(intakeId)
  if (updated) await appendVersion(ctx, updated as IntakeDoc, { status, draft: updated.draft, analysisRunId, reviewedAnnotations: accepted })
  return revision
} })

export const confirmScreenshotTrade = mutation({ args: { intakeId: v.id('postTradeIntakes'), expectedRevision: v.number() }, handler: async (ctx, { intakeId, expectedRevision }) => {
  const owner = await requireOwner(ctx)
  const { intake } = await ownedIntake(ctx, intakeId, owner)
  if (intake.source !== 'screenshot' || intake.status === 'dismissed') throw new Error('This screenshot trade draft cannot be confirmed.')
  if (intake.confirmedTradeId && intake.printId) return { tradeId: intake.confirmedTradeId, printId: intake.printId, duplicate: true }
  if (!intake.imageId || !intake.strategyContextConfirmed || intake.revision !== expectedRevision || !intake.draft) throw new Error('Save the chart, confirm the strategy choice, and reload the draft before creating a trade.')
  const image = await ctx.db.get(intake.imageId)
  if (!image || image.intakeId !== intakeId || !belongsTo(image.owner, owner) || (!image.previewObjectKey && !image.previewStorageId)) throw new Error('Chart evidence not found.')
  const result = buildConfirmedScreenshotTrade(intake.draft as ScreenshotTradeDraft)
  if (result.errors.length || !result.value) throw new Error(result.errors.join(' '))
  const account = await ctx.db.get(intake.accountId)
  if (!account || !belongsTo(account.owner, owner)) throw new Error('Account not found')
  let setup = result.value.trade.setup
  if (intake.strategyVersionId) {
    const version = await ctx.db.get(intake.strategyVersionId)
    if (!version || !belongsTo(version.owner, owner)) throw new Error('Selected strategy version not found.')
    setup = version.name.slice(0, 120)
  }
  const tradeInput = { ...result.value.trade, setup }
  const creationToken = `posttrade:${String(intakeId)}`
  const existing = await ctx.db.query('journalTrades').withIndex('by_owner_manual_token', (q) => q.eq('owner', owner).eq('manualCreationToken', creationToken)).first()
  if (existing) throw new Error('A trade already exists for this screenshot draft. Reload its saved review.')
  const tradeId = await ctx.db.insert('journalTrades', { owner, accountId: intake.accountId, manualCreationToken: creationToken, state: 'closed', date: tradeInput.date, exitDate: tradeInput.exitDate, pair: tradeInput.pair, side: tradeInput.side, lots: tradeInput.lots, entry: tradeInput.entry, exit: tradeInput.exit, entryTime: tradeInput.entryTime, exitTime: tradeInput.exitTime, commission: tradeInput.commission, swap: tradeInput.swap, setup: tradeInput.setup, fingerprint: tradeFingerprint(tradeInput) })
  for (const [index, execution] of result.value.executions.entries()) {
    await ctx.db.insert('tradeExecutions', { owner, accountId: intake.accountId, tradeId, date: execution.date, time: execution.time, action: execution.action, price: execution.price, lots: execution.lots, sequence: index + 1, idempotencyKey: `${creationToken}:${index + 1}` })
  }
  const printId = await ctx.db.insert('tradePrints', { owner, accountId: intake.accountId, tradeId, origin: 'screenshot', timePrecision: 'minute', status: 'user_uploaded', ...(image.previewObjectKey ? { imageObjectKey: image.previewObjectKey } : { imageStorageId: image.previewStorageId }), capturedAt: image.createdAt, createdAt: Date.now(), schemaVersion: 1 })
  const revision = intake.revision + 1
  await ctx.db.patch(intakeId, { tradeId, printId, confirmedTradeId: tradeId, status: 'confirmed', revision, updatedAt: Date.now() })
  const updated = await ctx.db.get(intakeId)
  if (updated) await appendVersion(ctx, updated as IntakeDoc, { status: 'confirmed', draft: updated.draft, analysisRunId: updated.latestAnalysisRunId })
  return { tradeId, printId, duplicate: false }
} })

function hasImageSignature(bytes: Uint8Array, mimeType: string) {
  if (mimeType === 'image/png') return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  if (mimeType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (mimeType === 'image/webp') return bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  return false
}
