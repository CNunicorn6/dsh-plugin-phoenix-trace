# Contributing

Thanks for considering a contribution.

## Development

```sh
npm install --no-audit --no-fund
npm run check
npm test
npm pack --dry-run
```

Tests use Node's built-in test runner (`node --test`) and start a local HTTP server; no Phoenix
instance is required.

## Guidelines

- Keep tracing strictly observational: a listener must never make a turn fail. Wrap span
  bookkeeping in `try`/`catch` and swallow errors.
- Any content capture must stay opt-in and go through `maxContentChars`.
- Do not add personal endpoints, tokens or machine-specific paths as defaults.
- If you touch a DSH event (`agent/inbox/claimed`, `agent/turn-stopping`, `agent/error`,
  `agent/disposed`, `llm/stream`, `tools/execute`), say which DSH version you verified against.
- Update `README.md` / `docs/DETAIL.md` when you add a config field.

## License

By contributing you agree that your contribution is licensed under the MIT License.
