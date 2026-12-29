#!/usr/bin/env node
// Bland AI call importer runner.
// Safe by default: runs in DRY-RUN mode unless BOTH MODE=live AND DRY_RUN=false are explicitly set.
// In DRY-RUN mode: reads encrypted state, GETs Bland /v1/calls, evaluates dedupe + safety caps, logs would-be actions.
// Zero Bland analyze POSTs, zero REsimpli leads, zero emails, zero state writes.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadStateFile, saveStateFile } from "./src/state.mjs";
import { createLiveClients } from "./src/clients.mjs";
import { runPoller } from "./src/runner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_PATH = process.env.STATE_FILE || path.join(__dirname, "state", "sarah-state.enc");

const DRY_RUN = String(process.env.DRY_RUN ?? "true").toLowerCase();
const MODE = String(process.env.MODE ?? "dry-run").toLowerCase();
const isLive = MODE === "live" && DRY_RUN === "false";

const BLAND_API_KEY = String(process.env.BLAND_API_KEY || "").trim();
const RESIMPLI_API_KEY = String(process.env.RESIMPLI_API_KEY || "").trim();
const RESEND_API_KEY = String(process.env.RESEND_API_KEY || "").trim();
const STATE_ENCRYPTION_KEY = String(process.env.STATE_ENCRYPTION_KEY || "").trim();
const ALERT_EMAIL = String(process.env.ALERT_EMAIL || "").trim();

if (!BLAND_API_KEY) {
  console.error("ERROR: BLAND_API_KEY secret is missing");
  process.exit(2);
}
if (!STATE_ENCRYPTION_KEY) {
  console.error("ERROR: STATE_ENCRYPTION_KEY secret is missing");
  process.exit(2);
}
if (isLive && !RESIMPLI_API_KEY) {
  console.error("ERROR: RESIMPLI_API_KEY secret is required in live mode");
  process.exit(2);
}
if (isLive && !RESEND_API_KEY) {
  console.error("ERROR: RESEND_API_KEY secret is required in live mode");
  process.exit(2);
}
if (isLive && !ALERT_EMAIL) {
  console.error("ERROR: ALERT_EMAIL secret is required in live mode");
  process.exit(2);
}

const state = loadStateFile(STATE_PATH, STATE_ENCRYPTION_KEY);
const clients = createLiveClients({
  blandApiKey: BLAND_API_KEY,
  resimpliApiKey: RESIMPLI_API_KEY,
  resendApiKey: RESEND_API_KEY,
});

try {
  const result = await runPoller({
    env: process.env,
    state,
    clients,
  });

  if (result.aborted) {
    process.exit(4);
  }

  if (isLive && result.stateChanged) {
    saveStateFile(STATE_PATH, state, STATE_ENCRYPTION_KEY);
    console.log(`STATE: updated ${path.relative(__dirname, STATE_PATH)}`);
  }
} catch (err) {
  const code = err?.status ? `HTTP_${err.status}` : (err?.code || err?.name || "RUN_FAILED");
  console.error(`ERROR: poller failed (${code})`);
  process.exit(1);
}
