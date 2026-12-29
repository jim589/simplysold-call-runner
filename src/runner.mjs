import {
  cleanAnalysisField,
  normalizeLeadTemp,
  normalizePhone,
  parseOwnNumbers,
  isOutboundCall,
  isValidCallId,
  hasNoFirstName,
  sanitizeLog,
  buildResimpliLeadPayload,
  buildOutboundCallbackEmail,
  buildUnscreenedEmail,
  buildNewLeadEmail,
} from "./rules.mjs";
import { trimProcessedCalls, appendUnscreened } from "./state.mjs";

function safeErrorCode(value, fallback) {
  const clean = String(value ?? "").trim();
  return /^[A-Z0-9_\-]{2,40}$/.test(clean) ? clean : fallback;
}

export async function processCall({
  call,
  state,
  clients,
  isLive,
  alertEmail = "",
  ownNumbers = new Set(),
  now = new Date(),
  log = console.log,
  dryRunAnalyze = false,
}) {
  const callId = call.call_id || call.c_id || "";
  const nowIso = now.toISOString();

  if (!isValidCallId(callId)) {
    return { callId, action: "skip_invalid_id", stateChanged: false };
  }
  if (Object.prototype.hasOwnProperty.call(state.processed_calls, callId)) {
    return { callId, action: "skip_already_processed", stateChanged: false };
  }

  // Dry-run without analyze: do not spend Bland analyze credits on cron dry-runs
  if (!isLive && !dryRunAnalyze) {
    return { callId, action: "would_dispatch", stateChanged: false };
  }

  // Claim call_id in ledger first (atomic dedup)
  let stateChanged = false;
  if (isLive) {
    state.processed_calls[callId] = nowIso;
    state.processed_calls = trimProcessedCalls(state.processed_calls);
    state.updated_at = nowIso;
    stateChanged = true;
  }

  const analyzeRes = await clients.analyzeBlandCall(callId);
  if (!analyzeRes?.ok || !analyzeRes?.analysis) {
    log(`ERROR: analyze failed for call_id=${callId} (HTTP ${analyzeRes?.status ?? 0}) - aborting, no lead created`);
    return { callId, action: "abort_analyze_empty", stateChanged };
  }
  const analysis = analyzeRes.analysis;

  const callerName = cleanAnalysisField(analysis.caller_name);
  const propertyAddr = cleanAnalysisField(analysis.property_address);
  const dnc = String(analysis.dnc ?? "").trim().toUpperCase();
  const leadTemp = normalizeLeadTemp(analysis.lead_temp);

  const outbound = isOutboundCall(call, ownNumbers);
  const leadNum = outbound ? call.to : call.from;
  const phone = normalizePhone(leadNum);

  if (phone.length < 10) {
    log(`SKIP: unparseable phone call_id=${callId}`);
    return { callId, action: "skip_unparseable_phone", stateChanged };
  }

  // 1. Outbound callback: no REsimpli lead; honor DNC; email outcome
  if (outbound) {
    const obDnc = dnc.includes("YES");
    const email = buildOutboundCallbackEmail({
      alertEmail,
      callId,
      phone,
      callerName,
      propertyAddress: propertyAddr,
      leadTemp,
      dnc,
      obDnc,
      analysis,
      fbLeadId: call?.metadata?.fb_lead_id,
    });
    if (isLive) {
      if (obDnc) {
        state.dnc_list[phone] = {
          date: nowIso,
          name: sanitizeLog(callerName),
          address: sanitizeLog(propertyAddr),
        };
        stateChanged = true;
      }
      const mailRes = await clients.sendEmail(email);
      log(`EMAIL ${mailRes?.ok ? "sent" : "FAILED"} call_id=${callId}${mailRes?.ok ? "" : ` status=${mailRes?.status ?? 0} code=${safeErrorCode(mailRes?.error, "EMAIL_ERROR")}`}`);
    }
    log(`${isLive ? "OUTBOUND" : "DRY-RUN WOULD OUTBOUND"} call_id=${callId} temp=${leadTemp} dnc=${obDnc ? "YES" : "no"} - no REsimpli lead`);
    return { callId, action: "outbound_callback", obDnc, email, stateChanged };
  }

  // 2. DNC list check
  if (Object.prototype.hasOwnProperty.call(state.dnc_list, phone)) {
    log(`DNC-list skip call_id=${callId}`);
    return { callId, action: "skip_dnc_list", stateChanged };
  }

  // 3. Missing-DNC safe-fail
  if (dnc === "") {
    log(`WARN: DNC answer missing for call_id=${callId} - treating as DNC, skipping to be safe`);
    return { callId, action: "skip_missing_dnc", stateChanged };
  }

  // 4. DNC YES check
  if (dnc.includes("YES")) {
    log(`DNC skip call_id=${callId}`);
    return { callId, action: "skip_dnc_yes", stateChanged };
  }

  // 5. No usable first name -> log unscreened + marked email, NO REsimpli lead
  if (hasNoFirstName(callerName)) {
    const unscreenedEntry = {
      call_id: callId,
      phone,
      from: String(call.from ?? ""),
      time: nowIso,
      name_raw: sanitizeLog(analysis.caller_name ?? ""),
      lead_temp: leadTemp,
      property_address: sanitizeLog(propertyAddr),
      situation: sanitizeLog(analysis.situation ?? ""),
    };
    const email = buildUnscreenedEmail({
      alertEmail,
      callId,
      phone,
      nameRaw: unscreenedEntry.name_raw,
      propertyAddress: unscreenedEntry.property_address,
      leadTemp,
      analysis,
    });
    if (isLive) {
      state.unscreened_calls = appendUnscreened(state.unscreened_calls, unscreenedEntry);
      stateChanged = true;
      const mailRes = await clients.sendEmail(email);
      log(`EMAIL ${mailRes?.ok ? "sent" : "FAILED"} call_id=${callId}${mailRes?.ok ? "" : ` status=${mailRes?.status ?? 0} code=${safeErrorCode(mailRes?.error, "EMAIL_ERROR")}`}`);
    }
    log(`${isLive ? "UNSCREENED" : "DRY-RUN WOULD UNSCREENED"} (no first name) call_id=${callId} - not sent to REsimpli`);
    return { callId, action: "unscreened_no_name", unscreenedEntry, email, stateChanged };
  }

  // 6. Named inbound lead -> REsimpli v6 lead/add + alert email
  const leadPayload = buildResimpliLeadPayload({
    callId,
    phone,
    callerName,
    propertyAddress: propertyAddr,
    leadTemp,
    analysis,
  });

  let leadCreated = true;
  let leadId = "";
  let crmStatus = 0;

  if (isLive) {
    const rsRes = await clients.createResimpliLead(leadPayload);
    leadCreated = rsRes.ok;
    leadId = rsRes.leadId || "";
    crmStatus = rsRes.status;
    if (!leadCreated) {
      log(`ERROR: REsimpli HTTP ${rsRes.status} call_id=${callId} code=${safeErrorCode(rsRes.error, "CRM_ERROR")}`);
    } else {
      log(`OK: lead created call_id=${callId} temp=${leadTemp} lead_id=${leadId}`);
    }
  } else {
    log(`DRY-RUN WOULD CREATE LEAD call_id=${callId} temp=${leadTemp}`);
  }

  const email = buildNewLeadEmail({
    alertEmail,
    callId,
    phone,
    from: String(call.from ?? ""),
    callerName,
    propertyAddress: propertyAddr,
    leadTemp,
    dnc,
    analysis,
    leadCreated,
    leadId,
  });

  if (isLive) {
    const mailRes = await clients.sendEmail(email);
    log(`EMAIL ${mailRes?.ok ? "sent" : "FAILED"} call_id=${callId}${mailRes?.ok ? "" : ` status=${mailRes?.status ?? 0} code=${safeErrorCode(mailRes?.error, "EMAIL_ERROR")}`}`);
  }

  return {
    callId,
    action: "create_lead",
    leadCreated,
    leadId,
    crmStatus,
    leadPayload,
    email,
    stateChanged,
  };
}

