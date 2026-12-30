import { GoogleGenAI } from "@google/genai";
import { CAPABILITIES, DEFAULT_POLICY, resolveFallbackChain } from "./ai-registry.js";

/**
 * Shared server-side Google GenAI client (Interactions API).
 * Reads API key solely from process.env.GEMINI_API_KEY.
 */
function getGeminiClient() {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } }
  });
}

const SYSTEM_INSTRUCTION = [
  "You are an automotive electronics and ESP32-TWAI CAN diagnostics specialist for the Bajaj Pulsar NS400Z (DeviceX RideX v2.0).",
  "Be concise, factual, and safety-focused. Never fabricate CAN signal identifications; label hypotheses clearly with confidence levels.",
  "Respect the hardware architecture: ESP32 DevKit V1, 11 active-LOW relays, MPU6050 I2C IMU (SDA 21 / SCL 22), SN65HVD230 TWAI listen-only transceiver (TX 18 / RX 34).",
  "When analyzing telemetry or fault logs, prioritize electrical safety (starter arming window 30s, horn GND-before-+12V sequencing, 5-deg tilt debounce, listen-only CAN safety)."
].join(" ");

export const STRUCTURED_DIAG_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string", description: "One-to-two sentence technical summary." },
    severity: { type: "string", enum: ["nominal", "caution", "critical"], description: "Overall status level." },
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          subsystem: { type: "string" },
          observation: { type: "string" },
          recommendation: { type: "string" }
        },
        required: ["subsystem", "observation", "recommendation"]
      }
    },
    safetyChecks: {
      type: "array",
      items: { type: "string" },
      description: "Actionable bench or ride safety checks."
    }
  },
  required: ["summary", "severity", "findings", "safetyChecks"]
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeAiError(err) {
  const status = Number(err?.status || err?.statusCode || 0);
  const rawMsg = String(err?.message || "Upstream AI request failed");
  const lower = rawMsg.toLowerCase();

  if (status === 429 || lower.includes("resource_exhausted") || lower.includes("rate limit") || lower.includes("quota")) {
    return {
      httpStatus: 429,
      code: "RATE_LIMITED",
      retryable: true,
      message: "AI rate limit or quota reached. Wait a moment or check your billing-enabled API key in Settings > Secrets."
    };
  }
  if (status === 401 || status === 403 || lower.includes("permission_denied") || lower.includes("api_key_invalid")) {
    return {
      httpStatus: status || 403,
      code: "AUTH_ERROR",
      retryable: false,
      message: "AI provider rejected the configured key. Verify GEMINI_API_KEY in Settings > Secrets."
    };
  }
  if (status === 404 || lower.includes("not_found")) {
    return {
      httpStatus: 404,
      code: "MODEL_NOT_FOUND",
      retryable: false,
      message: "Requested model is unavailable on the configured provider."
    };
  }
  if (status >= 500 || lower.includes("timeout") || lower.includes("econnreset") || lower.includes("fetch failed")) {
    return {
      httpStatus: 503,
      code: "UPSTREAM_UNAVAILABLE",
      retryable: true,
      message: "AI service is temporarily unavailable. Retry shortly."
    };
  }
  return {
    httpStatus: status >= 400 && status < 600 ? status : 500,
    code: "AI_ERROR",
    retryable: false,
    message: rawMsg.slice(0, 260)
  };
}

export function validateAnalyzeInput(body) {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (prompt.length < 3) {
    return { ok: false, error: "Prompt must be at least 3 characters." };
  }
  if (prompt.length > 4000) {
    return { ok: false, error: "Prompt exceeds 4000 character limit." };
  }
  const mode = ["stream", "json", "text"].includes(body.mode) ? body.mode : "stream";
  const modelId = typeof body.modelId === "string" ? body.modelId.trim() : undefined;
  const context = body.context && typeof body.context === "object"
    ? JSON.stringify(body.context).slice(0, 6000)
    : "";

  return { ok: true, value: { prompt, mode, modelId, context } };
}

function buildInputText(prompt, context) {
  if (!context) return prompt;
  return `User Request:\n${prompt}\n\nController Context (JSON):\n${context}`;
}

/**
 * Executes a non-streaming interaction (text or structured JSON) with retry + model fallback.
 */
