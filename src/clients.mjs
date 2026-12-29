import { BLAND_ANALYZE_QUESTIONS, BLAND_ANALYZE_KEYS, RESIMPLI_CONFIG } from "./rules.mjs";

// Clients never return or throw raw API response bodies so public Actions logs cannot leak PII.
export function createLiveClients({ blandApiKey, resimpliApiKey, resendApiKey, fetchImpl = fetch }) {
  return {
    async fetchBlandCalls(limit = 50) {
      const res = await fetchImpl(`https://api.bland.ai/v1/calls?limit=${limit}`, {
        method: "GET",
        headers: { authorization: blandApiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(25000),
      });
      if (res.status !== 200) {
        const err = new Error(`Bland GET /v1/calls HTTP ${res.status}${res.status === 403 ? " (WAF_BLOCK)" : ""}`);
        err.status = res.status;
        err.code = `BLAND_HTTP_${res.status}`;
        throw err;
      }
      const data = await res.json();
      return { status: res.status, calls: Array.isArray(data?.calls) ? data.calls : [] };
    },

    async analyzeBlandCall(callId) {
      const url = `https://api.bland.ai/v1/calls/${encodeURIComponent(callId)}/analyze`;
      const res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: blandApiKey,
        },
        body: JSON.stringify({ questions: BLAND_ANALYZE_QUESTIONS }),
        signal: AbortSignal.timeout(25000),
      });
      if (res.status !== 200) {
        return { ok: false, status: res.status, error: `HTTP_${res.status}`, analysis: null };
      }
      const data = await res.json().catch(() => ({}));
      const answers = Array.isArray(data?.answers) ? data.answers : [];
      if (answers.length === 0) {
        return { ok: false, status: res.status, error: "EMPTY_ANSWERS", analysis: null };
      }
      const analysis = {};
      BLAND_ANALYZE_KEYS.forEach((k, i) => {
        analysis[k] = answers[i] != null ? String(answers[i]).trim() : "";
      });
      return { ok: true, status: res.status, analysis };
    },

    async createResimpliLead(payload) {
      if (!resimpliApiKey) {
        return { ok: false, status: 0, leadId: "", error: "NO_API_KEY" };
      }
      const res = await fetchImpl(RESIMPLI_CONFIG.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: resimpliApiKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(25000),
      });
      const text = await res.text().catch(() => "");
      let data = null;
      try { data = JSON.parse(text); } catch {}
      const ok = res.status === 200 || res.status === 201;
      const leadId =
        data?._id ??
        data?.data?._id ??
        data?.id ??
        data?.leadId ??
        "";
      return {
        ok,
        status: res.status,
        leadId: String(leadId || ""),
        error: ok ? "" : `HTTP_${res.status}`,
      };
    },

    async sendEmail(msg) {
      if (!resendApiKey) {
        return { ok: false, status: 0, error: "NO_RESEND_API_KEY" };
      }
      const res = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: msg.fromName ? `${msg.fromName} <${msg.from}>` : msg.from,
          to: [msg.to],
          subject: msg.subject,
          text: msg.text,
          ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
        }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json().catch(() => ({}));
      return res.ok
        ? { ok: true, status: res.status, id: data?.id }
        : { ok: false, status: res.status, error: `HTTP_${res.status}` };
    },
  };
}
