import { v } from 'convex/values'
import { action, internalAction, internalMutation, internalQuery, mutation, query } from './_generated/server'
import { internal } from './_generated/api'
import { belongsTo, requireOwner } from './identity'
import { decryptKey } from './providerKeys'
import { analyzeChart, ChartAnalysisProviderError } from './chartAnalysisProviders'
import { chartAnalysisSuggestions, chartAnalysisUsage } from './planValidators'
import { chartAnalysisProvider, parseChartAnalysis, parseChartAnalysisUsage, supportsChartAnalysisProvider } from '../src/domain/chartAnalysis'
import { deletePrivateImage, getPrivateImage, newImageObjectKeys, putPrivateImage, signImageUpload } from './r2Storage'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_PREVIEW_BYTES = 450_000
const UPLOAD_RESERVATION_MS = 60 * 60 * 1000
const UPLOAD_STAGING_CLEANUP_MS = 10 * 60 * 1000

export const list = query({ args: { planId: v.id('executionPlans') }, handler: async (ctx, { planId }) => {
  const owner = await requireOwner(ctx)
  const plan = await ctx.db.get(planId)
  if (!plan || !belongsTo(plan.owner, owner)) throw new Error('Plan not found')
  const images = await ctx.db.query('planImages').withIndex('by_plan', (q) => q.eq('planId', planId)).collect()
  return images.filter((image) => belongsTo(image.owner, owner)).map(({ _id, createdAt, mimeType, size }) => ({ id: _id, createdAt, mimeType, size }))
} })

export const versionEvidence = query({ args: { planVersionId: v.id('executionPlanVersions') }, handler: async (ctx, { planVersionId }) => {
  const owner = await requireOwner(ctx)
  const version = await ctx.db.get(planVersionId)
  const plan = version && await ctx.db.get(version.planId)
  if (!version || !plan || !belongsTo(version.owner, owner) || !belongsTo(plan.owner, owner)) throw new Error('Plan version not found')
  const [links, selection, analysisLink] = await Promise.all([
    ctx.db.query('planVersionImages').withIndex('by_plan_version', (q) => q.eq('planVersionId', planVersionId)).collect(),
    ctx.db.query('planVersionStrategies').withIndex('by_plan_version', (q) => q.eq('planVersionId', planVersionId)).unique(),
    ctx.db.query('planVersionAnalyses').withIndex('by_plan_version', (q) => q.eq('planVersionId', planVersionId)).unique(),
  ])
  const strategy = selection && selection.planId === plan._id && selection.planVersionId === version._id && selection.strategyVersionId && belongsTo(selection.owner, owner) ? await ctx.db.get(selection.strategyVersionId) : null
  const strategyOwner = strategy ? await ctx.db.get(strategy.strategyId) : null
  const imageIds: string[] = []
  for (const link of links) {
    if (!belongsTo(link.owner, owner) || link.planVersionId !== version._id) continue
    const image = await ctx.db.get(link.imageId)
    if (image && image.planId === plan._id && belongsTo(image.owner, owner)) imageIds.push(image._id)
  }
  const analysis = analysisLink && analysisLink.planId === plan._id && analysisLink.planVersionId === version._id && belongsTo(analysisLink.owner, owner) ? await ctx.db.get(analysisLink.analysisRunId) : null
  return {
    imageIds,
    strategy: strategy && strategyOwner && belongsTo(strategy.owner, owner) && belongsTo(strategyOwner.owner, owner) ? { name: strategy.name, description: strategy.description, version: strategy.version, rules: strategy.rules, signals: strategy.signals } : null,
    analysis: analysis && belongsTo(analysis.owner, owner) && analysis.planId === plan._id && imageIds.includes(analysis.imageId) && (!strategy || analysis.strategyVersionId === strategy._id) ? { provider: analysis.provider, model: analysis.model, createdAt: analysis.createdAt, suggestions: analysis.suggestions } : null,
  }
} })