export async function runAiAnalysis({ prompt, mode = "text", modelId, context = "" }) {
  const required = [];
  if (mode === "json") required.push(CAPABILITIES.STRUCTURED_OUTPUT);

  const chain = resolveFallbackChain({ preferredModelId: modelId, requiredCapabilities: required });
  if (!chain.length) {
    const err = new Error("No AI provider key is configured on the server. Set GEMINI_API_KEY in Settings > Secrets.");
    err.status = 503;
    throw Object.assign(err, { code: "NOT_CONFIGURED" });
  }

  const client = getGeminiClient();
  if (!client) {
    const err = new Error("GEMINI_API_KEY is not configured on the server.");
    err.status = 503;
    throw Object.assign(err, { code: "NOT_CONFIGURED" });
  }

  const input = buildInputText(prompt, context);
  let lastNormalized = null;

  for (const model of chain) {
    for (let attempt = 0; attempt <= DEFAULT_POLICY.maxRetriesPerModel; attempt++) {
      try {
        const params = {
          model: model.id,
          input,
          system_instruction: SYSTEM_INSTRUCTION,
          generation_config: { thinking_level: model.defaultThinkingLevel || "low" },
          store: false
        };
        if (mode === "json") {
          params.response_format = {
            type: "text",
            mime_type: "application/json",
            schema: STRUCTURED_DIAG_SCHEMA
          };
        }
        const interaction = await client.interactions.create(params);
        const text = (interaction.output_text || "").trim();
        let structured = null;
        if (mode === "json") {
          try { structured = JSON.parse(text || "{}"); } catch (_e) { structured = null; }
        }
        return {
          model: model.id,
          provider: model.provider,
          fallbackUsed: model.id !== (modelId || DEFAULT_POLICY.defaultModelId),
          attempts: attempt + 1,
          text,
          structured
        };
      } catch (err) {
        const norm = normalizeAiError(err);
        lastNormalized = norm;
        if (!norm.retryable) break;
        if (attempt < DEFAULT_POLICY.maxRetriesPerModel) {
          const jitter = Math.floor(Math.random() * 120);
          await sleep(DEFAULT_POLICY.baseBackoffMs * Math.pow(2, attempt) + jitter);
        }
      }
    }
  }

  const finalErr = new Error(lastNormalized?.message || "All configured AI models failed.");
  finalErr.status = lastNormalized?.httpStatus || 503;
  finalErr.code = lastNormalized?.code || "AI_ERROR";
  throw finalErr;
}

/**
 * Streams an interaction over SSE with automatic model fallback before the first byte.
 */
export async function streamAiAnalysis({ prompt, modelId, context = "", res }) {
  const chain = resolveFallbackChain({
    preferredModelId: modelId,
    requiredCapabilities: [CAPABILITIES.STREAMING]
  });

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");

  const sendEvent = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  if (!chain.length) {
    sendEvent("error", {
      code: "NOT_CONFIGURED",
      message: "No AI provider key is configured on the server. Set GEMINI_API_KEY in Settings > Secrets."
    });
    res.end();
    return;
  }

  const client = getGeminiClient();
  if (!client) {
    sendEvent("error", {
      code: "NOT_CONFIGURED",
      message: "GEMINI_API_KEY is not configured on the server."
    });
    res.end();
    return;
  }

  const input = buildInputText(prompt, context);
  let lastNormalized = null;

  for (const model of chain) {
    for (let attempt = 0; attempt <= DEFAULT_POLICY.maxRetriesPerModel; attempt++) {
      let emittedAny = false;
      try {
        const stream = await client.interactions.create({
          model: model.id,
          input,
          system_instruction: SYSTEM_INSTRUCTION,
          generation_config: { thinking_level: model.defaultThinkingLevel || "low" },
          stream: true,
          store: false
        });

        sendEvent("meta", {
          model: model.id,
          provider: model.provider,
          fallbackUsed: model.id !== (modelId || DEFAULT_POLICY.defaultModelId),
          attempt: attempt + 1
        });

        for await (const event of stream) {
          if (res.writableEnded || res.destroyed) return;
          if (event.event_type === "step.delta" && event.delta?.type === "text" && event.delta.text) {
            emittedAny = true;
            sendEvent("delta", { text: event.delta.text });
          }
        }
        sendEvent("done", { model: model.id });
        res.end();
        return;
      } catch (err) {
        const norm = normalizeAiError(err);
        lastNormalized = norm;
        if (emittedAny) {
          sendEvent("error", { code: norm.code, message: norm.message });
          res.end();
          return;
        }
        if (!norm.retryable) break;
        if (attempt < DEFAULT_POLICY.maxRetriesPerModel) {
          await sleep(DEFAULT_POLICY.baseBackoffMs * Math.pow(2, attempt));
        }
      }
    }
  }

  sendEvent("error", {
    code: lastNormalized?.code || "AI_ERROR",
    message: lastNormalized?.message || "All configured AI models failed."
  });
  res.end();
}
