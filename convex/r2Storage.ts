import { AwsClient } from 'aws4fetch'

const PUT_URL_TTL_SECONDS = 300

type R2Config = {
  accountId: string
  bucket: string
  client: AwsClient
}

export type PrivateImage = {
  bytes: Uint8Array
  contentType: string
  size: number
}

function config(): R2Config {
  const accountSetting = process.env.R2_ACCOUNT_ID?.trim()
  const bucket = process.env.R2_BUCKET_NAME?.trim()
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim()
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim()
  if (!accountSetting || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('Private chart storage is not configured. Add the four R2 settings to the Convex backend environment.')
  }
  const accountId = parseAccountId(accountSetting)
  if (bucket.includes('/') || bucket.includes('..')) {
    throw new Error('Private chart storage has an invalid R2 account or bucket setting.')
  }
  return {
    accountId,
    bucket,
    client: new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto' }),
  }
}

function parseAccountId(value: string) {
  const normalized = value.trim().toLowerCase()
  if (/^[a-f0-9]{32}$/.test(normalized)) return normalized
  try {
    const endpoint = new URL(normalized)
    const match = endpoint.hostname.match(/^([a-f0-9]{32})\.r2\.cloudflarestorage\.com$/)
    if (endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password && !endpoint.port && (endpoint.pathname === '/' || endpoint.pathname === '') && !endpoint.search && !endpoint.hash && match) return match[1]
  } catch {
    // Fall through to the same configuration error for unsupported formats.
  }
  throw new Error('Private chart storage has an invalid R2 account or bucket setting.')
}

function encodedKey(key: string) {
  return key.split('/').map(encodeURIComponent).join('/')
}

function objectUrl(settings: R2Config, key: string) {
  return `https://${settings.accountId}.r2.cloudflarestorage.com/${encodeURIComponent(settings.bucket)}/${encodedKey(key)}`
}

export function newImageObjectKeys(area: 'plan' | 'post-trade', recordId: string) {
  const randomId = crypto.randomUUID()
  const prefix = `private-chart-images/${area}/${recordId}/${randomId}`
  return { uploadObjectKey: `${prefix}/upload`, objectKey: `${prefix}/original`, previewObjectKey: `${prefix}/preview.jpg` }
}

export async function signImageUpload(objectKey: string, contentType: string) {
  const settings = config()
  const url = new URL(objectUrl(settings, objectKey))
  url.searchParams.set('X-Amz-Expires', String(PUT_URL_TTL_SECONDS))
  const signed = await settings.client.sign(new Request(url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
  }), { aws: { signQuery: true, allHeaders: true } })
  return signed.url.toString()
}

export async function getPrivateImage(objectKey: string, maxBytes: number): Promise<PrivateImage | null> {
  const settings = config()
  const response = await settings.client.fetch(objectUrl(settings, objectKey), { method: 'GET' })
  if (response.status === 404) return null
  if (!response.ok) throw new Error('Private chart storage could not read the image.')
  const contentType = (response.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase()
  const headerSize = Number(response.headers.get('content-length'))
  if (!Number.isFinite(headerSize) || headerSize <= 0 || headerSize > maxBytes) {
    await response.body?.cancel()
    throw new Error('Private chart storage returned an invalid image size.')
  }
  const bytes = await readBounded(response, maxBytes)
  if (!bytes || bytes.length !== headerSize) throw new Error('Private chart storage returned an incomplete image.')
  return { bytes, contentType, size: bytes.length }
}

async function readBounded(response: Response, maxBytes: number) {
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      throw new Error('Private chart image exceeds the allowed size.')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export async function putPrivateImage(objectKey: string, contentType: string, bytes: Uint8Array) {
  const settings = config()
  const body = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(body).set(bytes)
  const response = await settings.client.fetch(objectUrl(settings, objectKey), {
    method: 'PUT',
    headers: { 'Content-Type': contentType, 'Content-Length': String(bytes.byteLength) },
    body,
  })
  if (!response.ok) throw new Error(`Private chart storage could not save an image (HTTP ${response.status}).`)
}

export async function deletePrivateImage(objectKey: string) {
  const settings = config()
  const response = await settings.client.fetch(objectUrl(settings, objectKey), { method: 'DELETE' })
  if (!response.ok && response.status !== 404) throw new Error('Private chart storage could not remove the image.')
}
