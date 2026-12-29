import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createEmptyState, encryptState, decryptState } from "../src/state.mjs";
import { hasNoFirstName, parseOwnNumbers, maskPhone, RESIMPLI_CONFIG } from "../src/rules.mjs";
import { runPoller, processCall } from "../src/runner.mjs";

const NOW = new Date("2026-12-29T01:00:00.000Z");
const RECENT = "2026-12-29T00:55:00.000Z";
const OLD = "2026-12-25T00:00:00.000Z";

const TEST_ALERT_EMAIL = "alerts@example.com";
const TEST_OWN_NUMBER = "5555550199";
const TEST_ENV_LIVE = {
  MODE: "live",
  DRY_RUN: "false",
  ALERT_EMAIL: TEST_ALERT_EMAIL,
  SARAH_NUMBERS: TEST_OWN_NUMBER,
};

function makeClients({
  calls = [],
  analysisById = {},
  resimpliResponse = { ok: true, status: 201, leadId: "lead_123", error: "" },
  emailResponse = { ok: true, status: 200, id: "email_1" },
} = {}) {
  const callsLog = { analyze: [], resimpli: [], emails: [] };
  return {
    callsLog,
    async fetchBlandCalls() {
      return { status: 200, calls };
    },
    async analyzeBlandCall(callId) {
      callsLog.analyze.push(callId);
      const a = analysisById[callId];
      if (!a) return { ok: false, status: 500, error: "HTTP_500", analysis: null };
      return { ok: true, status: 200, analysis: a };
    },
    async createResimpliLead(payload) {
      callsLog.resimpli.push(payload);
      return resimpliResponse;
    },
    async sendEmail(msg) {
      callsLog.emails.push(msg);
      return emailResponse;
    },
  };
}

test("named inbound call -> creates REsimpli v6 lead with exact IDs + sends alert email", async () => {
  const state = createEmptyState(NOW.toISOString());
  const callId = "11111111-1111-1111-1111-111111111111";
  const clients = makeClients({
    calls: [{ call_id: callId, from: "+15555550101", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT }],
    analysisById: {
      [callId]: {
        caller_name: "Jane Doe",
        property_address: "123 Main St, Springfield, IL 62701",
        dnc: "NO",
        lead_temp: "HOT",
        situation: "Relocating soon, wants cash sale",
        condition: "Needs roof and kitchen",
        timeline: "Within 30 days",
        vacancy: "Vacant",
        mortgage_status: "Free and clear",
        price_expectation: "$120,000",
        callback_time: "Tomorrow morning",
        flags: "None",
      },
    },
  });

  const res = await runPoller({
    env: TEST_ENV_LIVE,
    state,
    clients,
    now: NOW,
    log: () => {},
  });

  assert.equal(res.ok, true);
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].action, "create_lead");
  assert.equal(clients.callsLog.resimpli.length, 1);
  const p = clients.callsLog.resimpli[0];
  assert.equal(p.contactDetails.firstName, "Jane");
  assert.equal(p.contactDetails.lastName, "Doe");
  assert.equal(p.contactDetails.phoneNumbers[0].phoneNumber, "5555550101");
  assert.equal(p.marketingCampignId, RESIMPLI_CONFIG.marketingCampignId);
  assert.equal(p.marketId, RESIMPLI_CONFIG.marketId);
  assert.equal(p.pipelineId, RESIMPLI_CONFIG.pipelineId);
  assert.equal(p.mainStatusId, RESIMPLI_CONFIG.mainStatusId);
  assert.equal(p.address, "123 Main St, Springfield, IL 62701");

  assert.equal(clients.callsLog.emails.length, 1);
  assert.equal(clients.callsLog.emails[0].to, TEST_ALERT_EMAIL);
  assert.equal(clients.callsLog.emails[0].subject, "New Lead from Sarah: Jane Doe [HOT]");
  assert.match(clients.callsLog.emails[0].text, /leadsId=lead_123/);
  assert.ok(state.processed_calls[callId]);
});

