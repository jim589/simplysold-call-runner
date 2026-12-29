// Call routing, DNC, no-first-name screening, CRM payload, and email alert rules.

export const FROM_EMAIL = "jim@simplysoldllc.com";
export const FROM_NAME = "Simply Sold Leads";

export const RESIMPLI_CONFIG = Object.freeze({
  endpoint: "https://api.resimpli.com/api/v6/openapi/lead/add",
  marketingCampignId: "6aa4e717ab4bfde2eb59fb04", // v6 campaign id (exact REsimpli field spelling)
  marketId: "6a159da84448322cbb69f902",
  pipelineId: "6aa4db84d18014f8fc53ed3d", // Active Leads
  mainStatusId: "6aa4db84d18014f8fc53ed3e", // New Leads
});

export function parseOwnNumbers(raw) {
  const set = new Set();
  for (const part of String(raw ?? "").split(",")) {
    const digits = part.replace(/\D/g, "").slice(-10);
    if (digits.length === 10) set.add(digits);
  }
  return set;
}

export function maskPhone(raw) {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length < 4) return "***-***-****";
  return `***-***-${digits.slice(-4)}`;
}

export const BLAND_ANALYZE_QUESTIONS = [
  ["What is the caller's full name? Return the name only, no explanation.", "string"],
  ['What is the property address the caller wants to sell? Full address or "Unknown".', "string"],
  ["Did the caller ask not to be contacted or request DNC? YES or NO only.", "string"],
  ["Rate this lead: HOT, WARM, or COLD. One word only.", "string"],
  ["Why does the caller want to sell? One or two sentences.", "string"],
  ['Property condition? One sentence or "Not mentioned".', "string"],
  ['Timeline to sell? One sentence or "Not mentioned".', "string"],
  ['Is the property vacant, owner-occupied, or tenant-occupied? A few words or "Not mentioned".', "string"],
  ["Mortgage status: free and clear, current, behind on payments, or unknown? A few words.", "string"],
  ['Did the caller share a price expectation? The number/range as stated, or "Not mentioned".', "string"],
  ['Best callback time the caller gave? A few words or "Not mentioned".', "string"],
  [
    'List any that apply: foreclosure or urgent deadline, mortgage behind, probate/estate, listed with a realtor, under contract, leaseback needed, bankruptcy, lien, power of attorney, multiple decision makers, wholesaler/bird dog, repeat caller, elderly caller, scam concern, asked for email. Comma-separated list or "None".',
    "string",
  ],
];

export const BLAND_ANALYZE_KEYS = [
  "caller_name",
  "property_address",
  "dnc",
  "lead_temp",
  "situation",
  "condition",
  "timeline",
  "vacancy",
  "mortgage_status",
  "price_expectation",
  "callback_time",
  "flags",
];

const JUNK_STRINGS = new Set([
  "null",
  "none",
  "n/a",
  "na",
  "unknown",
  "unknown caller",
  "not provided",
  "not mentioned",
]);

const NO_FIRST_NAME_PLACEHOLDERS = new Set([
  "null", "none", "n/a", "na", "unknown", "unknown caller", "unknown callers",
  "not provided", "not mentioned", "caller", "callers", "the caller",
  "caller unknown", "caller name", "name unknown", "no name", "no name given",
  "no name provided", "name not provided", "name not given", "not given",
  "not available", "unavailable", "anonymous", "private", "private caller",
  "restricted", "withheld", "undefined", "nil", "null caller", "homeowner",
  "seller", "customer", "user", "there", "n.a.", "n.a", "-", "--", "?",
]);

export function sanitizeLog(value) {
  return String(value ?? "")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

export function isValidCallId(callId) {
  return typeof callId === "string" && /^[a-zA-Z0-9_\-\.]{4,128}$/.test(callId);
}

export function normalizePhone(raw) {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length === 11 && digits[0] === "1") {
    digits = digits.slice(1);
  }
  return digits;
}

export function cleanAnalysisField(value) {
  const s = String(value ?? "");
  if (JUNK_STRINGS.has(s.trim().toLowerCase())) return "";
  return s;
}

export function normalizeLeadTemp(raw) {
  const upper = String(raw ?? "UNKNOWN").trim().toUpperCase();
  return upper === "HOT" || upper === "WARM" || upper === "COLD" ? upper : "UNKNOWN";
}