export const strategyChoices = query({ args: {}, handler: async (ctx) => {
  const owner = await requireOwner(ctx)
  const versions = await ctx.db.query('strategyVersions').withIndex('by_owner', (q) => q.gte('owner', owner).lt('owner', `${owner}}`)).collect()
  return versions.filter((version) => belongsTo(version.owner, owner)).sort((a, b) => a.name.localeCompare(b.name) || b.version - a.version).map(({ _id, strategyId, name, version, description, signals, rules, playbook }) => ({ id: _id, strategyId, name, version, description, signals, rules, playbook }))
} })

export const draftContext = query({ args: { planId: v.id('executionPlans') }, handler: async (ctx, { planId }) => {
  const owner = await requireOwner(ctx)
  const plan = await ctx.db.get(planId)
  if (!plan || !belongsTo(plan.owner, owner)) throw new Error('Plan not found')
  const selection = await ctx.db.query('planStrategySelections').withIndex('by_plan', (q) => q.eq('planId', planId)).unique()
  if (!selection || !belongsTo(selection.owner, owner)) return null
  const strategyVersion = selection.strategyVersionId ? await ctx.db.get(selection.strategyVersionId) : null
  const analysis = selection.analysisRunId ? await ctx.db.get(selection.analysisRunId) : null
  return {
    strategyVersionId: strategyVersion && belongsTo(strategyVersion.owner, owner) ? strategyVersion._id : null,
    strategyId: strategyVersion && belongsTo(strategyVersion.owner, owner) ? strategyVersion.strategyId : null,
    analysis: analysis && belongsTo(analysis.owner, owner) && analysis.planId === planId ? { id: analysis._id, imageId: analysis.imageId, provider: analysis.provider, model: analysis.model, createdAt: analysis.createdAt, suggestions: analysis.reviewedSuggestions ?? analysis.suggestions, reviewState: analysis.reviewState ?? 'accepted' } : null,
  }
} })

export const reviewQueue = query({ args: { accountId: v.id('tradingAccounts') }, handler: async (ctx, { accountId }) => {
  const owner = await requireOwner(ctx)
  const account = await ctx.db.get(accountId)
  if (!account || !belongsTo(account.owner, owner)) throw new Error('Account not found')
  const plans = (await ctx.db.query('executionPlans').withIndex('by_owner', (q) => q.gte('owner', owner).lt('owner', `${owner}}`)).collect())
    .filter((plan) => belongsTo(plan.owner, owner) && plan.accountId === accountId && plan.status === 'draft' && plan.workflowStage === 'ai_review')
  const rows = []
  for (const plan of plans) {
    const selection = await ctx.db.query('planStrategySelections').withIndex('by_plan', (q) => q.eq('planId', plan._id)).unique()
    const analysis = selection?.analysisRunId ? await ctx.db.get(selection.analysisRunId) : null
    const currentAnalysis = analysis && analysis.planId === plan._id && belongsTo(analysis.owner, owner) ? analysis : null
    rows.push({ id: plan._id, accountId: plan.accountId, title: plan.title, revision: plan.revision, updatedAt: plan.updatedAt, analysisRunId: currentAnalysis?._id, imageId: currentAnalysis?.imageId, provider: currentAnalysis?.provider, model: currentAnalysis?.model, reviewState: currentAnalysis?.reviewState ?? (currentAnalysis ? 'needs_review' : 'draft') })
  }
  return rows.sort((a, b) => b.updatedAt - a.updatedAt)
} })

