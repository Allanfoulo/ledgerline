import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addImage,
  attachUpload,
  cleanupExpiredUpload,
  clearExpiredUpload,
  createScreenshotDraft,
  createUploadUrl,
  discardUpload,
  expiredUploadContext,
  findAttachedUpload,
  getImage,
  ownedImage,
  reserveUpload,
  uploadContext,
} from '../convex/postTradeReviews'
import { withR2Mock } from './r2StorageMock'

type Row = Record<string, any> & { _id: string; _table: string }
type Seed = { table: string; id: string; value: Record<string, unknown> }

function memory(subject: string | null = 'user-a', seed: Seed[] = []) {
  const rows = new Map<string, Row>()
  for (const item of seed) rows.set(item.id, { ...item.value, _id: item.id, _table: item.table })
  const scheduled: Array<{ at: number; args: Record<string, unknown> }> = []
  let sequence = 0
  const ctx: any = {
    auth: { getUserIdentity: async () => subject ? { subject } : null },
    db: {
      get: async (id: string) => rows.get(id) ?? null,
      insert: async (table: string, value: Record<string, unknown>) => {
        const id = `${table}-${++sequence}`
        rows.set(id, { ...value, _id: id, _table: table })
        return id
      },
      patch: async (id: string, value: Record<string, unknown>) => {
        const row = rows.get(id)
        if (!row) throw new Error('Not found')
        for (const [key, entry] of Object.entries(value)) {
          if (entry === undefined) delete row[key]
          else row[key] = entry
        }
      },
      delete: async (id: string) => { rows.delete(id) },
      query: (table: string) => ({
        withIndex: (_index: string, callback: (query: any) => unknown) => {
          const filters: Array<[string, 'eq' | 'gte' | 'lt', unknown]> = []
          const query = {
            eq: (field: string, value: unknown) => { filters.push([field, 'eq', value]); return query },
            gte: (field: string, value: unknown) => { filters.push([field, 'gte', value]); return query },
            lt: (field: string, value: unknown) => { filters.push([field, 'lt', value]); return query },
          }
          callback(query)
          const select = () => [...rows.values()].filter((row) => row._table === table && filters.every(([field, operator, value]) => {
            if (operator === 'eq') return row[field] === value
            if (operator === 'gte') return String(row[field]) >= String(value)
            return String(row[field]) < String(value)
          }))
          return {
            collect: async () => select(),
            unique: async () => {
              const found = select()
              if (found.length > 1) throw new Error('Expected one row')
              return found[0] ?? null
            },
          }
        },
      }),
    },
    scheduler: { runAt: async (at: number, _reference: unknown, args: Record<string, unknown>) => { scheduled.push({ at, args }) } },
  }

  ctx.runQuery = async (_reference: unknown, args: any) => {
    if ('imageId' in args) return (ownedImage as any)._handler(ctx, args)
    if ('objectKey' in args) return (findAttachedUpload as any)._handler(ctx, args)
    if ('owner' in args && 'reservationId' in args) return (uploadContext as any)._handler(ctx, args)
    if ('reservationId' in args) return (expiredUploadContext as any)._handler(ctx, args)
    throw new Error('Unexpected internal query in R2 test fixture')
  }
  ctx.runMutation = async (_reference: unknown, args: any) => {
    if ('reservationId' in args && 'objectKey' in args) return (attachUpload as any)._handler(ctx, args)
    if ('owner' in args && 'reservationId' in args) return (discardUpload as any)._handler(ctx, args)
    if ('reservationId' in args) return (clearExpiredUpload as any)._handler(ctx, args)
    return (reserveUpload as any)._handler(ctx, args)
  }

  return { ctx, rows, scheduled, setSubject: (value: string | null) => { subject = value } }
}

function validPng() {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
}

function validJpeg() {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
}

function seedAccount(): Seed[] {
  return [{ table: 'tradingAccounts', id: 'account-a', value: { owner: 'user-a', name: 'Test', currency: 'USD' } }]
}