test("CRM failure still sends [NOT IN CRM - add manually] email so no call is lost", async () => {
  const state = createEmptyState(NOW.toISOString());
  const callId = "11111111-1111-1111-1111-222222222222";
  const clients = makeClients({
    calls: [{ call_id: callId, from: "+15555550102", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT }],
    analysisById: {
      [callId]: { caller_name: "Bob Smith", property_address: "Unknown", dnc: "NO", lead_temp: "WARM" },
    },
    resimpliResponse: { ok: false, status: 500, leadId: "", error: "HTTP_500" },
  });

  const res = await runPoller({ env: TEST_ENV_LIVE, state, clients, now: NOW, log: () => {} });
  assert.equal(res.results[0].leadCreated, false);
  assert.equal(clients.callsLog.emails.length, 1);
  assert.match(clients.callsLog.emails[0].subject, /^\[NOT IN CRM - add manually\] New Lead from Sarah: Bob Smith \[WARM\]$/);
});

test("no-first-name rule: blank, 'there', 'N/A', 'Unknown' -> logged as unscreened + email, NO REsimpli lead", async () => {
  for (const badName of ["", "there", "N/A", "Unknown", "Unknown Caller", "The caller did not provide a name", "---"]) {
    assert.equal(hasNoFirstName(badName), true, `expected hasNoFirstName("${badName}") === true`);
  }
  assert.equal(hasNoFirstName("Alex Rivera"), false);
  assert.equal(hasNoFirstName("Mary"), false);

  const state = createEmptyState(NOW.toISOString());
  const calls = [
    { call_id: "22222222-1111-1111-1111-000000000001", from: "+15555550111", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT },
    { call_id: "22222222-1111-1111-1111-000000000002", from: "+15555550112", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT },
    { call_id: "22222222-1111-1111-1111-000000000003", from: "+15555550113", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT },
  ];
  const clients = makeClients({
    calls,
    analysisById: {
      "22222222-1111-1111-1111-000000000001": { caller_name: "", dnc: "NO", lead_temp: "COLD" },
      "22222222-1111-1111-1111-000000000002": { caller_name: "there", dnc: "NO", lead_temp: "COLD" },
      "22222222-1111-1111-1111-000000000003": { caller_name: "N/A", dnc: "NO", lead_temp: "UNKNOWN" },
    },
  });

  const res = await runPoller({ env: TEST_ENV_LIVE, state, clients, now: NOW, log: () => {} });
  assert.equal(res.ok, true);
  assert.equal(clients.callsLog.resimpli.length, 0);
  assert.equal(clients.callsLog.emails.length, 3);
  assert.equal(state.unscreened_calls.length, 3);
  assert.equal(clients.callsLog.emails[0].subject, "Unscreened call (no name) - not added to drip - 5555550111");
  assert.equal(clients.callsLog.emails[1].subject, "Unscreened call (no name) - not added to drip - 5555550112");
  assert.equal(clients.callsLog.emails[2].subject, "Unscreened call (no name) - not added to drip - 5555550113");
});

test("DNC list match, DNC YES analysis, and missing DNC safe-fail -> all skip (no lead, no email)", async () => {
  const state = createEmptyState(NOW.toISOString());
  state.dnc_list["5555550121"] = { date: RECENT, name: "On List", address: "" };

  const calls = [
    { call_id: "33333333-1111-1111-1111-000000000001", from: "+15555550121", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT },
    { call_id: "33333333-1111-1111-1111-000000000002", from: "+15555550122", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT },
    { call_id: "33333333-1111-1111-1111-000000000003", from: "+15555550123", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT },
  ];
  const clients = makeClients({
    calls,
    analysisById: {
      "33333333-1111-1111-1111-000000000001": { caller_name: "Alice Listed", dnc: "NO", lead_temp: "HOT" },
      "33333333-1111-1111-1111-000000000002": { caller_name: "Bob Dnc", dnc: "The caller said YES, stop calling", lead_temp: "COLD" },
      "33333333-1111-1111-1111-000000000003": { caller_name: "Carol Missing", dnc: "", lead_temp: "WARM" },
    },
  });

  const res = await runPoller({ env: TEST_ENV_LIVE, state, clients, now: NOW, log: () => {} });
  assert.deepEqual(
    res.results.map((r) => r.action),
    ["skip_dnc_list", "skip_dnc_yes", "skip_missing_dnc"],
  );
  assert.equal(clients.callsLog.resimpli.length, 0);
  assert.equal(clients.callsLog.emails.length, 0);
});

