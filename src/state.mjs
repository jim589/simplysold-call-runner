import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ALG = "aes-256-gcm";
const MAX_PROCESSED = 1000;
const MAX_UNSCREENED = 500;

export function parseKey(hexKey) {
  const clean = String(hexKey || "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error("STATE_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)");
  }
  return Buffer.from(clean, "hex");
}

export function createEmptyState(nowIso = new Date().toISOString()) {
  return {
    schema_version: 1,
    seeded_at: nowIso,
    updated_at: nowIso,
    processed_calls: {},
    dnc_list: {},
    unscreened_calls: [],
  };
}

export function encryptState(stateObj, hexKey) {
  const key = parseKey(hexKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALG, key, iv);
  const plaintext = Buffer.from(JSON.stringify(stateObj), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify(
    {
      v: 1,
      alg: ALG,
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    },
    null,
    2,
  ) + "\n";
}

export function decryptState(rawEnvelope, hexKey) {
  const key = parseKey(hexKey);
  const env = typeof rawEnvelope === "string" ? JSON.parse(rawEnvelope) : rawEnvelope;
  if (!env || env.v !== 1 || env.alg !== ALG || !env.iv || !env.tag || !env.ciphertext) {
    throw new Error("Invalid encrypted state envelope");
  }
  const iv = Buffer.from(env.iv, "base64");
  const tag = Buffer.from(env.tag, "base64");
  const ciphertext = Buffer.from(env.ciphertext, "base64");
  const decipher = crypto.createDecipheriv(ALG, key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  const parsed = JSON.parse(plaintext);
  return {
    schema_version: parsed.schema_version ?? 1,
    seeded_at: parsed.seeded_at ?? null,
    updated_at: parsed.updated_at ?? null,
    processed_calls: parsed.processed_calls && typeof parsed.processed_calls === "object" ? parsed.processed_calls : {},
    dnc_list: parsed.dnc_list && typeof parsed.dnc_list === "object" ? parsed.dnc_list : {},
    unscreened_calls: Array.isArray(parsed.unscreened_calls) ? parsed.unscreened_calls : [],
  };
}

export function loadStateFile(filePath, hexKey) {
  const raw = fs.readFileSync(filePath, "utf8");
  return decryptState(raw, hexKey);
}

export function saveStateFile(filePath, stateObj, hexKey) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const encrypted = encryptState(stateObj, hexKey);
  const tmp = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, encrypted, "utf8");
  fs.renameSync(tmp, filePath);
}

export function trimProcessedCalls(processedCalls, maxEntries = MAX_PROCESSED) {
  const entries = Object.entries(processedCalls);
  if (entries.length <= maxEntries) return processedCalls;
  return Object.fromEntries(entries.slice(-maxEntries));
}

export function appendUnscreened(unscreenedCalls, entry, maxEntries = MAX_UNSCREENED) {
  const next = [...unscreenedCalls, entry];
  return next.length > maxEntries ? next.slice(-maxEntries) : next;
}
