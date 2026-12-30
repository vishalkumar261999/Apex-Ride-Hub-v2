/**
 * Provider-agnostic AI model registry with capability tags, env-gated availability,
 * retry/fallback policy, and strict model metadata (no hardcoded secrets).
 */

export const CAPABILITIES = Object.freeze({
  REASONING: "reasoning",
  VISION: "vision",
  LOW_LATENCY: "low-latency",
  STRUCTURED_OUTPUT: "structured-output",
  STREAMING: "streaming"
});

export const MODEL_REGISTRY = Object.freeze([
  {
    id: "gemini-helium",
    provider: "google-genai",
    label: "Gemini Helium",
    description: "Balanced default for telemetry diagnosis, CAN pattern reasoning, and streaming analysis.",
    capabilities: [
      CAPABILITIES.REASONING,
      CAPABILITIES.VISION,
      CAPABILITIES.STRUCTURED_OUTPUT,
      CAPABILITIES.STREAMING
    ],
    defaultThinkingLevel: "low",
    envKey: "GEMINI_API_KEY",
    tier: "standard",
    priority: 1,
    activeAdapter: true
  },
  {
    id: "gemini-3.5-flash-lite",
    provider: "google-genai",
    label: "Gemini 3.5 Flash Lite",
    description: "Ultra-low-latency model for quick diagnostic summaries and fallback resilience.",
    capabilities: [
      CAPABILITIES.LOW_LATENCY,
      CAPABILITIES.VISION,
      CAPABILITIES.STRUCTURED_OUTPUT,
      CAPABILITIES.STREAMING
    ],
    defaultThinkingLevel: "minimal",
    envKey: "GEMINI_API_KEY",
    tier: "lite",
    priority: 2,
    activeAdapter: true
  },
  {
    id: "openai:gpt-4o-mini",
    provider: "openai-compatible",
    label: "OpenAI Slot (Optional)",
    description: "Optional external provider slot activated when OPENAI_API_KEY is supplied and an adapter is attached.",
    capabilities: [
      CAPABILITIES.LOW_LATENCY,
      CAPABILITIES.VISION,
      CAPABILITIES.STRUCTURED_OUTPUT,
      CAPABILITIES.STREAMING
    ],
    envKey: "OPENAI_API_KEY",
    tier: "external",
    priority: 10,
    activeAdapter: false
  },
  {
    id: "anthropic:claude-sonnet",
    provider: "anthropic",
    label: "Anthropic Slot (Optional)",
    description: "Optional external provider slot activated when ANTHROPIC_API_KEY is supplied and an adapter is attached.",
    capabilities: [
      CAPABILITIES.REASONING,
      CAPABILITIES.VISION,
      CAPABILITIES.STRUCTURED_OUTPUT,
      CAPABILITIES.STREAMING
    ],
    envKey: "ANTHROPIC_API_KEY",
    tier: "external",
    priority: 11,
    activeAdapter: false
  }
]);

export const DEFAULT_POLICY = Object.freeze({
  defaultModelId: process.env.AI_DEFAULT_MODEL || "gemini-helium",
  fallbackModelId: process.env.AI_FALLBACK_MODEL || "gemini-3.5-flash-lite",
  maxRetriesPerModel: 2,
  baseBackoffMs: 350,
  requestTimeoutMs: 25000
});

export function isModelConfigured(model) {
  if (!model || !model.activeAdapter) return false;
  return Boolean(process.env[model.envKey] && String(process.env[model.envKey]).trim().length > 0);
}

export function getModelById(id) {
  return MODEL_REGISTRY.find((m) => m.id === id) || null;
}

export function getPublicRegistry() {
  return {
    defaultModelId: DEFAULT_POLICY.defaultModelId,
    fallbackModelId: DEFAULT_POLICY.fallbackModelId,
    anyConfigured: MODEL_REGISTRY.some(isModelConfigured),
    capabilities: Object.values(CAPABILITIES),
    models: MODEL_REGISTRY.map((m) => ({
      id: m.id,
      provider: m.provider,
      label: m.label,
      description: m.description,
      capabilities: m.capabilities,
      tier: m.tier,
      configured: isModelConfigured(m),
      activeAdapter: m.activeAdapter,
      envVar: m.envKey
    }))
  };
}

/**
 * Resolves an ordered fallback chain matching all required capabilities.
 */
export function resolveFallbackChain({ preferredModelId, requiredCapabilities = [] } = {}) {
  const satisfies = (m) =>
    m.activeAdapter &&
    isModelConfigured(m) &&
    requiredCapabilities.every((cap) => m.capabilities.includes(cap));

  const candidates = MODEL_REGISTRY
    .filter(satisfies)
    .sort((a, b) => a.priority - b.priority);

  const ordered = [];
  const pushUnique = (m) => {
    if (m && satisfies(m) && !ordered.some((x) => x.id === m.id)) ordered.push(m);
  };

  if (preferredModelId) pushUnique(getModelById(preferredModelId));
  pushUnique(getModelById(DEFAULT_POLICY.defaultModelId));
  pushUnique(getModelById(DEFAULT_POLICY.fallbackModelId));
  for (const c of candidates) pushUnique(c);

  return ordered;
}
