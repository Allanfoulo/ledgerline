import { v } from 'convex/values'
import { internal } from './_generated/api'
import { action, internalMutation, internalQuery, query } from './_generated/server'
import { requireSuperAdmin, requireSuperAdminAction } from './adminAuth'
import { decryptKey, encryptKey } from './providerKeys'
import { OPENROUTER_MODEL_ID, OPENROUTER_PROVIDER_ID } from './chartAnalysisProviders'
import { chartAnalysisUsage } from './planValidators'
import { parseChartAnalysisUsage } from '../src/domain/chartAnalysis'

type OpenRouterUsageSnapshot = {
  usage?: number
  usageDaily?: number
  usageWeekly?: number
  usageMonthly?: number
  byokUsage?: number
  byokUsageDaily?: number
  byokUsageWeekly?: number
  byokUsageMonthly?: number
  limit?: number
  limitRemaining?: number
  limitReset?: string
  resetAt?: string
  effectiveBudget?: number
  effectiveBudgetSpent?: number
  effectiveBudgetRemaining?: number
  effectiveBudgetReset?: string
  effectiveBudgetResetAt?: string
  isFreeTier?: boolean
  fetchedAt: number
}

const emptyTotals = (provider: string) => ({
  provider, completedRequests: 0, failedRequests: 0, usageReportedRequests: 0,
  tokenReportedRequests: 0, inputTokenReportedRequests: 0, outputTokenReportedRequests: 0,
  totalTokenReportedRequests: 0, costReportedRequests: 0, inputTokens: 0,
  outputTokens: 0, totalTokens: 0, costUsd: 0, updatedAt: 0,
})

function optionalNonnegativeNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function optionalString(value: unknown) {
  return typeof value === 'string' && value.length <= 80 ? value : undefined
}