test("outbound FB callback -> email only, no REsimpli lead, adds DNC if YES", async () => {
  const state = createEmptyState(NOW.toISOString());
  const callId = "44444444-1111-1111-1111-000000000001";
  const call = {
    call_id: callId,
    from: "+15555550199",
    to: "+15555550131",
    inbound: false,
    direction: "outbound",
    completed: true,
    status: "completed",
    created_at: RECENT,
    metadata: { source: "fb-lead-sweeper", fb_lead_id: "fb_999" },
  };
  const clients = makeClients({
    analysisById: {
      [callId]: {
        caller_name: "Dave Example",
        property_address: "456 Oak Ave, Springfield, IL",
        dnc: "YES",
        lead_temp: "COLD",
        situation: "Not interested",
      },
    },
  });

  const r = await processCall({
    call,
    state,
    clients,
    isLive: true,
    alertEmail: TEST_ALERT_EMAIL,
    ownNumbers: parseOwnNumbers(TEST_OWN_NUMBER),
    now: NOW,
    log: () => {},
  });
  assert.equal(r.action, "outbound_callback");
  assert.equal(r.obDnc, true);
  assert.equal(clients.callsLog.resimpli.length, 0);
  assert.equal(clients.callsLog.emails.length, 1);
  assert.equal(clients.callsLog.emails[0].to, TEST_ALERT_EMAIL);
  assert.equal(clients.callsLog.emails[0].subject, "FB callback outcome: Dave Example [COLD] - DNC");
  assert.ok(state.dnc_list["5555550131"]);
});

test("already in ledger -> skip with zero analyze/CRM/email calls", async () => {
  const callId = "55555555-1111-1111-1111-000000000001";
  const state = createEmptyState(NOW.toISOString());
  state.processed_calls[callId] = "2026-12-28T22:45:05+00:00";

  const clients = makeClients({
    calls: [{ call_id: callId, from: "+15555550141", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT }],
  });

  const res = await runPoller({ env: TEST_ENV_LIVE, state, clients, now: NOW, log: () => {} });
  assert.equal(res.alreadyProcessed, 1);
  assert.equal(res.candidateCount, 0);
  assert.equal(clients.callsLog.analyze.length, 0);
  assert.equal(clients.callsLog.resimpli.length, 0);
  assert.equal(clients.callsLog.emails.length, 0);
});

test("safety cap: calls older than MAX_CALL_AGE_HOURS are never dispatched", async () => {
  const state = createEmptyState(NOW.toISOString());
  const clients = makeClients({
    calls: [{ call_id: "66666666-1111-1111-1111-000000000001", from: "+15555550151", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: OLD }],
  });

  const res = await runPoller({ env: { ...TEST_ENV_LIVE, MAX_CALL_AGE_HOURS: "24" }, state, clients, now: NOW, log: () => {} });
  assert.equal(res.ok, true);
  assert.equal(res.tooOld, 1);
  assert.equal(res.candidateCount, 0);
  assert.equal(clients.callsLog.analyze.length, 0);
});

test("safety cap: aborts entire run if more than MAX_DISPATCH_PER_RUN calls would dispatch", async () => {
  const state = createEmptyState(NOW.toISOString());
  const calls = Array.from({ length: 6 }, (_, i) => ({
    call_id: `77777777-1111-1111-1111-00000000000${i}`,
    from: `+1555555016${i}`,
    to: "+15555550199",
    inbound: true,
    completed: true,
    status: "completed",
    created_at: RECENT,
  }));
  const clients = makeClients({ calls });

  const res = await runPoller({ env: { ...TEST_ENV_LIVE, MAX_DISPATCH_PER_RUN: "5" }, state, clients, now: NOW, log: () => {} });
  assert.equal(res.ok, false);
  assert.equal(res.aborted, true);
  assert.equal(clients.callsLog.analyze.length, 0);
  assert.equal(clients.callsLog.resimpli.length, 0);
  assert.equal(clients.callsLog.emails.length, 0);
});

