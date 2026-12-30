# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| 0.1.x | ✅ |

## Reporting a vulnerability

Please do **not** open a public issue for security vulnerabilities. Contact the maintainers privately via [futuremind.ps](https://futuremind.ps) with a description of the issue, steps to reproduce, and its potential impact. We aim to acknowledge reports within a few days and to ship fixes promptly.

## Deployment notes

- Always set a long random `JWT_SECRET` in production.
- Serve over HTTPS; auth tokens are stored in `localStorage`.
- The seeded demo account (`demo@dawrak.app`) is for evaluation only — disable seeding with `SEED_DEMO=0` or remove the account before real use.
- Public ticket tracking codes are unguessable random codes; treat ticket links as bearer links.
- Back up the SQLite database file (`DATABASE_PATH`) regularly.