export const setDraftContext = mutation({ args: { planId: v.id('executionPlans'), expectedRevision: v.number(), strategyVersionId: v.optional(v.id('strategyVersions')), reviewState: v.optional(v.union(v.literal('needs_review'), v.literal('accepted'))), analysis: v.optional(v.object({ imageId: v.id('planImages'), provider: v.string(), model: v.string(), suggestions: chartAnalysisSuggestions, usage: v.optional(chartAnalysisUsage) })) }, handler: async (ctx, { planId, expectedRevision, strategyVersionId, reviewState, analysis }) => {
  const owner = await requireOwner(ctx)
  const plan = await ctx.db.get(planId)
  if (!plan || !belongsTo(plan.owner, owner) || plan.status !== 'draft') throw new Error('Draft plan not found')
  if (plan.revision !== expectedRevision) throw new Error('This draft changed in another session. Reload it before changing its evidence.')
  if (strategyVersionId) {
    const version = await ctx.db.get(strategyVersionId)
    const strategy = version && await ctx.db.get(version.strategyId)
    if (!version || !strategy || !belongsTo(version.owner, owner) || !belongsTo(strategy.owner, owner)) throw new Error('Strategy version not found')
  }
  let analysisRunId: import('./_generated/dataModel').Id<'planAnalysisRuns'> | undefined
  if (analysis) {
    const image = await ctx.db.get(analysis.imageId)
    if (!image || image.planId !== planId || !belongsTo(image.owner, owner)) throw new Error('Chart image not found for this plan')
    if (!supportsChartAnalysisProvider(analysis.provider, analysis.model)) throw new Error('Chart analysis provider or model is not configured')
    const suggestions = parseChartAnalysis(analysis.suggestions)
    const usage = parseChartAnalysisUsage(analysis.usage)
    const existingSelection = await ctx.db.query('planStrategySelections').withIndex('by_plan', (q) => q.eq('planId', planId)).unique()
    if (existingSelection?.analysisRunId && belongsTo(existingSelection.owner, owner)) {
      const prior = await ctx.db.get(existingSelection.analysisRunId)
      if (prior && belongsTo(prior.owner, owner) && (prior.reviewState ?? 'accepted') === 'needs_review') await ctx.db.patch(prior._id, { reviewState: 'superseded', reviewedAt: Date.now() })
    }
    analysisRunId = await ctx.db.insert('planAnalysisRuns', { owner, planId, imageId: analysis.imageId, strategyVersionId, provider: analysis.provider, model: analysis.model, suggestions, reviewState: reviewState ?? 'accepted', usage, createdAt: Date.now() })
  }
  const existing = await ctx.db.query('planStrategySelections').withIndex('by_plan', (q) => q.eq('planId', planId)).unique()
  if (existing && !belongsTo(existing.owner, owner)) throw new Error('Plan not found')
  const nextAnalysisRunId = analysisRunId ?? existing?.analysisRunId
  if (!strategyVersionId && !nextAnalysisRunId) {
    if (existing) await ctx.db.delete(existing._id)
  } else if (existing) {
    await ctx.db.patch(existing._id, { strategyVersionId, analysisRunId: nextAnalysisRunId })
  } else {
    await ctx.db.insert('planStrategySelections', { owner, planId, strategyVersionId, analysisRunId: nextAnalysisRunId })
  }
  const revision = plan.revision + 1
  await ctx.db.patch(planId, { revision, updatedAt: Date.now() })
  return { revision, analysisRunId }
} })

export const saveReviewDraft = mutation({ args: { planId: v.id('executionPlans'), analysisRunId: v.id('planAnalysisRuns'), expectedRevision: v.number(), suggestions: chartAnalysisSuggestions }, handler: async (ctx, { planId, analysisRunId, expectedRevision, suggestions }) => {
  const owner = await requireOwner(ctx)
  const plan = await ctx.db.get(planId)
  const analysis = await ctx.db.get(analysisRunId)
  if (!plan || !analysis || !belongsTo(plan.owner, owner) || !belongsTo(analysis.owner, owner) || analysis.planId !== planId || plan.status !== 'draft' || plan.workflowStage !== 'ai_review') throw new Error('Chart review not found')
  if (plan.revision !== expectedRevision) throw new Error('This review changed in another session. Reload it before saving.')
  const selection = await ctx.db.query('planStrategySelections').withIndex('by_plan', (q) => q.eq('planId', planId)).unique()
  if (!selection || !belongsTo(selection.owner, owner) || selection.analysisRunId !== analysisRunId || (analysis.reviewState ?? 'accepted') !== 'needs_review') throw new Error('This analysis is no longer awaiting review.')
  const reviewedSuggestions = parseChartAnalysis(suggestions)
  const revision = plan.revision + 1
  await ctx.db.patch(analysisRunId, { reviewedSuggestions })
  await ctx.db.patch(planId, { revision, updatedAt: Date.now() })
  return revision
} })