test("dry-run mode computes everything with zero external writes and zero state mutation", async () => {
  const state = createEmptyState(NOW.toISOString());
  const callId = "88888888-1111-1111-1111-000000000001";
  const clients = makeClients({
    calls: [{ call_id: callId, from: "+15555550171", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT }],
    analysisById: {
      [callId]: { caller_name: "Dry Run Caller", property_address: "999 Test Rd, Springfield, IL", dnc: "NO", lead_temp: "HOT" },
    },
  });

  const res = await runPoller({
    env: { MODE: "dry-run", DRY_RUN: "true", DRY_RUN_ANALYZE: "true", ALERT_EMAIL: TEST_ALERT_EMAIL, SARAH_NUMBERS: TEST_OWN_NUMBER },
    state,
    clients,
    now: NOW,
    log: () => {},
  });
  assert.equal(res.ok, true);
  assert.equal(res.isLive, false);
  assert.equal(res.results[0].action, "create_lead");
  assert.equal(clients.callsLog.resimpli.length, 0);
  assert.equal(clients.callsLog.emails.length, 0);
  assert.equal(Object.keys(state.processed_calls).length, 0);
});

test("encrypted state round-trip hides phone numbers and rejects tampering", () => {
  const key = crypto.randomBytes(32).toString("hex");
  const state = createEmptyState(NOW.toISOString());
  state.dnc_list["5555550188"] = { date: RECENT, name: "Secret Caller", address: "123 Secret Ln" };
  state.processed_calls["abc-1234"] = RECENT;

  const enc = encryptState(state, key);
  assert.equal(enc.includes("5555550188"), false, "ciphertext must not contain plaintext phone");
  assert.equal(enc.includes("Secret Caller"), false, "ciphertext must not contain plaintext name");

  const dec = decryptState(enc, key);
  assert.deepEqual(dec.dnc_list["5555550188"], state.dnc_list["5555550188"]);
  assert.equal(dec.processed_calls["abc-1234"], RECENT);

  // Tamper check
  const env = JSON.parse(enc);
  env.ciphertext = "AAAA" + env.ciphertext.slice(4);
  assert.throws(() => decryptState(env, key));
});

test("public log hygiene: sample run logs contain no full phone, name, address, email, or API response PII", async () => {
  assert.equal(maskPhone("+15555550191"), "***-***-0191");

  const state = createEmptyState(NOW.toISOString());
  const call1 = "99999999-1111-1111-1111-000000000001";
  const call2 = "99999999-1111-1111-1111-000000000002";
  const logs = [];
  const clients = makeClients({
    calls: [
      { call_id: call1, from: "+15555550191", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT },
      { call_id: call2, from: "+15555550192", to: "+15555550199", inbound: true, completed: true, status: "completed", created_at: RECENT },
    ],
    analysisById: {
      [call1]: {
        caller_name: "Evelyn Vance",
        property_address: "742 Evergreen Terrace, Springfield, IL 62704",
        dnc: "NO",
        lead_temp: "HOT",
        situation: "Urgent private situation text",
      },
      [call2]: {
        caller_name: "",
        property_address: "888 Maple Ct, Springfield, IL 62704",
        dnc: "NO",
        lead_temp: "COLD",
        situation: "Unscreened private note",
      },
    },
    // Simulate API errors that try to include PII in error fields
    resimpliResponse: { ok: false, status: 422, leadId: "", error: "Invalid phone 5555550191 for Evelyn Vance at 742 Evergreen Terrace" },
    emailResponse: { ok: false, status: 400, error: "Rejected recipient alerts@example.com for Evelyn Vance" },
  });

  await runPoller({
    env: TEST_ENV_LIVE,
    state,
    clients,
    now: NOW,
    log: (line) => logs.push(String(line)),
  });

  const combined = logs.join("\n");
  for (const forbidden of [
    "5555550191",
    "5555550192",
    "5555550199",
    "Evelyn",
    "Vance",
    "742 Evergreen",
    "888 Maple",
    "Urgent private situation",
    "Unscreened private note",
    "alerts@example.com",
  ]) {
    assert.equal(combined.includes(forbidden), false, `log output must not contain PII: ${forbidden}`);
  }
  // Confirm call IDs are still present for operational debugging
  assert.equal(combined.includes(call1), true);
  assert.equal(combined.includes(call2), true);
});
