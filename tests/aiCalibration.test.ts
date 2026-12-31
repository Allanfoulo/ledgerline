import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canAccessCalibration, requireSuperAdminAction, verifySuperAdminInternal } from '../convex/adminAuth'
import { configuration, deleteProviderKeyInternal, recordUsageInternal, removeOpenRouterKey, saveOpenRouterKey, usageSummary, writeProviderKeyInternal } from '../convex/aiCalibration'
import { decryptKey } from '../convex/providerKeys'

type Row = Record<string, any> & { _id: string; _table: string }

function context(subject: string | null, email?: string, seed: Array<{ table: string; id: string; value: Record<string, unknown> }> = []) {
  const rows = new Map<string, Row>()
  for (const item of seed) rows.set(item.id, { ...item.value, _id: item.id, _table: item.table })
  if (email && subject) rows.set(subject.split('|')[0], { _id: subject.split('|')[0], _table: 'users', email })
  let nextId = 0
  const ctx: any = {
    auth: { getUserIdentity: async () => subject ? { subject } : null },
    db: {
      get: async (id: string) => rows.get(id) ?? null,
      query: (table: string) => ({ withIndex: (_name: string, callback: (query: any) => unknown) => {
        const conditions: Array<{ field: string; value: unknown }> = []
        const query = { eq: (field: string, value: unknown) => { conditions.push({ field, value }); return query } }
        callback(query)
        const matches = () => [...rows.values()].filter((row) => row._table === table && conditions.every(({ field, value }) => row[field] === value))
        const result = {
          unique: async () => { const found = matches(); if (found.length > 1) throw new Error('Expected a unique row'); return found[0] ?? null },
          order: (_direction: 'asc' | 'desc') => ({ take: async (limit: number) => matches().sort((a, b) => b.createdAt - a.createdAt).slice(0, limit) }),
        }
        return { ...result, collect: async () => matches() }
      } }),
      insert: async (table: string, value: Record<string, unknown>) => {
        const id = `${table}-${++nextId}`
        rows.set(id, { ...value, _id: id, _table: table })
        return id
      },
      patch: async (id: string, value: Record<string, unknown>) => { const row = rows.get(id); if (!row) throw new Error('Not found'); rows.set(id, { ...row, ...value, _id: id, _table: row._table }) },
      delete: async (id: string) => { rows.delete(id) },
    },
  }
  ctx.runQuery = async (_reference: unknown, args: unknown) => (verifySuperAdminInternal as any)._handler(ctx, args)
  ctx.runMutation = async (_reference: unknown, args: any) => args.ciphertext
    ? (writeProviderKeyInternal as any)._handler(ctx, args)
    : (deleteProviderKeyInternal as any)._handler(ctx, args)
  return { ctx, rows }
}

test('calibration access compares the authenticated stored email and rejects non-admins', async () => {
  const previous = process.env.SUPER_ADMIN_EMAIL
  process.env.SUPER_ADMIN_EMAIL = ' Owner@Example.com '
  try {
    assert.equal(await (canAccessCalibration as any)._handler(context(null).ctx, {}), false)
    assert.equal(await (canAccessCalibration as any)._handler(context('user-b|session', 'someone@example.com').ctx, {}), false)
    const admin = context('user-a|session', 'owner@example.com')
    assert.equal(await (canAccessCalibration as any)._handler(admin.ctx, {}), true)
    await assert.rejects(() => requireSuperAdminAction(context('user-b|session', 'someone@example.com').ctx), /Super-admin access required/)
  } finally {
    if (previous === undefined) delete process.env.SUPER_ADMIN_EMAIL
    else process.env.SUPER_ADMIN_EMAIL = previous
  }
})