export const dismissReview = mutation({ args: { planId: v.id('executionPlans'), analysisRunId: v.id('planAnalysisRuns'), expectedRevision: v.number() }, handler: async (ctx, { planId, analysisRunId, expectedRevision }) => {
  const owner = await requireOwner(ctx)
  const plan = await ctx.db.get(planId)
  const analysis = await ctx.db.get(analysisRunId)
  if (!plan || !analysis || !belongsTo(plan.owner, owner) || !belongsTo(analysis.owner, owner) || analysis.planId !== planId || plan.status !== 'draft' || plan.workflowStage !== 'ai_review') throw new Error('Chart review not found')
  if (plan.revision !== expectedRevision) throw new Error('This review changed in another session. Reload it before dismissing.')
  const selection = await ctx.db.query('planStrategySelections').withIndex('by_plan', (q) => q.eq('planId', planId)).unique()
  if (!selection || !belongsTo(selection.owner, owner) || selection.analysisRunId !== analysisRunId || (analysis.reviewState ?? 'accepted') !== 'needs_review') throw new Error('This analysis is no longer awaiting review.')
  const now = Date.now()
  await ctx.db.patch(analysisRunId, { reviewState: 'dismissed', reviewedAt: now })
  await ctx.db.patch(planId, { revision: plan.revision + 1, updatedAt: now })
  return plan.revision + 1
} })

export const reserveUpload = internalMutation({ args: { owner: v.string(), planId: v.id('executionPlans'), uploadObjectKey: v.string(), objectKey: v.string(), previewObjectKey: v.string(), mimeType: v.union(v.literal('image/png'), v.literal('image/jpeg'), v.literal('image/webp')) }, handler: async (ctx, { owner, planId, uploadObjectKey, objectKey, previewObjectKey, mimeType }) => {
  const plan = await ctx.db.get(planId)
  if (!plan || !belongsTo(plan.owner, owner) || plan.status !== 'draft') throw new Error('Draft plan not found')
  const now = Date.now()
  const pending = await ctx.db.query('pendingPlanUploads').withIndex('by_plan', (q) => q.eq('planId', planId)).collect()
  if (pending.filter((row) => row.expiresAt > now && belongsTo(row.owner, owner)).length >= 5) throw new Error('Finish or wait for an existing upload before starting another.')
  const reservationId = await ctx.db.insert('pendingPlanUploads', { owner, planId, uploadObjectKey, objectKey, previewObjectKey, mimeType, createdAt: now, expiresAt: now + UPLOAD_RESERVATION_MS })
  await ctx.scheduler.runAt(now + UPLOAD_STAGING_CLEANUP_MS, (internal as any).planImages.cleanupStagedUpload, { uploadObjectKey })
  await ctx.scheduler.runAt(now + UPLOAD_RESERVATION_MS, (internal as any).planImages.cleanupExpiredUpload, { reservationId })
  return reservationId
} })

