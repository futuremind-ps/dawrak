# Contributing to Dawrak · المساهمة في دورك

Thanks for helping end waiting rooms! Arabic and English are both welcome in issues and pull requests.

## Development setup

```bash
npm install
npm run dev          # API :4000 + web :5173, demo clinic seeded
npm run typecheck    # strict TypeScript, server + client
npm test             # node:test unit + integration suites
npm run build
```

## Guidelines

- **Arabic-first, RTL always.** New UI strings should be Arabic first; check layout in RTL and on mobile.
- **Domain logic stays pure.** Slot computation, queue ordering and wait prediction live in `server/src/domain.ts` with unit tests — add tests for any rule change.
- **Business isolation is sacred.** Every query touching tenant data must be scoped by `business_id`; add an isolation test when adding endpoints.
- **No placeholders.** A feature is either implemented end to end or honestly documented as a limitation.
- Keep dependencies minimal; prefer Node/React built-ins.
- Run `npm run typecheck && npm test && npm run build` before opening a PR.

## Pull requests

1. Fork and branch from `main`.
2. Describe the change and how you tested it (screenshots for UI, Arabic text included).
3. Keep PRs focused; one feature or fix per PR.

## Reporting bugs

Include steps to reproduce, expected vs actual behavior, and your Node version. For security issues, see [SECURITY.md](SECURITY.md) instead of opening a public issue.