test('OpenRouter key validation preserves the old credential and never returns plaintext', async () => {
  const previousEmail = process.env.SUPER_ADMIN_EMAIL
  const previousEncryptionKey = process.env.JOURNAL_ENCRYPTION_KEY
  const previousFetch = globalThis.fetch
  const secret = 'test-openrouter-key-123456'
  process.env.SUPER_ADMIN_EMAIL = 'owner@example.com'
  process.env.JOURNAL_ENCRYPTION_KEY = new Uint8Array(32).fill(7).reduce((hex, value) => hex + value.toString(16).padStart(2, '0'), '')
  const admin = context('admin-user|session', 'OWNER@example.com')
  let valid = true
  let fetchCalls = 0
  globalThis.fetch = (async () => {
    fetchCalls++
    return valid
      ? new Response(JSON.stringify({ data: { label: 'private external label', usage: 0.12, usage_daily: 0.02, usage_weekly: 0.08, usage_monthly: 0.12, limit: 4, limit_remaining: 3.88 } }), { status: 200 })
      : new Response(JSON.stringify({ error: { message: 'do not return this provider body' } }), { status: 401 })
  }) as typeof fetch
  try {
    const saved = await (saveOpenRouterKey as any)._handler(admin.ctx, { key: secret })
    assert.equal(saved.keyLabel, 'OpenRouter key ending 3456')
    assert.equal(saved.usage.usageDaily, 0.02)
    assert.doesNotMatch(JSON.stringify(saved), new RegExp(secret))
    assert.doesNotMatch(JSON.stringify([...admin.rows.values()].filter((row) => row._table === 'sharedProviderKeys')), new RegExp(secret))
    const stored = [...admin.rows.values()].find((row) => row._table === 'sharedProviderKeys')!
    assert.equal(await decryptKey({ owner: 'system', provider: 'openrouter', ciphertext: stored.ciphertext, iv: stored.iv }), secret)
    assert.deepEqual(await (configuration as any)._handler(admin.ctx, {}), { configured: true, keyLabel: 'OpenRouter key ending 3456', updatedAt: stored.updatedAt, lastValidatedAt: stored.lastValidatedAt, model: 'openai/gpt-5.6-luna' })

    const previousCiphertext = stored.ciphertext
    valid = false
    await assert.rejects(() => (saveOpenRouterKey as any)._handler(admin.ctx, { key: 'invalid-new-key' }), /rejected this key/)
    assert.equal([...admin.rows.values()].find((row) => row._table === 'sharedProviderKeys')?.ciphertext, previousCiphertext)

    globalThis.fetch = (async () => new Response(JSON.stringify({ data: { is_management_key: true } }), { status: 200 })) as typeof fetch
    await assert.rejects(() => (saveOpenRouterKey as any)._handler(admin.ctx, { key: 'management-key' }), /Management and provisioning keys cannot run chart analysis/)
    assert.equal([...admin.rows.values()].find((row) => row._table === 'sharedProviderKeys')?.ciphertext, previousCiphertext)

    const nonAdmin = context('other-user|session', 'other@example.com')
    const callsBeforeUnauthorized = fetchCalls
    await assert.rejects(() => (saveOpenRouterKey as any)._handler(nonAdmin.ctx, { key: 'unauthorized-key' }), /Super-admin access required/)
    await assert.rejects(() => (usageSummary as any)._handler(nonAdmin.ctx, {}), /Super-admin access required/)
    assert.equal(fetchCalls, callsBeforeUnauthorized)
    assert.equal([...nonAdmin.rows.values()].some((row) => row._table === 'sharedProviderKeys'), false)

    await (removeOpenRouterKey as any)._handler(admin.ctx, {})
    assert.equal([...admin.rows.values()].some((row) => row._table === 'sharedProviderKeys'), false)
  } finally {
    globalThis.fetch = previousFetch
    if (previousEmail === undefined) delete process.env.SUPER_ADMIN_EMAIL
    else process.env.SUPER_ADMIN_EMAIL = previousEmail
    if (previousEncryptionKey === undefined) delete process.env.JOURNAL_ENCRYPTION_KEY
    else process.env.JOURNAL_ENCRYPTION_KEY = previousEncryptionKey
  }
})

test('usage totals preserve per-metric coverage and recent runs remain admin-only', async () => {
  const previous = process.env.SUPER_ADMIN_EMAIL
  process.env.SUPER_ADMIN_EMAIL = 'owner@example.com'
  const admin = context('admin-user|session', 'owner@example.com')
  try {
    await (recordUsageInternal as any)._handler(admin.ctx, { provider: 'openrouter', model: 'openai/gpt-5.6-luna', status: 'completed', usage: { inputTokens: 120, outputTokens: 28, totalTokens: 148, costUsd: 0.0002, generationId: 'gen-a' } })
    await (recordUsageInternal as any)._handler(admin.ctx, { provider: 'openrouter', model: 'openai/gpt-5.6-luna', status: 'failed', usage: { inputTokens: 5 } })
    const result = await (usageSummary as any)._handler(admin.ctx, {})
    assert.equal(result.totals.completedRequests, 1)
    assert.equal(result.totals.failedRequests, 1)
    assert.equal(result.totals.inputTokens, 125)
    assert.equal(result.totals.inputTokenReportedRequests, 2)
    assert.equal(result.totals.totalTokens, 148)
    assert.equal(result.totals.totalTokenReportedRequests, 1)
    assert.equal(result.totals.costReportedRequests, 1)
    assert.equal(result.recent.find((run: any) => run.usage?.generationId === 'gen-a')?.usage.generationId, 'gen-a')
    assert.equal(result.recent.find((run: any) => run.status === 'failed')?.usage.inputTokens, 5)
  } finally {
    if (previous === undefined) delete process.env.SUPER_ADMIN_EMAIL
    else process.env.SUPER_ADMIN_EMAIL = previous
  }
})