async function readKeyInfo(apiKey: string): Promise<OpenRouterUsageSnapshot> {
  let response: Response
  try {
    response = await fetch('https://openrouter.ai/api/v1/key', {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new Error('OpenRouter could not be reached. Check the connection and try again.')
  }
  if (response.status === 401 || response.status === 403) throw new Error('OpenRouter rejected this key. Check that it is an API key with inference access.')
  if (!response.ok) throw new Error(`OpenRouter could not validate this key (HTTP ${response.status}). Try again later.`)
  let payload: any
  try { payload = await readJsonWithLimit(response, 32_000) } catch { throw new Error('OpenRouter returned an invalid key status response.') }
  const data = payload?.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('OpenRouter returned an invalid key status response.')
  if (data.is_management_key === true || data.is_provisioning_key === true) throw new Error('Use an OpenRouter inference API key. Management and provisioning keys cannot run chart analysis.')
  const budget = data.effective_budget && typeof data.effective_budget === 'object' ? data.effective_budget : undefined
  return {
    usage: optionalNonnegativeNumber(data.usage),
    usageDaily: optionalNonnegativeNumber(data.usage_daily),
    usageWeekly: optionalNonnegativeNumber(data.usage_weekly),
    usageMonthly: optionalNonnegativeNumber(data.usage_monthly),
    byokUsage: optionalNonnegativeNumber(data.byok_usage),
    byokUsageDaily: optionalNonnegativeNumber(data.byok_usage_daily),
    byokUsageWeekly: optionalNonnegativeNumber(data.byok_usage_weekly),
    byokUsageMonthly: optionalNonnegativeNumber(data.byok_usage_monthly),
    limit: optionalNonnegativeNumber(data.limit),
    limitRemaining: optionalNonnegativeNumber(data.limit_remaining),
    limitReset: optionalString(data.limit_reset),
    effectiveBudget: optionalNonnegativeNumber(budget?.limit_usd),
    effectiveBudgetSpent: optionalNonnegativeNumber(budget?.spend_usd),
    effectiveBudgetRemaining: optionalNonnegativeNumber(budget?.remaining_usd),
    effectiveBudgetReset: optionalString(budget?.reset_interval),
    effectiveBudgetResetAt: optionalString(budget?.resets_at),
    resetAt: optionalString(data.resets_at),
    isFreeTier: typeof data.is_free_tier === 'boolean' ? data.is_free_tier : undefined,
    fetchedAt: Date.now(),
  }
}

async function readJsonWithLimit(response: Response, maximumBytes: number): Promise<unknown> {
  if (!response.body) throw new Error('Response body is missing')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > maximumBytes) {
      await reader.cancel()
      throw new Error('Response is too large')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return JSON.parse(new TextDecoder().decode(bytes))
}

export const configuration = query({ args: {}, handler: async (ctx) => {
  await requireSuperAdmin(ctx)
  const key = await ctx.db.query('sharedProviderKeys').withIndex('by_provider', (q) => q.eq('provider', OPENROUTER_PROVIDER_ID)).unique()
  return {
    configured: !!key,
    keyLabel: key?.label,
    updatedAt: key?.updatedAt,
    lastValidatedAt: key?.lastValidatedAt,
    model: OPENROUTER_MODEL_ID,
  }
} })

export const usageSummary = query({ args: {}, handler: async (ctx) => {
  await requireSuperAdmin(ctx)
  const [totals, recent] = await Promise.all([
    ctx.db.query('aiUsageTotals').withIndex('by_provider', (q) => q.eq('provider', OPENROUTER_PROVIDER_ID)).unique(),
    ctx.db.query('aiUsageEvents').withIndex('by_provider_created_at', (q) => q.eq('provider', OPENROUTER_PROVIDER_ID)).order('desc').take(50),
  ])
  return {
    totals: totals ?? emptyTotals(OPENROUTER_PROVIDER_ID),
    recent: recent.map(({ _id, model, status, usage, createdAt }) => ({ id: _id, model, status, usage, createdAt })),
  }
} })

export const openRouterUsage = action({ args: {}, handler: async (ctx) => {
  await requireSuperAdminAction(ctx)
  const keyRow = await ctx.runQuery((internal as any).aiCalibration.readProviderKeyInternal, { provider: OPENROUTER_PROVIDER_ID }) as { ciphertext: string; iv: string } | null
  if (!keyRow) throw new Error('Add an OpenRouter API key before refreshing usage.')
  let apiKey: string
  try { apiKey = await decryptKey({ ...keyRow, owner: 'system', provider: OPENROUTER_PROVIDER_ID }) }
  catch { throw new Error('The OpenRouter key could not be decrypted. Check the server encryption configuration.') }
  return await readKeyInfo(apiKey)
} })

export const saveOpenRouterKey = action({ args: { key: v.string() }, handler: async (ctx, { key }) => {
  const updatedBy = await requireSuperAdminAction(ctx)
  const trimmed = key.trim()
  if (!trimmed || trimmed.length > 512) throw new Error('Enter a valid OpenRouter API key.')
  const verified = await readKeyInfo(trimmed)
  const encrypted = await encryptKey('system', OPENROUTER_PROVIDER_ID, trimmed)
  const now = Date.now()
  const keyLabel = `OpenRouter key ending ${trimmed.slice(-4)}`
  await ctx.runMutation((internal as any).aiCalibration.writeProviderKeyInternal, { provider: OPENROUTER_PROVIDER_ID, ...encrypted, label: keyLabel, updatedBy, updatedAt: now, lastValidatedAt: verified.fetchedAt })
  return { keyLabel, lastValidatedAt: verified.fetchedAt, usage: verified }
} })

export const removeOpenRouterKey = action({ args: {}, handler: async (ctx) => {
  await requireSuperAdminAction(ctx)
  await ctx.runMutation((internal as any).aiCalibration.deleteProviderKeyInternal, { provider: OPENROUTER_PROVIDER_ID })
  return { removed: true }
} })

export const readProviderKeyInternal = internalQuery({ args: { provider: v.string() }, handler: async (ctx, { provider }) => {
  if (provider !== OPENROUTER_PROVIDER_ID) return null
  const key = await ctx.db.query('sharedProviderKeys').withIndex('by_provider', (q) => q.eq('provider', provider)).unique()
  return key ? { ciphertext: key.ciphertext, iv: key.iv } : null
} })

export const writeProviderKeyInternal = internalMutation({ args: { provider: v.string(), ciphertext: v.string(), iv: v.string(), label: v.string(), updatedBy: v.string(), updatedAt: v.number(), lastValidatedAt: v.number() }, handler: async (ctx, args) => {
  if (args.provider !== OPENROUTER_PROVIDER_ID) throw new Error('Unsupported shared provider key.')
  const current = await ctx.db.query('sharedProviderKeys').withIndex('by_provider', (q) => q.eq('provider', args.provider)).unique()
  if (current) await ctx.db.patch(current._id, args)
  else await ctx.db.insert('sharedProviderKeys', args)
} })

export const deleteProviderKeyInternal = internalMutation({ args: { provider: v.string() }, handler: async (ctx, { provider }) => {
  if (provider !== OPENROUTER_PROVIDER_ID) throw new Error('Unsupported shared provider key.')
  const current = await ctx.db.query('sharedProviderKeys').withIndex('by_provider', (q) => q.eq('provider', provider)).unique()
  if (current) await ctx.db.delete(current._id)
} })

export const recordUsageInternal = internalMutation({ args: { provider: v.string(), model: v.string(), status: v.union(v.literal('completed'), v.literal('failed')), usage: v.optional(chartAnalysisUsage) }, handler: async (ctx, args) => {
  const usage = args.usage ? parseChartAnalysisUsage(args.usage) : undefined
  const now = Date.now()
  await ctx.db.insert('aiUsageEvents', { ...args, usage, createdAt: now })
  const previous = await ctx.db.query('aiUsageTotals').withIndex('by_provider', (q) => q.eq('provider', args.provider)).unique()
  const hasTokens = usage?.inputTokens !== undefined || usage?.outputTokens !== undefined || usage?.totalTokens !== undefined
  const hasTotalTokens = usage?.totalTokens !== undefined || (usage?.inputTokens !== undefined && usage?.outputTokens !== undefined)
  const totals = {
    provider: args.provider,
    completedRequests: (previous?.completedRequests ?? 0) + (args.status === 'completed' ? 1 : 0),
    failedRequests: (previous?.failedRequests ?? 0) + (args.status === 'failed' ? 1 : 0),
    usageReportedRequests: (previous?.usageReportedRequests ?? 0) + (usage ? 1 : 0),
    tokenReportedRequests: (previous?.tokenReportedRequests ?? 0) + (hasTokens ? 1 : 0),
    inputTokenReportedRequests: (previous?.inputTokenReportedRequests ?? 0) + (usage?.inputTokens !== undefined ? 1 : 0),
    outputTokenReportedRequests: (previous?.outputTokenReportedRequests ?? 0) + (usage?.outputTokens !== undefined ? 1 : 0),
    totalTokenReportedRequests: (previous?.totalTokenReportedRequests ?? 0) + (hasTotalTokens ? 1 : 0),
    costReportedRequests: (previous?.costReportedRequests ?? 0) + (usage?.costUsd !== undefined ? 1 : 0),
    inputTokens: (previous?.inputTokens ?? 0) + (usage?.inputTokens ?? 0),
    outputTokens: (previous?.outputTokens ?? 0) + (usage?.outputTokens ?? 0),
    totalTokens: (previous?.totalTokens ?? 0) + (usage?.totalTokens ?? (usage?.inputTokens !== undefined && usage?.outputTokens !== undefined ? usage.inputTokens + usage.outputTokens : 0)),
    costUsd: (previous?.costUsd ?? 0) + (usage?.costUsd ?? 0),
    updatedAt: now,
  }
  if (previous) await ctx.db.patch(previous._id, totals)
  else await ctx.db.insert('aiUsageTotals', totals)
} })
