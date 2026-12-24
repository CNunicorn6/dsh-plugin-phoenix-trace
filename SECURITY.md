# Security Policy

## Reporting a vulnerability

Please report security issues privately through GitHub's **Security → Report a vulnerability**
(the repository's private vulnerability reporting form). Do not open a public issue for a
vulnerability, and do not include real API keys or prompt/tool content in a report.

## Scope and notes

- `captureContent`, `captureResponse`, `captureToolDetails` and `captureToolContent` are opt-in
  and send prompt, response, tool argument or tool result content to the configured Phoenix
  endpoint. Enable them only where that data may leave the machine.
- The Phoenix API key is read from `PHOENIX_API_KEY` / `PHOENIX_OTEL_TOKEN` or a `tokenFile`
  (recommended mode `600`). It is never read from the plugin config and never written into spans.
- `headers` and `PHOENIX_CLIENT_HEADERS` are sent to the configured OTLP endpoint as-is.
- Only supported versions receive fixes: currently `0.1.x` on DeepSeek Harness `0.3.x`.