export const uploadContext = internalQuery({ args: { owner: v.string(), planId: v.id('executionPlans'), reservationId: v.id('pendingPlanUploads') }, handler: async (ctx, { owner, planId, reservationId }) => {
  const reservation = await ctx.db.get(reservationId)
  const plan = await ctx.db.get(planId)
  if (!reservation || !belongsTo(reservation.owner, owner) || reservation.planId !== planId || !reservation.uploadObjectKey || !reservation.objectKey || !reservation.previewObjectKey || !reservation.mimeType || !plan || !belongsTo(plan.owner, owner)) return null
  return { uploadObjectKey: reservation.uploadObjectKey, objectKey: reservation.objectKey, previewObjectKey: reservation.previewObjectKey, mimeType: reservation.mimeType, expiresAt: reservation.expiresAt, planStatus: plan.status }
} })

export const discardUpload = internalMutation({ args: { owner: v.string(), planId: v.id('executionPlans'), reservationId: v.id('pendingPlanUploads') }, handler: async (ctx, { owner, planId, reservationId }) => {
  const reservation = await ctx.db.get(reservationId)
  if (reservation && belongsTo(reservation.owner, owner) && reservation.planId === planId) await ctx.db.delete(reservationId)
} })

export const findAttachedUpload = internalQuery({ args: { owner: v.string(), planId: v.id('executionPlans'), objectKey: v.string(), previewObjectKey: v.string() }, handler: async (ctx, { owner, planId, objectKey, previewObjectKey }) => {
  const images = await ctx.db.query('planImages').withIndex('by_plan', (q) => q.eq('planId', planId)).collect()
  const image = images.find((row) => belongsTo(row.owner, owner) && row.objectKey === objectKey && row.previewObjectKey === previewObjectKey)
  return image ? { imageId: image._id } : null
} })

export const expiredUploadContext = internalQuery({ args: { reservationId: v.id('pendingPlanUploads') }, handler: async (ctx, { reservationId }) => {
  const reservation = await ctx.db.get(reservationId)
  return reservation && reservation.expiresAt <= Date.now() ? { uploadObjectKey: reservation.uploadObjectKey, objectKey: reservation.objectKey, previewObjectKey: reservation.previewObjectKey } : null
} })

export const clearExpiredUpload = internalMutation({ args: { reservationId: v.id('pendingPlanUploads') }, handler: async (ctx, { reservationId }) => {
  const reservation = await ctx.db.get(reservationId)
  if (reservation && reservation.expiresAt <= Date.now()) await ctx.db.delete(reservationId)
} })

export const cleanupExpiredUpload = internalAction({ args: { reservationId: v.id('pendingPlanUploads') }, handler: async (ctx, { reservationId }) => {
  const refs: any = (internal as any).planImages
  const expired = await ctx.runQuery(refs.expiredUploadContext, { reservationId }) as { uploadObjectKey?: string; objectKey?: string; previewObjectKey?: string } | null
  if (!expired) return
  const keys = [expired.uploadObjectKey, expired.previewObjectKey, expired.objectKey].filter((key): key is string => Boolean(key))
  await Promise.all(keys.map(deletePrivateImage))
  await ctx.runMutation(refs.clearExpiredUpload, { reservationId })
} })

export const cleanupStagedUpload = internalAction({ args: { uploadObjectKey: v.string() }, handler: async (_ctx, { uploadObjectKey }) => {
  await deletePrivateImage(uploadObjectKey)
} })

