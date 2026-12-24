/**
 * Host half of the Phoenix tracing bundle: listens to the running agent loop's own
 * events and exports OpenInference OTLP spans to an Arize Phoenix instance.
 *
 * Every listener is defensive: when span bookkeeping throws, the wrapped call still
 * runs untouched, because tracing must never break a turn.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ROOT_CONTEXT, SpanStatusCode, trace } from '@opentelemetry/api'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { BatchSpanProcessor, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace-base'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { resourceFromAttributes } from '@opentelemetry/resources'

export const VERSION = '0.1.0'

export const DEFAULTS = {
  enabled: true,
  endpoint: 'http://localhost:6006/v1/traces',
  projectName: 'dsh',
  tokenFile: '~/.dsh/secrets/phoenix-otel.token',
  captureContent: false,
  captureResponse: false,
  captureToolDetails: false,
  captureToolContent: false,
  serviceName: 'deepseek-harness',
  environment: undefined,
  userId: undefined,
  tags: undefined,
  metadata: undefined,
  headers: undefined,
  sampleRatio: 1,
  scheduledDelayMillis: 1000,
  maxQueueSize: 2048,
  maxExportBatchSize: 512,
  exportTimeoutMillis: 30000,
  maxContentChars: 20000,
}

const SPAN_KIND = 'openinference.span.kind'
const SESSION_ID = 'session.id'
const TRACES_PATH = '/v1/traces'

export function expandHome(path) {
  if (path === undefined || path === null || path === '') return path
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
}

export function normalizeSessionId(value) {
  return String(value).replace(/^session-/, '')
}

export function resolveToken(config) {
  const fromEnv = process.env.PHOENIX_API_KEY || process.env.PHOENIX_OTEL_TOKEN
  if (fromEnv) return fromEnv.trim()
  const path = expandHome(config.tokenFile)
  const token = readFileSync(path, 'utf8').trim()
  return token
}

/** Accept a Phoenix base URL or a full OTLP traces URL; always return the full URL. */
export function normalizeEndpoint(raw) {
  const value = String(raw ?? '').trim().replace(/\/+$/, '')
  if (!value) return DEFAULTS.endpoint
  return value.endsWith(TRACES_PATH) ? value : `${value}${TRACES_PATH}`
}

function envValue(name) {
  const value = process.env[name]
  return value === undefined || value === '' ? undefined : value
}

/** config.endpoint > PHOENIX_COLLECTOR_ENDPOINT > PHOENIX_ENDPOINT > localhost default. */
export function resolveEndpoint(config = {}) {
  return normalizeEndpoint(
    config.endpoint ||
      envValue('PHOENIX_COLLECTOR_ENDPOINT') ||
      envValue('PHOENIX_ENDPOINT') ||
      DEFAULTS.endpoint,
  )
}

/** config.projectName > PHOENIX_PROJECT_NAME > 'dsh'. */
export function resolveProjectName(config = {}) {
  return config.projectName || envValue('PHOENIX_PROJECT_NAME') || DEFAULTS.projectName
}

/**
 * OTLP HTTP headers: authorization + x-project-name, then PHOENIX_CLIENT_HEADERS
 * (a JSON object), then config.headers. Later sources win.
 */
export function resolveHeaders(config = {}, token) {
  const headers = {}
  if (token) headers.authorization = `Bearer ${token}`
  const project = resolveProjectName(config)
  if (project) headers['x-project-name'] = project

  const raw = envValue('PHOENIX_CLIENT_HEADERS')
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed)) {
          if (typeof value === 'string') headers[key] = value
        }
      }
    } catch {
      console.error('[phoenix-trace] ignored PHOENIX_CLIENT_HEADERS: not valid JSON')
    }
  }
  if (config.headers && typeof config.headers === 'object' && !Array.isArray(config.headers)) {
    for (const [key, value] of Object.entries(config.headers)) {
      if (typeof value === 'string') headers[key] = value
    }
  }
  return headers
}

