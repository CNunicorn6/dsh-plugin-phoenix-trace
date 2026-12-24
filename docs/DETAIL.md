# Phoenix tracing

Streams DeepSeek Harness (DSH) activity to an Arize Phoenix instance as OpenInference OTLP
traces, so harness runs can be inspected in Phoenix next to other agent traces.

> This is a community plugin. It is not affiliated with, or endorsed by, Arize AI or DeepSeek.

## What it emits

- `invoke_agent` — one span per turn, from the turn's first claimed message to the
  turn closing. Carries the Session id and turn number.
- `chat <model>` — one span per streaming model call, nested under the turn. Records
  the provider, model, token counts and the finish reason.
- `execute_tool <tool>` — one span per tool dispatch, nested under the turn. Records
  the tool name and whether it failed.

Spans follow the OpenInference semantic conventions (`openinference.span.kind` =
`AGENT` / `LLM` / `TOOL`), so Phoenix groups them like the traces its coding-agent
integrations produce. Optional attributes: `user.id`, `tag.tags`, `metadata.<key>`;
resource attributes include `service.version` and `deployment.environment.name`.

## Configuration

The bundle row configures these fields (row config → environment → default):

| Field | Default | Meaning |
| --- | --- | --- |
| `endpoint` | `http://localhost:6006/v1/traces` | OTLP HTTP traces URL; a base URL is accepted and `/v1/traces` appended |
| `projectName` | `dsh` | Phoenix project, sent as `x-project-name` and `openinference.project.name` |
| `tokenFile` | `~/.dsh/secrets/phoenix-otel.token` | File holding the Phoenix API key; read at activation |
| `captureContent` | `false` | Record model request messages in `input.value` |
| `captureResponse` | `false` | Record model text output in `output.value` |
| `captureToolDetails` | `false` | Record tool arguments in `tool.parameters` |
| `captureToolContent` | `false` | Record tool result content in `output.value` |
| `serviceName` | `deepseek-harness` | `service.name` resource attribute |
| `environment` | unset | `deployment.environment.name` resource attribute |
| `userId` | unset | `user.id` on every span |
| `tags` | unset | string array → `tag.tags` |
| `metadata` | unset | key/value map → `metadata.<key>` |
| `headers` | unset | extra OTLP HTTP headers |
| `sampleRatio` | `1` | fraction of traces to keep (`0`–`1`) |
| `scheduledDelayMillis` | `1000` | batch export delay |
| `maxQueueSize` | `2048` | maximum queued spans |
| `maxExportBatchSize` | `512` | spans per export batch |
| `exportTimeoutMillis` | `30000` | export request timeout |
| `maxContentChars` | `20000` | truncation limit for captured content |

Environment fallbacks: `PHOENIX_COLLECTOR_ENDPOINT` / `PHOENIX_ENDPOINT`,
`PHOENIX_PROJECT_NAME`, `PHOENIX_API_KEY` / `PHOENIX_OTEL_TOKEN`,
`PHOENIX_CLIENT_HEADERS` (JSON), `PHOENIX_USER_ID` / `ARIZE_USER_ID`,
`PHOENIX_ENVIRONMENT`. Row config wins over the environment.

The token is read from `PHOENIX_API_KEY` or `PHOENIX_OTEL_TOKEN` first, then from
`tokenFile`. It is never read from the plugin config; keep the file at mode `600`.
When your Phoenix runs without authentication, set either environment variable to any
non-empty placeholder so the plugin activates.

If no token is found the plugin logs `[phoenix-trace] no Phoenix API key found; tracing
stays off` and registers no listeners; turns are unaffected.

## Requirements

- DeepSeek Harness `0.3.0-rc.4`+ (`0.3.x`). The plugin uses the Host events
  `agent/inbox/claimed`, `agent/turn-stopping`, `agent/error`, `agent/disposed`,
  `llm/stream` and `tools/execute`; a DSH upgrade that changes those events can break
  tracing (never the turn itself — every listener is defensive).
- A Phoenix instance that accepts OTLP HTTP protobuf on `/v1/traces`.

## Limitations

- Only traces are exported. Phoenix does not ingest OTLP logs, so Session logs stay
  local.
- Subagent turns are recorded as their own `invoke_agent` spans but are not linked
  into the parent turn's tree.
- Exports are batched; the last spans of a session may arrive a second after the
  response completes.
- Content capture is opt-in and truncated to `maxContentChars`; when disabled, only
  names, counts, timings and error flags are sent.