export const attachUpload = internalMutation({ args: { owner: v.string(), planId: v.id('executionPlans'), reservationId: v.id('pendingPlanUploads'), objectKey: v.string(), previewObjectKey: v.string(), mimeType: v.union(v.literal('image/png'), v.literal('image/jpeg'), v.literal('image/webp')), size: v.number() }, handler: async (ctx, { owner, planId, reservationId, objectKey, previewObjectKey, mimeType, size }) => {
  const reservation = await ctx.db.get(reservationId)
  if (!reservation || !belongsTo(reservation.owner, owner) || reservation.planId !== planId || reservation.objectKey !== objectKey || reservation.previewObjectKey !== previewObjectKey || reservation.mimeType !== mimeType) throw new Error('Upload reservation not found')
  const images = await ctx.db.query('planImages').withIndex('by_plan', (q) => q.eq('planId', planId)).collect()
  const plan = await ctx.db.get(planId)
  if (!plan || !belongsTo(plan.owner, owner) || plan.status !== 'draft') throw new Error('Draft plan not found')
  if (reservation.expiresAt <= Date.now()) throw new Error('Upload expired. Choose the chart again.')
  if (size <= 0 || size > MAX_IMAGE_BYTES) throw new Error('Choose a PNG, JPEG, or WebP chart image smaller than 8 MB.')
  if (images.filter((image) => belongsTo(image.owner, owner)).length >= 5) throw new Error('A draft can have at most five images.')
  const imageId = await ctx.db.insert('planImages', { owner, planId, objectKey, previewObjectKey, mimeType, size, createdAt: Date.now() })
  await ctx.db.delete(reservationId)
  return { imageId }
} })

export const createUploadUrl = action({ args: { planId: v.id('executionPlans'), mimeType: v.union(v.literal('image/png'), v.literal('image/jpeg'), v.literal('image/webp')) }, handler: async (ctx, { planId, mimeType }) => {
  const owner = await requireOwner(ctx)
  const refs: any = (internal as any).planImages
  const keys = newImageObjectKeys('plan', String(planId))
  const uploadUrl = await signImageUpload(keys.uploadObjectKey, mimeType)
  const reservationId: import('./_generated/dataModel').Id<'pendingPlanUploads'> = await ctx.runMutation(refs.reserveUpload, { owner, planId, ...keys, mimeType })
  return { uploadUrl, reservationId }
} })

export const add = action({ args: { planId: v.id('executionPlans'), reservationId: v.id('pendingPlanUploads'), previewBase64: v.string() }, handler: async (ctx, { planId, reservationId, previewBase64 }) => {
  const owner = await requireOwner(ctx)
  const refs: any = (internal as any).planImages
  const reservation = await ctx.runQuery(refs.uploadContext, { owner, planId, reservationId }) as { uploadObjectKey: string; objectKey: string; previewObjectKey: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; expiresAt: number; planStatus: string } | null
  if (!reservation) throw new Error('Upload reservation not found')
  const cleanup = async () => {
    const results = await Promise.allSettled([deletePrivateImage(reservation.uploadObjectKey), deletePrivateImage(reservation.objectKey), deletePrivateImage(reservation.previewObjectKey)])
    if (results.every((result) => result.status === 'fulfilled')) await ctx.runMutation(refs.discardUpload, { owner, planId, reservationId })
  }
  try {
    if (reservation.planStatus !== 'draft') throw new Error('Draft plan not found')
    if (reservation.expiresAt <= Date.now()) throw new Error('Upload expired. Choose the chart again.')
    if (previewBase64.length > 620_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(previewBase64)) throw new Error('Could not prepare the chart preview. Please choose it again.')
    let previewBytes: Uint8Array
    try { previewBytes = Uint8Array.from(atob(previewBase64), (character) => character.charCodeAt(0)) } catch { throw new Error('Could not prepare the chart preview. Please choose it again.') }
    if (previewBytes.length > MAX_PREVIEW_BYTES || previewBytes.length < 3 || previewBytes[0] !== 0xff || previewBytes[1] !== 0xd8 || previewBytes[2] !== 0xff) throw new Error('Could not prepare the chart preview. Please choose it again.')
    const original = await getPrivateImage(reservation.uploadObjectKey, MAX_IMAGE_BYTES)
    if (!original || original.contentType !== reservation.mimeType || !hasImageSignature(original.bytes, original.contentType)) throw new Error('The selected file is not a supported image.')
    await putPrivateImage(reservation.objectKey, reservation.mimeType, original.bytes)
    await putPrivateImage(reservation.previewObjectKey, 'image/jpeg', previewBytes)
    await deletePrivateImage(reservation.uploadObjectKey)
    const attached = await ctx.runMutation(refs.attachUpload, { owner, planId, reservationId, objectKey: reservation.objectKey, previewObjectKey: reservation.previewObjectKey, mimeType: reservation.mimeType, size: original.size }) as { imageId: import('./_generated/dataModel').Id<'planImages'> }
    return attached
  } catch (error) {
    const attached = await ctx.runQuery(refs.findAttachedUpload, { owner, planId, objectKey: reservation.objectKey, previewObjectKey: reservation.previewObjectKey }) as { imageId: import('./_generated/dataModel').Id<'planImages'> } | null
    if (attached) return attached
    await cleanup()
    throw error
  }
} })