export function isOutboundCall(call, ownNumbers = new Set()) {
  const meta = call?.metadata && typeof call.metadata === "object" ? call.metadata : {};
  const fromDigits = String(call?.from ?? "").replace(/\D/g, "");
  const from10 = fromDigits.slice(-10);
  return (
    meta.source === "fb-lead-sweeper" ||
    String(call?.direction ?? "").toLowerCase() === "outbound" ||
    call?.inbound === false ||
    (ownNumbers instanceof Set && ownNumbers.has(from10))
  );
}

export function hasNoFirstName(name) {
  const raw = String(name ?? "");
  const full = raw.trim().toLowerCase().replace(/[ \t\n\r\0\x0B.]+$/, "");
  if (
    full === "" ||
    NO_FIRST_NAME_PLACEHOLDERS.has(full) ||
    NO_FIRST_NAME_PLACEHOLDERS.has(full.replace(/[^a-z0-9/ ]/g, ""))
  ) {
    return true;
  }
  const parts = raw.trim().split(/\s+/);
  const first = parts[0] ?? "";
  if (!/\p{L}/u.test(first)) return true;
  const norm = first.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();
  if (norm === "" || NO_FIRST_NAME_PLACEHOLDERS.has(norm)) return true;
  if (
    /^(the\s+)?caller\b/.test(full) ||
    /\b(did not|didn't|not)\s+(provide|give|state|share|mention)\b/.test(full)
  ) {
    return true;
  }
  return false;
}

export function buildResimpliLeadPayload({ callId, phone, callerName, propertyAddress, leadTemp, analysis }) {
  const addrClean = String(propertyAddress ?? "").trim();
  const sendAddr = /\d/.test(addrClean) && addrClean.length > 8 ? addrClean : "";

  const trimmedName = String(callerName ?? "").trim();
  const spaceIdx = trimmedName.search(/\s+/);
  const firstPart = spaceIdx === -1 ? trimmedName : trimmedName.slice(0, spaceIdx);
  const lastPart = spaceIdx === -1 ? "" : trimmedName.slice(spaceIdx).trim();

  const contactDetails = {
    firstName: firstPart !== "" ? sanitizeLog(firstPart) : "there",
    lastName: lastPart !== "" ? sanitizeLog(lastPart) : "Homeowner",
    phoneNumbers: [{ phoneNumber: phone, isPrimary: true }],
  };

  const displayName = trimmedName !== "" ? sanitizeLog(trimmedName) : "unknown";
  let comment = `Caller: ${displayName} | Sarah phone lead [${leadTemp}] call_id=${callId}`;
  for (const [k, lbl] of [
    ["situation", "Situation"],
    ["condition", "Condition"],
    ["timeline", "Timeline"],
  ]) {
    if (analysis?.[k]) {
      comment += `\n${lbl}: ${sanitizeLog(analysis[k])}`;
    }
  }

  const payload = {
    contactDetails,
    propertyType: "residential",
    marketingCampignId: RESIMPLI_CONFIG.marketingCampignId,
    marketId: RESIMPLI_CONFIG.marketId,
    pipelineId: RESIMPLI_CONFIG.pipelineId,
    mainStatusId: RESIMPLI_CONFIG.mainStatusId,
    comment,
  };
  if (sendAddr !== "") {
    payload.address = sendAddr;
  }
  return payload;
}

export function buildOutboundCallbackEmail({
  alertEmail,
  callId,
  phone,
  callerName,
  propertyAddress,
  leadTemp,
  dnc,
  obDnc,
  analysis,
  fbLeadId,
}) {
  const obName = callerName || propertyAddress || "FB lead";
  const subject = `FB callback outcome: ${sanitizeLog(obName)} [${leadTemp}]${obDnc ? " - DNC" : ""}`;
  const lines = [
    "Sarah called back a Facebook lead. No new REsimpli lead was created (it is already there from the form).",
    "",
    `Phone: ${phone}`,
    `Name: ${sanitizeLog(callerName || "N/A")}`,
    `Address: ${sanitizeLog(propertyAddress || "N/A")}`,
    `Temp: ${leadTemp}`,
    `Situation: ${sanitizeLog(analysis?.situation || "N/A")}`,
    `Condition: ${sanitizeLog(analysis?.condition || "N/A")}`,
    `Timeline: ${sanitizeLog(analysis?.timeline || "N/A")}`,
    `Best callback time: ${sanitizeLog(analysis?.callback_time || "N/A")}`,
    `DNC: ${obDnc ? "YES - added to DNC list; mark DNC in REsimpli" : dnc === "" ? "unknown" : "no"}`,
    `FB lead id: ${sanitizeLog(fbLeadId || "N/A")}`,
    `Call ID: ${callId}`,
    "",
  ];
  return {
    to: alertEmail,
    from: FROM_EMAIL,
    fromName: FROM_NAME,
    replyTo: FROM_EMAIL,
    subject,
    text: lines.join("\n"),
  };
}

export function buildUnscreenedEmail({ alertEmail, callId, phone, nameRaw, propertyAddress, leadTemp, analysis }) {
  const subject = `Unscreened call (no name) - not added to drip - ${phone}`;
  const lines = [
    "Unscreened call (no name) - not added to drip",
    "",
    "Sarah handled an inbound call, but no caller name was captured (often a robocall, spam, or hang-up).",
    "It was NOT added to REsimpli and NOT put in any campaign or drip. If it looks real, add it manually.",
    "",
    `Phone: ${phone}`,
    `Name captured: ${nameRaw !== "" ? nameRaw : "N/A"}`,
    `Address: ${propertyAddress !== "" ? propertyAddress : "N/A"}`,
    `Temp: ${leadTemp}`,
    `Situation: ${analysis?.situation ? sanitizeLog(analysis.situation) : "N/A"}`,
    `Timeline: ${sanitizeLog(analysis?.timeline || "N/A")}`,
    "Recording/transcript: open this call in Bland.ai",
    `Call ID: ${callId}`,
    "",
  ];
  return {
    to: alertEmail,
    from: FROM_EMAIL,
    fromName: FROM_NAME,
    replyTo: FROM_EMAIL,
    subject,
    text: lines.join("\n"),
  };
}

export function buildNewLeadEmail({
  alertEmail,
  callId,
  phone,
  from,
  callerName,
  propertyAddress,
  leadTemp,
  dnc,
  analysis,
  leadCreated,
  leadId,
}) {
  const ssName = callerName || propertyAddress || "Unknown Caller";
  const ssTemp = leadTemp || "?";
  const ssPhone = phone || from || "N/A";
  const ssAddr = analysis?.property_address || propertyAddress || "N/A";
  const ssDnc = dnc.includes("YES") ? "YES - do not text/call" : "no";
  const ssLink = leadId
    ? `https://dashboard.resimpli.com/leads/details?leadsId=${leadId}`
    : "https://dashboard.resimpli.com/leads";
  let subject = `New Lead from Sarah: ${ssName} [${ssTemp}]`;
  if (!leadCreated) {
    subject = `[NOT IN CRM - add manually] ${subject}`;
  }
  const lines = [
    "New inbound call handled by Sarah.",
    "",
    `Name: ${ssName}`,
    `Phone: ${ssPhone}`,
    `Address: ${ssAddr}`,
    `Temp: ${ssTemp}`,
    `Situation: ${analysis?.situation || "N/A"}`,
    `Condition: ${analysis?.condition || "N/A"}`,
    `Timeline: ${analysis?.timeline || "N/A"}`,
    `Vacancy: ${analysis?.vacancy || "N/A"}`,
    `Mortgage: ${analysis?.mortgage_status || "N/A"}`,
    `Price expectation: ${analysis?.price_expectation || "N/A"}`,
    `Best callback time: ${analysis?.callback_time || "N/A"}`,
    `Flags: ${analysis?.flags || "N/A"}`,
    `DNC flag: ${ssDnc}`,
    "",
    'The lead is ALREADY in REsimpli. To START THE DRIP, open it and move it to the "Attempted Contact" status (fires WGO3):',
    ssLink,
    "",
    `Call ID: ${callId}`,
    "",
  ];
  return {
    to: alertEmail,
    from: FROM_EMAIL,
    fromName: FROM_NAME,
    replyTo: FROM_EMAIL,
    subject,
    text: lines.join("\n"),
  };
}
