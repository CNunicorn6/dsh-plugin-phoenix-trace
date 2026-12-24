import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULTS,
  apply,
  clampContent,
  expandHome,
  normalizeEndpoint,
  normalizeSessionId,
  resolveEndpoint,
  resolveHeaders,
  resolveProjectName,
  resolveToken,
} from '../index.js'

test('defaults target localhost and do not capture content', () => {
  assert.equal(DEFAULTS.endpoint, 'http://localhost:6006/v1/traces')
  assert.equal(DEFAULTS.captureContent, false)
  assert.equal(DEFAULTS.projectName, 'dsh')
})

test('normalizeSessionId strips a single leading session-', () => {
  assert.equal(normalizeSessionId('session-abc'), 'abc')
  assert.equal(normalizeSessionId('session-session-x'), 'session-x')
  assert.equal(normalizeSessionId('plain'), 'plain')
})

test('clampContent truncates only long strings', () => {
  assert.equal(clampContent('hello', 10), 'hello')
  assert.equal(clampContent('hello world', 5), 'hello…')
  assert.equal(clampContent(undefined, 5), undefined)
})

test('expandHome expands ~/ paths only', () => {
  assert.ok(expandHome('~/x').endsWith('/x'))
  assert.notEqual(expandHome('~/x'), '~/x')
  assert.equal(expandHome('/abs/x'), '/abs/x')
  assert.equal(expandHome(''), '')
})

test('normalizeEndpoint accepts a base URL or a full traces URL', () => {
  assert.equal(normalizeEndpoint('http://localhost:6006'), 'http://localhost:6006/v1/traces')
  assert.equal(normalizeEndpoint('http://localhost:6006/'), 'http://localhost:6006/v1/traces')
  assert.equal(normalizeEndpoint('https://host.example/s/team'), 'https://host.example/s/team/v1/traces')
  assert.equal(normalizeEndpoint('https://host.example/v1/traces'), 'https://host.example/v1/traces')
  assert.equal(normalizeEndpoint(''), DEFAULTS.endpoint)
})