export const deleteRemovedObjects = internalAction({ args: { objectKeys: v.array(v.string()) }, handler: async (_ctx, { objectKeys }) => {
  await Promise.all(objectKeys.map(deletePrivateImage))
} })

export const remove = mutation({ args: { imageId: v.id('planImages') }, handler: async (ctx, { imageId }) => {
  const owner = await requireOwner(ctx)
  const image = await ctx.db.get(imageId)
  const plan = image && await ctx.db.get(image.planId)
  if (!image || !plan || !belongsTo(image.owner, owner) || !belongsTo(plan.owner, owner) || plan.status !== 'draft') throw new Error('Draft image not found')
  const objectKeys = [image.previewObjectKey, image.objectKey].filter((key): key is string => Boolean(key))
  if (objectKeys.length) await ctx.scheduler.runAfter(0, (internal as any).planImages.deleteRemovedObjects, { objectKeys })
  if (image.storageId) await ctx.storage.delete(image.storageId)
  if (image.previewStorageId) await ctx.storage.delete(image.previewStorageId)
  const analyses = await ctx.db.query('planAnalysisRuns').withIndex('by_plan', (q) => q.eq('planId', plan._id)).collect()
  const removedAnalysisIds = new Set(analyses.filter((analysis) => analysis.imageId === imageId && belongsTo(analysis.owner, owner)).map((analysis) => analysis._id))
  for (const analysisId of removedAnalysisIds) await ctx.db.delete(analysisId)
  const selection = await ctx.db.query('planStrategySelections').withIndex('by_plan', (q) => q.eq('planId', plan._id)).unique()
  if (selection && belongsTo(selection.owner, owner) && selection.analysisRunId && removedAnalysisIds.has(selection.analysisRunId)) {
    if (selection.strategyVersionId) await ctx.db.patch(selection._id, { analysisRunId: undefined })
    else await ctx.db.delete(selection._id)
  }
  await ctx.db.delete(imageId)
} })

export const owned = internalQuery({ args: { owner: v.string(), imageId: v.id('planImages') }, handler: async (ctx, { owner, imageId }) => {
  const image = await ctx.db.get(imageId)
  const plan = image && await ctx.db.get(image.planId)
  return image && plan && belongsTo(image.owner, owner) && belongsTo(plan.owner, owner) ? { storageId: image.storageId, previewStorageId: image.previewStorageId, objectKey: image.objectKey, previewObjectKey: image.previewObjectKey, mimeType: image.mimeType, size: image.size, planId: image.planId, status: plan.status } : null
} })

