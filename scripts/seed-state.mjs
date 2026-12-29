#!/usr/bin/env node
// Seed or refresh state/sarah-state.enc from local JSON ledger files.
// Never prints phone numbers or encryption keys.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEmptyState, saveStateFile, trimProcessedCalls } from "../src/state.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
}

const processedPath = getArg("--processed", "");
const dncPath = getArg("--dnc", "");
const unscreenedPath = getArg("--unscreened", "");
const outPath = getArg("--out", path.join(repoRoot, "state", "sarah-state.enc"));
const keyHex = String(process.env.STATE_ENCRYPTION_KEY || "").trim();

if (!keyHex) {
  console.error("ERROR: STATE_ENCRYPTION_KEY env var is required");
  process.exit(2);
}
if (!processedPath) {
  console.error("Usage: STATE_ENCRYPTION_KEY=<hex> node scripts/seed-state.mjs --processed <file> [--dnc <file>] [--unscreened <file>] [--out <file>]");
  process.exit(2);
}

const processedRaw = JSON.parse(fs.readFileSync(processedPath, "utf8"));
const dncRaw = dncPath && fs.existsSync(dncPath) ? JSON.parse(fs.readFileSync(dncPath, "utf8")) : {};
const unscreened = [];
if (unscreenedPath && fs.existsSync(unscreenedPath)) {
  const lines = fs.readFileSync(unscreenedPath, "utf8").split("\n").filter(Boolean);
  for (const line of lines) {
    try { unscreened.push(JSON.parse(line)); } catch {}
  }
}

const nowIso = new Date().toISOString();
const state = createEmptyState(nowIso);
state.processed_calls = trimProcessedCalls(processedRaw);
state.dnc_list = dncRaw;
state.unscreened_calls = unscreened.slice(-500);

saveStateFile(outPath, state, keyHex);
console.log(
  `Seeded encrypted state: ${Object.keys(state.processed_calls).length} processed calls, ${Object.keys(state.dnc_list).length} DNC entries, ${state.unscreened_calls.length} unscreened -> ${path.relative(repoRoot, outPath)}`,
);
