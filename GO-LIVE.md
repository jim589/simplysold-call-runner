# Operations & Rollback

## Mode Switch

The poller workflow (`.github/workflows/sarah-poller.yml`) only runs live when both `MODE: "live"` and `DRY_RUN: "false"` are set.

## Safety Caps

- `MAX_CALL_AGE_HOURS` (default `24`): skips calls older than this window.
- `MAX_DISPATCH_PER_RUN` (default `5`): aborts the run if more than this many eligible calls appear at once.

## Pausing or Rolling Back

1. Disable the `sarah-poller.yml` workflow in GitHub Actions (or set `DRY_RUN: "true"` and `MODE: "dry-run"`).
2. Copy the latest `state/sarah-state.enc` before enabling any fallback runner so already-processed calls are not duplicated.