test('R2 screenshot upload stores original and preview, removes staging, and reads only for the owner', async () => {
  await withR2Mock(async ({ objects, requests }) => {
    const state = memory('user-a', seedAccount())
    const intakeId = await (createScreenshotDraft as any)._handler(state.ctx, { accountId: 'account-a' })
    const upload = await (createUploadUrl as any)._handler(state.ctx, { intakeId, mimeType: 'image/png' })
    const signedUrl = new URL(upload.uploadUrl)
    assert.equal(signedUrl.searchParams.get('X-Amz-Expires'), '300')
    assert.ok(signedUrl.searchParams.has('X-Amz-Signature'))
    assert.equal(state.scheduled.length, 2)

    const original = validPng()
    const staged = await fetch(upload.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: original })
    assert.equal(staged.status, 200)
    const stagePath = signedUrl.pathname
    const originalPath = stagePath.replace(/\/upload$/, '/original')
    const previewPath = stagePath.replace(/\/upload$/, '/preview.jpg')
    const previewBase64 = Buffer.from(validJpeg()).toString('base64')

    const result = await (addImage as any)._handler(state.ctx, { intakeId, reservationId: upload.reservationId, previewBase64 })
    const image = state.rows.get(result.imageId)
    assert.equal(image?.owner, 'user-a')
    assert.equal(image?.intakeId, intakeId)
    assert.equal(image?.objectKey.endsWith('/original'), true)
    assert.equal(image?.previewObjectKey.endsWith('/preview.jpg'), true)
    assert.equal(image?.size, original.length)
    assert.equal(state.rows.has(upload.reservationId), false)
    assert.equal(state.rows.get(intakeId)?.imageId, result.imageId)
    assert.equal(state.rows.get(intakeId)?.revision, 1)
    assert.equal(objects.has(stagePath), false)
    assert.deepEqual(objects.get(originalPath)?.bytes, original)
    assert.deepEqual(objects.get(previewPath)?.bytes, validJpeg())
    assert.ok(requests.some((request) => request.method === 'DELETE' && request.path === stagePath))

    const imageData = await (getImage as any)._handler(state.ctx, { imageId: result.imageId })
    assert.equal(imageData, `data:image/jpeg;base64,${previewBase64}`)
    const readsBeforeForeignAccess = requests.filter((request) => request.method === 'GET').length
    state.setSubject('user-b')
    assert.equal(await (getImage as any)._handler(state.ctx, { imageId: result.imageId }), null)
    assert.equal(requests.filter((request) => request.method === 'GET').length, readsBeforeForeignAccess)
  })
})

test('R2 rejects unsupported image bytes and deletes all reserved objects', async () => {
  await withR2Mock(async ({ objects, requests }) => {
    const state = memory('user-a', seedAccount())
    const intakeId = await (createScreenshotDraft as any)._handler(state.ctx, { accountId: 'account-a' })
    const upload = await (createUploadUrl as any)._handler(state.ctx, { intakeId, mimeType: 'image/png' })
    const signedUrl = new URL(upload.uploadUrl)
    const invalid = new TextEncoder().encode('not an image')
    await fetch(upload.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: invalid })

    await assert.rejects(
      () => (addImage as any)._handler(state.ctx, { intakeId, reservationId: upload.reservationId, previewBase64: Buffer.from(validJpeg()).toString('base64') }),
      /not a supported image/,
    )
    assert.equal(state.rows.has(upload.reservationId), false)
    assert.equal([...state.rows.values()].filter((row) => row._table === 'postTradeImages').length, 0)
    assert.equal(objects.size, 0)
    const deletedPaths = requests.filter((request) => request.method === 'DELETE').map((request) => request.path)
    assert.deepEqual(new Set(deletedPaths), new Set([
      signedUrl.pathname,
      signedUrl.pathname.replace(/\/upload$/, '/original'),
      signedUrl.pathname.replace(/\/upload$/, '/preview.jpg'),
    ]))
  })
})

test('R2 reservations are owner-scoped and expired reservations clean up all private keys', async () => {
  await withR2Mock(async ({ objects, requests }) => {
    const state = memory('user-a', seedAccount())
    const intakeId = await (createScreenshotDraft as any)._handler(state.ctx, { accountId: 'account-a' })
    const upload = await (createUploadUrl as any)._handler(state.ctx, { intakeId, mimeType: 'image/png' })
    const reservation = state.rows.get(upload.reservationId)!
    const stagePath = new URL(upload.uploadUrl).pathname
    const originalPath = stagePath.replace(/\/upload$/, '/original')
    const previewPath = stagePath.replace(/\/upload$/, '/preview.jpg')

    reservation.owner = 'user-b'
    assert.equal(await (uploadContext as any)._handler(state.ctx, { owner: 'user-a', intakeId, reservationId: upload.reservationId }), null)
    await assert.rejects(
      () => (reserveUpload as any)._handler(state.ctx, { owner: 'user-b', intakeId, uploadObjectKey: 'u', objectKey: 'o', previewObjectKey: 'p', mimeType: 'image/png' }),
      /not found/,
    )

    reservation.expiresAt = Date.now() - 1
    for (const path of [stagePath, originalPath, previewPath]) objects.set(path, { bytes: validPng(), contentType: 'image/png' })
    await (cleanupExpiredUpload as any)._handler(state.ctx, { reservationId: upload.reservationId })
    assert.equal(state.rows.has(upload.reservationId), false)
    assert.equal(objects.size, 0)
    assert.deepEqual(new Set(requests.filter((request) => request.method === 'DELETE').map((request) => request.path)), new Set([stagePath, originalPath, previewPath]))
  })
})