export async function runPoller({
  env = {},
  state,
  clients,
  now = new Date(),
  log = console.log,
}) {
  const dryRunFlag = String(env.DRY_RUN ?? "true").toLowerCase();
  const modeFlag = String(env.MODE ?? "dry-run").toLowerCase();
  const isLive = modeFlag === "live" && dryRunFlag === "false";
  const limit = Number(env.LIMIT || 50);
  const maxAgeHours = Number(env.MAX_CALL_AGE_HOURS ?? 24);
  const maxDispatchPerRun = Number(env.MAX_DISPATCH_PER_RUN ?? 5);
  const overrideSafetyCaps = String(env.OVERRIDE_SAFETY_CAPS ?? "false").toLowerCase() === "true";
  const dryRunAnalyze = String(env.DRY_RUN_ANALYZE ?? "false").toLowerCase() === "true";
  const includeFbOutbound = String(env.POLL_INCLUDE_FB_OUTBOUND ?? "false").toLowerCase() === "true";
  const alertEmail = String(env.ALERT_EMAIL || "").trim();
  const ownNumbers = parseOwnNumbers(env.SARAH_NUMBERS || "");

  log(`mode: ${isLive ? "LIVE" : "DRY-RUN"} (limit=${limit}, maxAgeHours=${maxAgeHours}, maxDispatchPerRun=${maxDispatchPerRun}, overrideCaps=${overrideSafetyCaps})`);
  log(`state: ${Object.keys(state.processed_calls).length} processed calls, ${Object.keys(state.dnc_list).length} DNC entries, ${state.unscreened_calls.length} unscreened`);

  const { status, calls } = await clients.fetchBlandCalls(limit);
  log(`Bland GET /v1/calls?limit=${limit} HTTP ${status} (${calls.length} calls)`);

  const cutoffMs = now.getTime() - maxAgeHours * 3600 * 1000;
  const rows = [];
  const candidates = [];
  let alreadyProcessed = 0;
  let notEligible = 0;
  let tooOld = 0;

  for (const c of calls) {
    const cid = c.call_id || c.c_id || "";
    const done = c.completed === true || c.status === "completed";
    const inbound = c.inbound === true;
    const isFbOutbound = includeFbOutbound && c?.metadata?.source === "fb-lead-sweeper";
    const inLedger = cid && Object.prototype.hasOwnProperty.call(state.processed_calls, cid);

    if (!isValidCallId(cid)) {
      notEligible++;
      rows.push({ cid: cid || "(missing)", created_at: c.created_at || "", dir: inbound ? "inbound" : "outbound", status: c.status || "", verdict: "invalid call_id" });
      continue;
    }
    if (inLedger) {
      alreadyProcessed++;
      rows.push({ cid, created_at: c.created_at || "", dir: inbound ? "inbound" : "outbound", status: c.status || (done ? "completed" : ""), verdict: "already processed" });
      continue;
    }
    if (!done || (!inbound && !isFbOutbound)) {
      notEligible++;
      rows.push({ cid, created_at: c.created_at || "", dir: inbound ? "inbound" : "outbound", status: c.status || (done ? "completed" : ""), verdict: `not eligible (${inbound ? "inbound" : "outbound"}, ${done ? "completed" : c.status || "not completed"})` });
      continue;
    }

    const createdMs = Date.parse(c.created_at || "");
    if (!overrideSafetyCaps && (!Number.isFinite(createdMs) || createdMs < cutoffMs)) {
      tooOld++;
      rows.push({ cid, created_at: c.created_at || "", dir: inbound ? "inbound" : "outbound", status: c.status || "completed", verdict: `SAFETY CAP: older than ${maxAgeHours}h (skipped)` });
      continue;
    }

    candidates.push(c);
    rows.push({ cid, created_at: c.created_at || "", dir: inbound ? "inbound" : "outbound", status: c.status || "completed", verdict: isLive ? "QUEUED" : "WOULD DISPATCH" });
  }

  // Sort candidates oldest-first so chronological order is preserved
  candidates.sort((a, b) => (Date.parse(a.created_at || "") || 0) - (Date.parse(b.created_at || "") || 0));

  log("");
  log("call_id                               | created_at (UTC)          | dir      | status     | verdict");
  for (const r of rows) {
    log(`${String(r.cid).padEnd(37)} | ${String(r.created_at).padEnd(25)} | ${r.dir.padEnd(8)} | ${String(r.status).padEnd(10)} | ${r.verdict}`);
  }
  log("");

  // Safety cap: max dispatch per run
  if (!overrideSafetyCaps && candidates.length > maxDispatchPerRun) {
    const msg = `SAFETY CAP ABORT: ${candidates.length} calls would dispatch in one run (cap=${maxDispatchPerRun}). Set OVERRIDE_SAFETY_CAPS=true after reviewing ledger.`;
    log(msg);
    return {
      ok: false,
      aborted: true,
      abortReason: msg,
      isLive,
      fetched: calls.length,
      alreadyProcessed,
      notEligible,
      tooOld,
      candidateCount: candidates.length,
      results: [],
      stateChanged: false,
    };
  }

  const results = [];
  let stateChanged = false;
  for (const call of candidates) {
    const res = await processCall({
      call,
      state,
      clients,
      isLive,
      alertEmail,
      ownNumbers,
      now,
      log,
      dryRunAnalyze,
    });
    results.push(res);
    if (res.stateChanged) stateChanged = true;
  }

  log(`SUMMARY ${isLive ? "live" : "dry-run"}: Bland HTTP ${status}; ${calls.length} recent; ${alreadyProcessed} in ledger; ${candidates.length} ${isLive ? "processed" : "WOULD DISPATCH"}; ${tooOld} too old; ${notEligible} not eligible`);

  return {
    ok: true,
    aborted: false,
    isLive,
    fetched: calls.length,
    alreadyProcessed,
    notEligible,
    tooOld,
    candidateCount: candidates.length,
    results,
    stateChanged,
  };
}
