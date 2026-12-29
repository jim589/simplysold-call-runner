# simplysold-call-runner

Scheduled call importer that polls Bland AI for completed calls, applies routing and Do-Not-Call rules, creates leads in REsimpli, and sends email alerts via Resend.

## Architecture

- `sarah-poller.mjs` — CLI entrypoint. Defaults to dry-run; live mode requires both `MODE=live` and `DRY_RUN=false`.
- `src/runner.mjs` — Poller and call processor with dedupe and safety caps (max call age, max dispatch per run).
- `src/rules.mjs` — Call analysis questions, name/address cleanup, DNC checks, no-first-name screening, CRM payload builder, and email templates.
- `src/clients.mjs` — HTTP clients for Bland AI, REsimpli, and Resend. Logs status codes only (no PII or raw response bodies).
- `src/state.mjs` — AES-256-GCM encrypted state store (`state/sarah-state.enc`). No plaintext phone numbers or caller details are stored in git.
- `scripts/seed-state.mjs` — CLI utility to initialize or refresh the encrypted state file from local JSON exports.

## Required Secrets

- `BLAND_API_KEY`
- `RESIMPLI_API_KEY`
- `RESEND_API_KEY`
- `STATE_ENCRYPTION_KEY` (64-character hex string)
- `ALERT_EMAIL`
- `SARAH_NUMBERS` (comma-separated list of owned 10-digit numbers)

## Keepalive

GitHub pauses scheduled workflows in public repositories after 60 days without repository activity. `.github/workflows/keepalive.yml` runs on the 1st of each month (and via `workflow_dispatch`) to update `.heartbeat` so the 5-minute schedule stays active.

## Tests

```bash
node --test test/runner.test.mjs
```