test('resolveEndpoint / resolveProjectName prefer config over environment', () => {
  const prev = {
    PHOENIX_COLLECTOR_ENDPOINT: process.env.PHOENIX_COLLECTOR_ENDPOINT,
    PHOENIX_ENDPOINT: process.env.PHOENIX_ENDPOINT,
    PHOENIX_PROJECT_NAME: process.env.PHOENIX_PROJECT_NAME,
  }
  try {
    delete process.env.PHOENIX_COLLECTOR_ENDPOINT
    delete process.env.PHOENIX_ENDPOINT
    delete process.env.PHOENIX_PROJECT_NAME
    assert.equal(resolveEndpoint({}), DEFAULTS.endpoint)
    assert.equal(resolveProjectName({}), 'dsh')
    process.env.PHOENIX_COLLECTOR_ENDPOINT = 'https://env.example:6006'
    process.env.PHOENIX_PROJECT_NAME = 'env-project'
    assert.equal(resolveEndpoint({}), 'https://env.example:6006/v1/traces')
    assert.equal(resolveProjectName({}), 'env-project')
    assert.equal(resolveEndpoint({ endpoint: 'https://row.example/v1/traces' }), 'https://row.example/v1/traces')
    assert.equal(resolveProjectName({ projectName: 'row-project' }), 'row-project')
  } finally {
    for (const [name, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test('resolveHeaders merges PHOENIX_CLIENT_HEADERS then config headers over the defaults', () => {
  const prev = process.env.PHOENIX_CLIENT_HEADERS
  try {
    process.env.PHOENIX_CLIENT_HEADERS = '{"x-team":"infra","authorization":"Bearer custom"}'
    const headers = resolveHeaders(
      { projectName: 'p', headers: { 'x-extra': 'yes', 'x-team': 'config-wins' } },
      'tok',
    )
    assert.equal(headers.authorization, 'Bearer custom')
    assert.equal(headers['x-project-name'], 'p')
    assert.equal(headers['x-team'], 'config-wins')
    assert.equal(headers['x-extra'], 'yes')
  } finally {
    if (prev === undefined) delete process.env.PHOENIX_CLIENT_HEADERS
    else process.env.PHOENIX_CLIENT_HEADERS = prev
  }
})

test('resolveToken prefers env over the token file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'phoenix-trace-'))
  const file = join(dir, 'token')
  writeFileSync(file, '  from-file \n')
  const prevA = process.env.PHOENIX_API_KEY
  const prevB = process.env.PHOENIX_OTEL_TOKEN
  try {
    delete process.env.PHOENIX_API_KEY
    delete process.env.PHOENIX_OTEL_TOKEN
    assert.equal(resolveToken({ tokenFile: file }), 'from-file')
    process.env.PHOENIX_OTEL_TOKEN = 'from-otel-env'
    assert.equal(resolveToken({ tokenFile: file }), 'from-otel-env')
    process.env.PHOENIX_API_KEY = 'from-api-env'
    assert.equal(resolveToken({ tokenFile: file }), 'from-api-env')
  } finally {
    if (prevA === undefined) delete process.env.PHOENIX_API_KEY
    else process.env.PHOENIX_API_KEY = prevA
    if (prevB === undefined) delete process.env.PHOENIX_OTEL_TOKEN
    else process.env.PHOENIX_OTEL_TOKEN = prevB
    rmSync(dir, { recursive: true, force: true })
  }
})

function fakeContext() {
  const handlers = new Map()
  const cleanups = []
  return {
    handlers,
    cleanups,
    ctx: {
      on(name, fn) {
        handlers.set(name, fn)
        return () => handlers.delete(name)
      },
      effect(fn) {
        const cleanup = fn()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
      },
    },
  }
}

test('no token: registers no handlers and does not throw', () => {
  const prevA = process.env.PHOENIX_API_KEY
  const prevB = process.env.PHOENIX_OTEL_TOKEN
  delete process.env.PHOENIX_API_KEY
  delete process.env.PHOENIX_OTEL_TOKEN
  const { ctx, handlers } = fakeContext()
  const errors = []
  const origError = console.error
  console.error = (...args) => errors.push(args.join(' '))
  try {
    apply(ctx, { tokenFile: '/nonexistent/definitely-not-a-token-file' })
  } finally {
    console.error = origError
    if (prevA !== undefined) process.env.PHOENIX_API_KEY = prevA
    if (prevB !== undefined) process.env.PHOENIX_OTEL_TOKEN = prevB
  }
  assert.equal(handlers.size, 0)
  assert.ok(errors.some((line) => line.includes('no Phoenix API key')))
})

test('emits invoke_agent, chat and execute_tool spans over OTLP HTTP', async () => {
  const received = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      received.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) })
      res.writeHead(200, { 'content-type': 'application/x-protobuf' })
      res.end()
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const prev = process.env.PHOENIX_API_KEY
  process.env.PHOENIX_API_KEY = 'test-token'
  const { ctx, handlers, cleanups } = fakeContext()
  try {
    apply(ctx, {
      endpoint: `http://127.0.0.1:${port}/v1/traces`,
      projectName: 'unit-test',
      scheduledDelayMillis: 20,
      tokenFile: '/nonexistent',
      captureResponse: true,
      captureToolDetails: true,
      captureToolContent: true,
      userId: 'user-1',
      tags: ['ci', 'unit'],
      metadata: { suite: 'integration' },
      environment: 'test',
    })
    assert.ok(handlers.has('agent/inbox/claimed'))
    assert.ok(handlers.has('agent/turn-stopping'))
    assert.ok(handlers.has('agent/error'))
    assert.ok(handlers.has('agent/disposed'))
    assert.ok(handlers.has('llm/stream'))
    assert.ok(handlers.has('tools/execute'))

    handlers.get('agent/inbox/claimed')({ agent: { id: 'session-abc' }, turn: 1 })
    const stream = handlers.get('llm/stream')(
      { sessionId: 'session-abc', provider: 'test-provider', model: 'test-model' },
      async function* () {
        yield { type: 'text-delta', index: 0, text: 'Hello' }
        yield { type: 'text-delta', index: 0, text: ' world' }
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    )
    for await (const chunk of stream) {
      assert.ok(chunk.type)
    }
    const toolResult = { isError: false, content: [{ type: 'text', text: 'file body' }] }
    const result = await handlers.get('tools/execute')(
      { agent: { id: 'session-abc' }, name: 'read_file', callId: 'call-1', arguments: { path: '/etc/hosts' } },
      async () => toolResult,
    )
    assert.equal(result, toolResult)
    handlers.get('agent/turn-stopping')({ agent: { id: 'session-abc' }, turn: 1 })

    const deadline = Date.now() + 5000
    while (received.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.equal(received.length, 1)
    const req = received[0]
    assert.equal(req.url, '/v1/traces')
    assert.equal(req.headers['x-project-name'], 'unit-test')
    assert.equal(req.headers.authorization, 'Bearer test-token')
    const body = req.body.toString('latin1')
    assert.ok(body.includes('invoke_agent'))
    assert.ok(body.includes('chat test-model'))
    assert.ok(body.includes('execute_tool read_file'))
    assert.ok(body.includes('openinference.span.kind'))
    assert.ok(body.includes('user.id'))
    assert.ok(body.includes('tag.tags'))
    assert.ok(body.includes('metadata.suite'))
    assert.ok(body.includes('deployment.environment.name'))
    assert.ok(body.includes('service.version'))
    assert.ok(body.includes('output.value'))
    assert.ok(body.includes('tool.parameters'))
    assert.ok(body.includes('Hello world'))
    assert.ok(body.includes('file body'))
    assert.ok(body.includes('/etc/hosts'))
    assert.ok(!body.includes('input.value'), 'captureContent is false so prompts stay out')
  } finally {
    for (const cleanup of cleanups) cleanup()
    await new Promise((resolve) => setTimeout(resolve, 150))
    if (prev === undefined) delete process.env.PHOENIX_API_KEY
    else process.env.PHOENIX_API_KEY = prev
    await new Promise((resolve) => server.close(resolve))
  }
})