export function clampContent(value, limit) {
  if (typeof value !== 'string') return undefined
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

function serialize(value, limit) {
  if (value === undefined) return undefined
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return clampContent(text, limit)
  } catch {
    return undefined
  }
}

/** Attributes attached to every span: user, tags, metadata. */
function commonAttributes(cfg) {
  const attributes = {}
  const userId = cfg.userId || envValue('PHOENIX_USER_ID') || envValue('ARIZE_USER_ID')
  if (userId) attributes['user.id'] = String(userId)
  if (Array.isArray(cfg.tags) && cfg.tags.length > 0) {
    attributes['tag.tags'] = cfg.tags.map(String)
  }
  if (cfg.metadata && typeof cfg.metadata === 'object' && !Array.isArray(cfg.metadata)) {
    for (const [key, value] of Object.entries(cfg.metadata)) {
      try {
        attributes[`metadata.${key}`] = typeof value === 'string' ? value : JSON.stringify(value)
      } catch {
        /* skip a value that cannot be serialized */
      }
    }
  }
  return attributes
}

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...config }
  if (cfg.enabled === false) return

  // Environment fallbacks look at the raw config so an explicit row value still wins.
  const endpoint = resolveEndpoint(config)
  const projectName = resolveProjectName(config)
  const common = commonAttributes(cfg)

  let token
  try {
    token = resolveToken(cfg)
  } catch {
    token = undefined
  }
  if (!token) {
    console.error('[phoenix-trace] no Phoenix API key found; tracing stays off')
    return
  }

  let tracer
  let provider
  try {
    const exporter = new OTLPTraceExporter({
      url: endpoint,
      headers: resolveHeaders(config, token),
    })
    const resourceAttributes = {
      'service.name': cfg.serviceName,
      'service.version': VERSION,
      'openinference.project.name': projectName,
    }
    const environment = cfg.environment || envValue('PHOENIX_ENVIRONMENT')
    if (environment) resourceAttributes['deployment.environment.name'] = String(environment)

    const providerConfig = {
      resource: resourceFromAttributes(resourceAttributes),
      spanProcessors: [
        new BatchSpanProcessor(exporter, {
          scheduledDelayMillis: cfg.scheduledDelayMillis,
          maxQueueSize: cfg.maxQueueSize,
          maxExportBatchSize: cfg.maxExportBatchSize,
          exportTimeoutMillis: cfg.exportTimeoutMillis,
        }),
      ],
    }
    const ratio = Number(cfg.sampleRatio)
    if (Number.isFinite(ratio) && ratio >= 0 && ratio < 1) {
      providerConfig.sampler = new TraceIdRatioBasedSampler(ratio)
    }
    provider = new NodeTracerProvider(providerConfig)
    tracer = provider.getTracer('dsh-plugin-phoenix-trace', VERSION)
  } catch (error) {
    console.error('[phoenix-trace] tracing provider failed to start', error)
    return
  }

  ctx.effect(() => () => {
    void provider.shutdown().catch((error) => {
      console.error('[phoenix-trace] shutdown failed', error)
    })
  })

  /** sessionId -> Map<turn, { span, turn }>, newest turn last. */
  const turns = new Map()

  function sessionTurns(sessionId) {
    let map = turns.get(sessionId)
    if (!map) {
      map = new Map()
      turns.set(sessionId, map)
    }
    return map
  }

  function latestTurn(sessionId) {
    if (sessionId === undefined) return undefined
    const map = turns.get(sessionId)
    if (!map || map.size === 0) return undefined
    let newest
    for (const entry of map.values()) {
      if (newest === undefined || entry.turn > newest.turn) newest = entry
    }
    return newest
  }

  function parentContext(entry) {
    // ROOT_CONTEXT, not context.active(): an ambient context can carry a span this
    // process never exported, which would put orphan spans in a foreign trace.
    return entry === undefined ? ROOT_CONTEXT : trace.setSpan(ROOT_CONTEXT, entry.span)
  }

  function startTurn(sessionId, turn, rawSessionId = sessionId) {
    const map = sessionTurns(sessionId)
    const existing = map.get(turn)
    if (existing) return existing
    const span = tracer.startSpan('invoke_agent', {
      attributes: {
        ...common,
        [SPAN_KIND]: 'AGENT',
        [SESSION_ID]: rawSessionId,
        'dsh.turn': turn,
      },
    }, ROOT_CONTEXT)
    const entry = { span, turn }
    map.set(turn, entry)
    return entry
  }

  function endTurn(sessionId, turn, failed) {
    const map = turns.get(sessionId)
    const entry = map && map.get(turn)
    if (!entry) return
    if (failed) {
      entry.span.setStatus({ code: SpanStatusCode.ERROR })
    } else {
      entry.span.setStatus({ code: SpanStatusCode.OK })
    }
    entry.span.end()
    map.delete(turn)
    if (map.size === 0) turns.delete(sessionId)
  }

  ctx.on('agent/inbox/claimed', (payload) => {
    try {
      startTurn(normalizeSessionId(payload.agent.id), payload.turn, String(payload.agent.id))
    } catch (error) {
      console.error('[phoenix-trace] turn start failed', error)
    }
  })

  ctx.on('agent/turn-stopping', (payload) => {
    try {
      endTurn(normalizeSessionId(payload.agent.id), payload.turn, false)
    } catch (error) {
      console.error('[phoenix-trace] turn end failed', error)
    }
  })

  ctx.on('agent/error', (payload) => {
    try {
      const sessionId = normalizeSessionId(payload.agent.id)
      const entry = latestTurn(sessionId)
      if (entry && entry.turn === payload.turn) entry.span.setStatus({ code: SpanStatusCode.ERROR })
    } catch (error) {
      console.error('[phoenix-trace] turn error record failed', error)
    }
  })

  ctx.on('agent/disposed', (payload) => {
    try {
      const sessionId = String(payload.agent.id)
      const map = turns.get(sessionId)
      if (!map) return
      for (const entry of map.values()) {
        entry.span.setStatus({ code: SpanStatusCode.ERROR, message: 'agent disposed' })
        entry.span.end()
      }
      turns.delete(sessionId)
    } catch (error) {
      console.error('[phoenix-trace] agent clean-up failed', error)
    }
  })

  ctx.on('llm/stream', async function* (options, next) {
    let span
    try {
      const sessionId = options?.sessionId === undefined ? undefined : normalizeSessionId(options.sessionId)
      const entry = latestTurn(sessionId)
      const attributes = {
        ...common,
        [SPAN_KIND]: 'LLM',
        'llm.provider': options?.provider ?? '',
        'llm.model_name': options?.model ?? '',
      }
      if (options?.sessionId !== undefined) attributes[SESSION_ID] = String(options.sessionId)
      if (entry !== undefined) attributes['dsh.turn'] = entry.turn
      if (cfg.captureContent === true) {
        const input = clampContent(JSON.stringify(options?.messages ?? []), cfg.maxContentChars)
        if (input !== undefined) {
          attributes['input.value'] = input
          attributes['input.mime_type'] = 'application/json'
        }
      }
      span = tracer.startSpan(`chat ${options?.model ?? ''}`.trim(), { attributes }, parentContext(entry))
    } catch (error) {
      console.error('[phoenix-trace] chat span failed', error)
    }

    let textFromDeltas = ''
    let textFromBlocks = ''
    try {
      for await (const chunk of next()) {
        try {
          if (span && chunk.type === 'usage' && chunk.usage) {
            const usage = chunk.usage
            if (typeof usage.inputTokens === 'number') span.setAttribute('llm.token_count.prompt', usage.inputTokens)
            if (typeof usage.outputTokens === 'number') span.setAttribute('llm.token_count.completion', usage.outputTokens)
            if (typeof usage.totalTokens === 'number') span.setAttribute('llm.token_count.total', usage.totalTokens)
            if (typeof usage.cacheReadTokens === 'number') span.setAttribute('llm.token_count.prompt_details.cache_read', usage.cacheReadTokens)
            if (typeof usage.reasoningTokens === 'number') span.setAttribute('llm.token_count.completion_details.reasoning', usage.reasoningTokens)
          }
          if (span && cfg.captureResponse === true) {
            if (chunk.type === 'text-delta' && typeof chunk.text === 'string') textFromDeltas += chunk.text
            else if (chunk.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') textFromBlocks += chunk.block.text
          }
          if (span && chunk.type === 'finish') {
            const kind = chunk.reason?.kind
            if (typeof kind === 'string') span.setAttribute('llm.finish_reason', kind)
            if (kind === 'error' || kind === 'aborted') {
              span.setStatus({ code: SpanStatusCode.ERROR })
              if (chunk.reason?.failure?.message) span.setAttribute('error.message', String(chunk.reason.failure.message))
            }
          }
        } catch (error) {
          console.error('[phoenix-trace] chat chunk record failed', error)
        }
        yield chunk
      }
      if (span) span.setStatus({ code: SpanStatusCode.OK })
    } catch (error) {
      if (span) {
        span.recordException(error)
        span.setStatus({ code: SpanStatusCode.ERROR, message: String(error?.message ?? error) })
      }
      throw error
    } finally {
      if (span) {
        try {
          if (cfg.captureResponse === true) {
            const output = clampContent(textFromDeltas || textFromBlocks, cfg.maxContentChars)
            if (output) {
              span.setAttribute('output.value', output)
              span.setAttribute('output.mime_type', 'text/plain')
            }
          }
        } catch (error) {
          console.error('[phoenix-trace] chat output record failed', error)
        }
        span.end()
      }
    }
  })

  ctx.on('tools/execute', async (exec, next) => {
    let span
    try {
      const sessionId = exec?.agent?.id === undefined ? undefined : normalizeSessionId(exec.agent.id)
      const entry = latestTurn(sessionId)
      const attributes = {
        ...common,
        [SPAN_KIND]: 'TOOL',
        'tool.name': exec?.name ?? '',
      }
      if (exec?.callId !== undefined) attributes['tool.id'] = String(exec.callId)
      if (exec?.agent?.id !== undefined) attributes[SESSION_ID] = String(exec.agent.id)
      if (entry !== undefined) attributes['dsh.turn'] = entry.turn
      if (cfg.captureToolDetails === true) {
        const parameters = serialize(exec?.arguments, cfg.maxContentChars)
        if (parameters !== undefined) attributes['tool.parameters'] = parameters
      }
      span = tracer.startSpan(`execute_tool ${exec?.name ?? ''}`.trim(), { attributes }, parentContext(entry))
    } catch (error) {
      console.error('[phoenix-trace] tool span failed', error)
    }

    try {
      const result = await next()
      if (span) {
        try {
          if (cfg.captureToolContent === true) {
            const output = serialize(result?.content ?? result?.value, cfg.maxContentChars)
            if (output !== undefined) {
              span.setAttribute('output.value', output)
              span.setAttribute('output.mime_type', 'application/json')
            }
          }
        } catch (error) {
          console.error('[phoenix-trace] tool output record failed', error)
        }
        if (result?.isError === true) {
          span.setStatus({ code: SpanStatusCode.ERROR })
          span.setAttribute('tool.is_error', true)
          const message = result?.error?.message
          if (message !== undefined) span.setAttribute('error.message', String(message))
        } else {
          span.setStatus({ code: SpanStatusCode.OK })
        }
      }
      return result
    } catch (error) {
      if (span) {
        span.recordException(error)
        span.setStatus({ code: SpanStatusCode.ERROR, message: String(error?.message ?? error) })
      }
      throw error
    } finally {
      if (span) span.end()
    }
  })
}