export const get = action({ args: { imageId: v.id('planImages') }, handler: async (ctx, { imageId }): Promise<string | null> => {
  const owner = await requireOwner(ctx)
  const image = await ctx.runQuery((internal as any).planImages.owned, { owner, imageId }) as { previewStorageId?: import('./_generated/dataModel').Id<'_storage'>; previewObjectKey?: string } | null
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

export const strategyContext = internalQuery({ args: { owner: v.string(), versionId: v.id('strategyVersions') }, handler: async (ctx, { owner, versionId }) => {
  const version = await ctx.db.get(versionId)
  const strategy = version && await ctx.db.get(version.strategyId)
  if (!version || !strategy || !belongsTo(version.owner, owner) || !belongsTo(strategy.owner, owner)) throw new Error('Strategy version not found')
  return { name: version.name, description: version.description, rules: version.rules, signals: version.signals, version: version.version }
} })

export const analyze = action({ args: { imageId: v.id('planImages'), strategyVersionId: v.optional(v.id('strategyVersions')), provider: v.string(), model: v.string() }, handler: async (ctx, { imageId, strategyVersionId, provider, model }) => {
  const owner = await requireOwner(ctx)
  const refs = (internal as any).planImages
  const providerDetails = chartAnalysisProvider(provider)
  if (!providerDetails || !supportsChartAnalysisProvider(provider, model)) throw new Error('That chart analysis provider or model is not configured.')
  const image = await ctx.runQuery(refs.owned, { owner, imageId }) as { storageId?: import('./_generated/dataModel').Id<'_storage'>; objectKey?: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; size: number; planId: import('./_generated/dataModel').Id<'executionPlans'>; status: string } | null
  if (!image || image.status !== 'draft') throw new Error('Plan image not found in an editable draft')
  const strategy = strategyVersionId ? await ctx.runQuery(refs.strategyContext, { owner, versionId: strategyVersionId }) : null
  const keyRecord = providerDetails.credentialScope === 'super_admin'
    ? await ctx.runQuery((internal as any).aiCalibration.readProviderKeyInternal, { provider }) as { ciphertext: string; iv: string } | null
    : await ctx.runQuery((internal as any).providerKeys.readInternal, { owner, provider }) as { ciphertext: string; iv: string } | null
  if (!keyRecord) throw new Error(providerDetails.credentialScope === 'super_admin' ? 'OpenRouter is not configured yet. Ask the SidePrint super-admin to add its key in AI Calibration.' : `Add a ${providerDetails.label} API key in Settings first.`)
  let key: string
  try { key = await decryptKey({ ...keyRecord, owner: providerDetails.credentialScope === 'super_admin' ? 'system' : owner, provider }) }
  catch { throw new Error('The provider key could not be decrypted. Check the server encryption configuration.') }
  const blob = image.objectKey ? await getPrivateImage(image.objectKey, MAX_IMAGE_BYTES) : image.storageId ? await ctx.storage.get(image.storageId) : null
  if (!blob) throw new Error('Plan image is unavailable')
  let bytes: Uint8Array
  if ('contentType' in blob) {
    if (blob.contentType !== image.mimeType || blob.size !== image.size || blob.size > MAX_IMAGE_BYTES) throw new Error('Plan image is unavailable')
    bytes = blob.bytes
  } else {
    if (blob.type !== image.mimeType || blob.size !== image.size || blob.size > MAX_IMAGE_BYTES) throw new Error('Plan image is unavailable')
    bytes = new Uint8Array(await blob.arrayBuffer())
  }
  const recordUsage = (args: { model: string; status: 'completed' | 'failed'; usage?: ReturnType<typeof parseChartAnalysisUsage> }) => ctx.runMutation((internal as any).aiCalibration.recordUsageInternal, { provider, ...args })
  try {
    const result = await analyzeChart(provider, model, { image: bytes, mimeType: image.mimeType, strategy: strategy ?? undefined, apiKey: key })
    const servedModel = result.servedModel ?? model
    await recordUsage({ model: servedModel, status: 'completed', usage: result.usage })
    return { provider, model: servedModel, suggestions: result.suggestions, usage: result.usage }
  } catch (error) {
    const usage = error instanceof ChartAnalysisProviderError ? error.usage : undefined
    await recordUsage({ model, status: 'failed', usage })
    if (error instanceof ChartAnalysisProviderError) throw new Error(error.message)
    throw new Error('Chart analysis failed. Your manual plan remains available.')
  }
} })

function hasImageSignature(bytes: Uint8Array, mimeType: string) {
  if (mimeType === 'image/png') return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  if (mimeType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (mimeType === 'image/webp') return bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  return false
}
