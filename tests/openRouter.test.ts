import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzeChart, ChartAnalysisProviderError, OPENROUTER_MODEL_ID, OPENROUTER_PROVIDER_ID } from '../convex/chartAnalysisProviders'

const suggestions = {
  instrument: { value: 'XAU/USD', basis: 'visible', evidence: 'Chart title' },
  bias: { value: 'bullish', basis: 'interpretation', evidence: 'Higher swing sequence' },
  signals: [{ value: 'S2 confirmed', basis: 'visible', evidence: 'S2 label and close', signalName: 'S2', location: { xPercent: 72, yPercent: 55 } }],
}

test('OpenRouter sends the selected image and strategy context and returns reported usage', async () => {
  const originalFetch = globalThis.fetch
  let requestedUrl = ''
  let requestedInit: RequestInit | undefined
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requestedUrl = String(input); requestedInit = init
    return new Response(JSON.stringify({
      id: 'gen-test-123', model: OPENROUTER_MODEL_ID,
      choices: [{ message: { content: JSON.stringify(suggestions) } }],
      usage: { prompt_tokens: 123, completion_tokens: 42, total_tokens: 165, cost: 0.00012 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  try {
    const result = await analyzeChart(OPENROUTER_PROVIDER_ID, OPENROUTER_MODEL_ID, {
      image: new Uint8Array([1, 2, 3]), mimeType: 'image/png', apiKey: 'test-openrouter-secret',
      strategy: { name: 'ISX', description: 'Structure model', rules: ['Confirm S2'], signals: [{ name: 'S2', description: 'Second shift' }] },
    })
    const request = JSON.parse(String(requestedInit?.body))
    assert.equal(requestedUrl, 'https://openrouter.ai/api/v1/chat/completions')
    assert.equal((requestedInit?.headers as Record<string, string>).Authorization, 'Bearer test-openrouter-secret')
    assert.equal(request.model, 'openai/gpt-5.6-luna')
    assert.equal(request.usage.include, true)
    assert.equal(request.messages[0].content[0].type, 'text')
    assert.match(request.messages[0].content[0].text, /ISX/)
    assert.equal(request.messages[0].content[1].image_url.url, 'data:image/png;base64,AQID')
    assert.equal(result.suggestions.instrument?.value, 'XAU/USD')
    assert.equal(result.suggestions.bias?.value, 'bullish')
    assert.equal(result.suggestions.signals[0].signalName, 'S2')
    assert.deepEqual(result.usage, { inputTokens: 123, outputTokens: 42, totalTokens: 165, costUsd: 0.00012, generationId: 'gen-test-123' })
  } finally { globalThis.fetch = originalFetch }
})

test('OpenRouter authentication and malformed-output errors stay sanitized and retain known usage', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: 'test-openrouter-secret must not escape' } }), { status: 401 })) as typeof fetch
  try {
    await assert.rejects(() => analyzeChart(OPENROUTER_PROVIDER_ID, OPENROUTER_MODEL_ID, { image: new Uint8Array([1]), mimeType: 'image/jpeg', apiKey: 'test-openrouter-secret' }), (error: unknown) => {
      assert.ok(error instanceof ChartAnalysisProviderError)
      assert.match(error.message, /rejected its configured API key/)
      assert.doesNotMatch(error.message, /test-openrouter-secret/)
      return true
    })

    globalThis.fetch = (async () => new Response(JSON.stringify({
      id: 'gen-invalid', model: OPENROUTER_MODEL_ID,
      choices: [{ message: { content: '{"bias":{"value":"uncertain","basis":"visible","evidence":"chart"}}' } }],
      usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40, cost: 0.00004 },
    }), { status: 200 })) as typeof fetch
    await assert.rejects(() => analyzeChart(OPENROUTER_PROVIDER_ID, OPENROUTER_MODEL_ID, { image: new Uint8Array([1]), mimeType: 'image/jpeg', apiKey: 'test-openrouter-secret' }), (error: unknown) => {
      assert.ok(error instanceof ChartAnalysisProviderError)
      assert.match(error.message, /could not read this image reliably/)
      assert.deepEqual(error.usage, { inputTokens: 30, outputTokens: 10, totalTokens: 40, costUsd: 0.00004, generationId: 'gen-invalid' })
      return true
    })
  } finally { globalThis.fetch = originalFetch }
})
