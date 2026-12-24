# Changelog

## 0.1.0 — 2026-12-24

First public release.

### Features

- OpenInference OTLP/HTTP (protobuf) spans for DeepSeek Harness turns: `invoke_agent` (AGENT),
  `chat <model>` (LLM) and `execute_tool <tool>` (TOOL), with `session.id`, `dsh.turn`,
  `llm.*`, `tool.*` attributes and error statuses.
- Standard Phoenix environment variables: `PHOENIX_COLLECTOR_ENDPOINT` / `PHOENIX_ENDPOINT`,
  `PHOENIX_API_KEY` / `PHOENIX_OTEL_TOKEN`, `PHOENIX_PROJECT_NAME`, `PHOENIX_CLIENT_HEADERS`,
  `PHOENIX_USER_ID` / `ARIZE_USER_ID`, `PHOENIX_ENVIRONMENT`.
- Endpoint accepts a Phoenix base URL or a full `/v1/traces` URL.
- Optional, independent content capture: `captureContent` (prompt messages), `captureResponse`
  (streamed model text), `captureToolDetails` (tool arguments), `captureToolContent` (tool result).
- Span enrichment: `user.id`, `tag.tags`, `metadata.<key>`, `deployment.environment.name`,
  `service.version`.
- Trace-id-ratio sampling (`sampleRatio`), extra HTTP headers (`headers`), and batch tuning
  (`scheduledDelayMillis`, `maxQueueSize`, `maxExportBatchSize`, `exportTimeoutMillis`).
- Defensive listeners: tracing errors never break a turn; no token means tracing stays off.
- Bundle metadata: English and Chinese locale, detail document, icon.

### Tests

- `node --test` unit tests plus a local OTLP HTTP integration test that drives the plugin through
  a fake context and asserts the exported spans.
