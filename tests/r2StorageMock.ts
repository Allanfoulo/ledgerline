export type StoredObject = { bytes: Uint8Array; contentType: string }
export type RequestRecord = { method: string; path: string }

export async function withR2Mock(run: (state: { objects: Map<string, StoredObject>; requests: RequestRecord[] }) => Promise<void>) {
  const envNames = ['R2_ACCOUNT_ID', 'R2_BUCKET_NAME', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const
  const previousEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]))
  const previousFetch = globalThis.fetch
  const objects = new Map<string, StoredObject>()
  const requests: RequestRecord[] = []
  process.env.R2_ACCOUNT_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  process.env.R2_BUCKET_NAME = 'sideprint-test'
  process.env.R2_ACCESS_KEY_ID = 'synthetic-access-key'
  process.env.R2_SECRET_ACCESS_KEY = 'synthetic-secret-key'
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const url = new URL(request.url)
    const path = url.pathname
    requests.push({ method: request.method, path })
    if (request.method === 'PUT') {
      objects.set(path, {
        bytes: new Uint8Array(await request.clone().arrayBuffer()),
        contentType: (request.headers.get('content-type') ?? '').split(';', 1)[0],
      })
      return new Response(null, { status: 200 })
    }
    if (request.method === 'GET') {
      const stored = objects.get(path)
      if (!stored) return new Response(null, { status: 404 })
      return new Response(stored.bytes, {
        status: 200,
        headers: { 'Content-Type': stored.contentType, 'Content-Length': String(stored.bytes.length) },
      })
    }
    if (request.method === 'DELETE') {
      objects.delete(path)
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 405 })
  }) as typeof fetch

  try {
    await run({ objects, requests })
  } finally {
    globalThis.fetch = previousFetch
    for (const name of envNames) {
      const value = previousEnv[name]
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}
