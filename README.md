# dsh-plugin-phoenix-trace

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin bundle that
streams every turn, model call and tool call to [Arize Phoenix](https://github.com/Arize-ai/phoenix)
as OpenInference OTLP spans.

> **Community project.** Not affiliated with, or endorsed by, Arize AI or DeepSeek. "Phoenix" and
> "OpenInference" refer to Arize's open-source projects.

## What it emits

```
invoke_agent                      (AGENT)  one span per turn
├── chat <model>                  (LLM)    one span per streaming model call
│   └── execute_tool <tool>       (TOOL)   one span per tool dispatch
└── chat <model> ...
```

- `openinference.span.kind` = `AGENT` / `LLM` / `TOOL`; `session.id`, `dsh.turn`, `llm.provider`,
  `llm.model_name`, `llm.token_count.*`, `llm.finish_reason`, `tool.name`, `tool.id`,
  `tool.is_error`, `error.message`.
- Resource attributes: `service.name`, `service.version`, `openinference.project.name`, and
  `deployment.environment.name` when an environment is configured.
- Optional per-span attributes: `user.id`, `tag.tags`, `metadata.<key>`.
- Errors (failed turns, failed tools, aborted model calls) are marked with span status `ERROR`.
- Prompt / response / tool content is **not** captured by default (see Content capture below).
- Every listener is defensive: if trace bookkeeping throws, the wrapped call still runs untouched.

## Requirements

- DeepSeek Harness **0.3.x**, tested with `0.3.0-rc.4`.
- An Arize Phoenix instance reachable over HTTP that accepts OTLP **protobuf** at `/v1/traces`.
- A Phoenix API key if your Phoenix runs with authentication enabled
  (`PHOENIX_ENABLE_AUTH=true`).

## Install

DSH manages plugins through its Plugin Manager (the Plugins page or the `plugin_manager` tool).
Install the bundle from npm, from GitHub, or from a local checkout:

```
# from npm (after publishing)
plugin_manager install_bundle target="dsh-plugin-phoenix-trace"

# from GitHub
plugin_manager install_bundle target="github:CNunicorn6/dsh-plugin-phoenix-trace"

# from a local clone
plugin_manager install_bundle target="/absolute/path/to/dsh-plugin-phoenix-trace"
```

Or ask your DSH agent to "install the DSH bundle `dsh-plugin-phoenix-trace`". The bundle ships its
own `cordis.patch.yml`, which inserts the `phoenix-trace` plugin row.

### Migrating from a local `@local/phoenix-trace` install

Earlier private builds were installed as `@local/phoenix-trace`. Remove that bundle first
(it uses the same `phoenix-trace` row id), then install this package. Config keys are unchanged;
the default endpoint is now `http://localhost:6006/v1/traces`, so set `endpoint` (or
`PHOENIX_COLLECTOR_ENDPOINT`) if your Phoenix is elsewhere.

## Configure

Config is read from the `phoenix-trace` row. The shipped row sets only `tokenFile` and
`captureContent`, so the standard Phoenix environment variables below work out of the box.
Precedence is **row config → environment variable → default**.

| Field | Default | Meaning |
| --- | --- | --- |
| `endpoint` | `http://localhost:6006/v1/traces` | OTLP HTTP traces URL. A base URL such as `https://phoenix.example.com` is accepted; `/v1/traces` is appended when missing |
| `projectName` | `dsh` | Phoenix project; sent as `x-project-name` and `openinference.project.name` |
| `tokenFile` | `~/.dsh/secrets/phoenix-otel.token` | File holding the Phoenix API key (read once at activation) |
| `captureContent` | `false` | Record model request messages in `input.value` (input.mime_type `application/json`) |
| `captureResponse` | `false` | Record the model's text output in `output.value` |
| `captureToolDetails` | `false` | Record tool arguments in `tool.parameters` |
| `captureToolContent` | `false` | Record tool results in `output.value` |
| `serviceName` | `deepseek-harness` | `service.name` resource attribute |
| `environment` | unset | `deployment.environment.name` resource attribute (e.g. `production`) |
| `userId` | unset | `user.id` on every span |
| `tags` | unset | string array → `tag.tags` on every span |
| `metadata` | unset | key/value map → `metadata.<key>` on every span |
| `headers` | unset | extra OTLP HTTP headers (string values), merged after environment headers |
| `sampleRatio` | `1` | Fraction of traces to sample, `0`–`1` (e.g. `0.2`); `< 1` uses a trace-id-ratio sampler |
| `scheduledDelayMillis` | `1000` | Batch export delay |
| `maxQueueSize` | `2048` | Maximum queued spans |
| `maxExportBatchSize` | `512` | Spans per export batch |
| `exportTimeoutMillis` | `30000` | Export request timeout |
| `maxContentChars` | `20000` | Truncation limit for any captured content |

Your DSH profile can override the row, for example:

```yaml
- id: phoenix-trace
  config:
    endpoint: https://phoenix.example.com
    projectName: dsh
    environment: production
    userId: dxy
    tags: [personal, macbook]
    metadata:
      host: mac-mini
    captureContent: false
```

### Phoenix environment variables

| Variable | Effect |
| --- | --- |
| `PHOENIX_COLLECTOR_ENDPOINT` (or `PHOENIX_ENDPOINT`) | Endpoint when the row has no `endpoint`; base URL or full `/v1/traces` URL |
| `PHOENIX_API_KEY` (or `PHOENIX_OTEL_TOKEN`) | API key; takes precedence over `tokenFile` |
| `PHOENIX_PROJECT_NAME` | Project when the row has no `projectName` |
| `PHOENIX_CLIENT_HEADERS` | JSON object of extra HTTP headers, e.g. `{"x-team":"infra"}` |
| `PHOENIX_USER_ID` (or `ARIZE_USER_ID`) | `user.id` when the row has no `userId` |
| `PHOENIX_ENVIRONMENT` | `deployment.environment.name` when the row has no `environment` |

The token is never read from the plugin config. Keep the token file at mode `600`:

```sh
install -d -m 700 ~/.dsh/secrets
printf '%s' "$PHOENIX_API_KEY" > ~/.dsh/secrets/phoenix-otel.token
chmod 600 ~/.dsh/secrets/phoenix-otel.token
```

If your Phoenix has authentication disabled, set `PHOENIX_API_KEY` to any non-empty placeholder so
the plugin activates.

If no token is found the plugin logs `[phoenix-trace] no Phoenix API key found; tracing stays off`
and registers no listeners; turns are unaffected.

## Content capture

All content capture is opt-in and independent:

| Setting | Captures | Where |
| --- | --- | --- |
| `captureContent` | the model request messages (`options.messages`) | LLM span `input.value` + `input.mime_type=application/json` |
| `captureResponse` | the streamed model text (`text-delta`, else final text blocks) | LLM span `output.value` + `output.mime_type=text/plain` |
| `captureToolDetails` | the parsed tool arguments (`exec.arguments`) | TOOL span `tool.parameters` |
| `captureToolContent` | the tool result content (`result.content` / `result.value`) | TOOL span `output.value` + `output.mime_type=application/json` |

All captured text is truncated to `maxContentChars`. Tool arguments and outputs are never captured
unless the matching setting is enabled.

## Security notes

- Enabling `captureContent` / `captureResponse` sends prompts and model responses to Phoenix.
  Enabling `captureToolDetails` / `captureToolContent` sends tool arguments and tool output.
  Enable them only where Phoenix is appropriately protected.
- The token is read from the environment or a `600` file; it is never written into spans or logs.
- `PHOENIX_CLIENT_HEADERS` and `headers` values are passed through as HTTP headers; do not put
  secrets in logs.

## How it hooks into DSH

The host-only plugin (`index.js`) listens to DSH's own events:

| Event | Mode | Use |
| --- | --- | --- |
| `agent/inbox/claimed` | emit | Turn starts → create the `invoke_agent` root span |
| `agent/turn-stopping` | serial | Turn ends → close the root span |
| `agent/error`, `agent/disposed` | emit | Mark errors / clean up dangling spans |
| `llm/stream` | waterfall | Wrap each streaming model call: model, usage, finish reason, optional text |
| `tools/execute` | waterfall | Wrap each tool dispatch: name, id, error state, optional arguments/output |

Spans always start from `ROOT_CONTEXT` (not `context.active()`) so they never attach to a span
the process did not export.

## Compatibility

- Built and verified against DeepSeek Harness **0.3.0-rc.4**; `engines.dsh` is `^0.3.0-rc.4`.
- The plugin relies on DSH Host events listed above. A future DSH upgrade that renames or changes
  them can break tracing; listener errors are swallowed so turns keep working.

## Development

```sh
npm install --no-audit --no-fund
npm run check          # node --check index.js
npm test               # node --test (unit + OTLP HTTP integration test)
npm pack --dry-run     # inspect what would be published
```

The test suite starts a local HTTP server, drives the plugin's event handlers through a fake
context and asserts that `invoke_agent`, `chat` and `execute_tool` spans arrive at `/v1/traces`
with the expected headers and attributes.

## Limitations

- Traces only: Phoenix does not ingest OTLP logs, so DSH Session logs stay local.
- Subagent turns become their own `invoke_agent` spans and are not linked into the parent turn's
  tree.
- Exports are batched: the last spans of a session can arrive a second after the response ends.
- The plugin is a tracing observer only; it does not export metrics or logs.
- Sampling is trace-id based (`sampleRatio`); individual spans of one turn share the decision.

## License

[MIT](./LICENSE)

## Credits

The OpenInference span shape follows the conventions used by Arize's
[coding-harness-tracing](https://github.com/Arize-ai/coding-harness-tracing) and Phoenix's
coding-agent integrations, adapted for DeepSeek Harness's Host events.
