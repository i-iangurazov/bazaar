import { coverOverlay, draftPhotoObservation } from "@/lib/mMarketDraft";
import { assertExternalProviderCallAllowed } from "@/server/config/runtime";
import { getTextAiOperationOrganizationId, reserveAiCallBudget } from "@/server/billing/aiOperationBudget";
import {
  isOpenAiTextPilotRequest,
  OPENAI_TEXT_PILOT_MODEL,
  openAiTextPilotUsdMicros,
  readOpenAiTextPilot,
} from "@/server/billing/openAiTextPilot";
import type * as ProviderExpenseModule from "@/server/billing/providerExpense";
import { AppError } from "./errors";
import { assertAiConsent } from "./aiPrivacy";
import {
  beginAiProviderAttempt,
  getAiProviderFeature,
  isDefiniteAiProviderRejection,
  readAiProviderResponse,
  readAiProviderTokenUsage,
  type AiProviderFeature,
} from "./aiProviderTelemetry";

export const MMARKET_OPENAI_VISION_MODEL = "gpt-5.4-mini-2026-03-17";

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// Only the dedicated listing observation, bounded local JPEG views and text.
// No additional service costs, stored state, remote images or provider tools.
function draftVisionInputEstimate(body: Record<string, unknown>): number | null {
  if (Object.keys(body).some((key) => ![
    "model", "store", "max_output_tokens", "text", "input", "reasoning", "service_tier",
  ].includes(key))) return null;
  if (typeof body.max_output_tokens !== "number" || !Number.isSafeInteger(body.max_output_tokens) ||
      body.max_output_tokens < 128 || body.max_output_tokens > 2000) return null;
  if (!record(body.text) || !record(body.text.format)) return null;
  const format = body.text.format;
  if (format.type !== "json_schema" || format.name !== "mmarket_draft" || format.strict !== true ||
      !record(format.schema)) return null;
  const schema = format.schema;
  if (schema.type !== "object" || schema.additionalProperties !== false || !record(schema.properties) ||
      !Array.isArray(schema.required)) return null;
  // The response schema must match the actual listing observer, including the
  // mandatory overlay classification on new calls. Old persisted observations
  // may still omit this field, but are never sent as provider request schemas.
  const keys = Object.keys(draftPhotoObservation.shape).sort();
  if (Object.keys(schema.properties).sort().join() !== keys.join() ||
      [...schema.required].sort().join() !== keys.join() ||
      !Object.values(schema.properties).every((entry) => record(entry) && entry.type === "string")) return null;
  const overlay = schema.properties.overlay;
  if (!record(overlay) || !Array.isArray(overlay.enum) ||
      overlay.enum.length !== coverOverlay.options.length ||
      overlay.enum.some((value, i) => value !== coverOverlay.options[i])) return null;
  if (!Array.isArray(body.input) || body.input.length !== 2) return null;
  const [system, user] = body.input;
  if (!record(system) || !record(user) || system.role !== "system" || user.role !== "user" ||
      !Array.isArray(system.content) || system.content.length !== 1 || !Array.isArray(user.content) ||
      user.content.length < 1 || user.content.length > 3) return null;
  const plain = (value: unknown) => record(value) &&
    Object.keys(value).every((key) => key === "type" || key === "text") &&
    value.type === "input_text" && typeof value.text === "string";
  if (!plain(system.content[0]) || !plain(user.content[0])) return null;
  const images = user.content.slice(1);
  if (!images.every((part) => record(part) &&
      Object.keys(part).every((key) => key === "type" || key === "detail" || key === "image_url") &&
      part.type === "input_image" && part.detail === "high" &&
      typeof part.image_url === "string" && part.image_url.startsWith("data:image/jpeg;base64,") &&
      part.image_url.length <= 14_000_000)) return null;
  const textBody = { ...body, input: [system, { ...user, content: [user.content[0]] }] };
  const estimate = Buffer.byteLength(JSON.stringify(textBody), "utf8") + 4096 + images.length * 8192;
  return estimate <= 48000 ? estimate : null;
}

export type TextAiConfig = {
  provider: "deepseek" | "openai";
  apiKey: string;
  model: string;
  url: string;
};

// Credentials and destinations are selected together. A DeepSeek key must never
// be sent to OpenAI, including when old OPENAI_MODEL settings remain installed.
export function resolveTextAiConfig(
  purpose: "baam" | "vision" = "baam",
  openAiModel = process.env.OPENAI_MODEL?.trim() || "gpt-5-mini",
): TextAiConfig | null {
  const selected = process.env.AI_PROVIDER?.trim().toLowerCase() || "auto";
  if (!["auto", "deepseek", "openai"].includes(selected)) return null;
  const deepseekKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (selected === "deepseek" || (selected === "auto" && deepseekKey)) {
    if (!deepseekKey) return null;
    return {
      provider: "deepseek",
      apiKey: deepseekKey,
      model:
        (purpose === "vision"
          ? process.env.DEEPSEEK_VISION_MODEL
          : process.env.DEEPSEEK_BAAM_MODEL
        )?.trim() ||
        process.env.DEEPSEEK_MODEL?.trim() ||
        "deepseek-flash",
      url: "https://api.deepseek.com/responses",
    };
  }
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  return apiKey
    ? { provider: "openai", apiKey, model: openAiModel, url: "https://api.openai.com/v1/responses" }
    : null;
}

export function aiResponseBody(
  config: TextAiConfig,
  body: Record<string, unknown>,
  options?: { reasoningEffort?: "none" | "low" },
) {
  return {
    ...body,
    model: config.model,
    store: false,
    ...(config.provider === "deepseek"
      ? { reasoning: { effort: options?.reasoningEffort ?? "none" } }
      : {}),
  };
}

export async function fetchAiResponse(
  regularConfig: TextAiConfig,
  body: Record<string, unknown>,
  signal: AbortSignal,
  options?: { reasoningEffort?: "none" | "low"; feature?: AiProviderFeature; mMarketDraftVision?: true },
) {
  // Read consent again for each attempt, including a queued job's retry.
  const identity = await assertAiConsent();
  const organizationId = getTextAiOperationOrganizationId();
  const feature = getAiProviderFeature() ?? options?.feature;
  const draftVision = options?.mMarketDraftVision === true;
  const draftEstimate = draftVision ? draftVisionInputEstimate(body) : null;
  if (draftVision && (
    !identity || (organizationId !== null && identity.organizationId !== organizationId) ||
    options?.feature !== "catalog_description" || feature !== "catalog_description" || regularConfig.provider !== "openai" ||
    regularConfig.model !== MMARKET_OPENAI_VISION_MODEL ||
    regularConfig.url !== "https://api.openai.com/v1/responses" || draftEstimate === null
  )) throw new AppError("billingAiProviderUnavailable", "CONFLICT", 409);
  const pilot = !draftVision && organizationId && identity?.organizationId === organizationId &&
    regularConfig.provider === "deepseek" && isOpenAiTextPilotRequest(body)
    ? readOpenAiTextPilot({ organizationId, feature })
    : null;
  const config: TextAiConfig = pilot ? {
    provider: "openai",
    apiKey: pilot.apiKey,
    model: OPENAI_TEXT_PILOT_MODEL,
    url: "https://api.openai.com/v1/responses",
  } : regularConfig;
  assertExternalProviderCallAllowed(config.provider);
  const request = { ...aiResponseBody(config, body, options), ...(pilot ? {
    service_tier: "default", reasoning: { effort: options?.reasoningEffort ?? "none" },
  } : draftVision ? {
    service_tier: "default", reasoning: { effort: "low" },
  } : {}) };
  const budget = reserveAiCallBudget(request);
  let expenseModule: typeof ProviderExpenseModule | null = null;
  let expense: ProviderExpenseModule.ProviderExpense | null = null;
  let outboundStarted = false;
  let completeAttempt: ReturnType<typeof beginAiProviderAttempt> | undefined;
  try {
    if (draftVision && budget.active &&
        (budget.kind !== "text" || budget.organizationId !== identity?.organizationId))
      throw new AppError("billingAiProviderUnavailable", "CONFLICT", 409);
    if (budget.active && config.provider !== "deepseek" && !pilot && !draftVision)
      throw new AppError("billingAiProviderUnavailable", "CONFLICT", 409);
    const requestBody = JSON.stringify(budget.body);
    // Upper-bound uncached text cost before dispatch. The request size and an
    // allowance for provider framing are deliberately conservative. Confirmed
    // project limits remain the independent provider-side enforcement.
    const estimatedPilotUsdMicros = pilot ? openAiTextPilotUsdMicros(
      Buffer.byteLength(requestBody, "utf8") + 4096,
      budget.outputTokens,
    ) : undefined;
    expenseModule = budget.active || draftVision ? await import("@/server/billing/providerExpense") : null;
    expense = expenseModule && budget.organizationId ? await expenseModule.reserveProviderExpense({
      organizationId: budget.organizationId, kind: budget.kind, operationKey: budget.expenseKey,
      // Keep Bazaar's existing conservative accounting convention of 100 KGS/USD.
      estimatedMinor: draftVision
        ? expenseModule.openAiDraftVisionExpenseMinor(Math.max(budget.inputTokens, draftEstimate!), budget.outputTokens)
        : estimatedPilotUsdMicros === undefined
          ? expenseModule.aiExpenseMinor(budget.inputTokens, budget.outputTokens, config.model)
          : Math.ceil(estimatedPilotUsdMicros / 100),
      ...(pilot && estimatedPilotUsdMicros !== undefined ? { pilot: {
        estimatedCents: Math.ceil(estimatedPilotUsdMicros / 10000),
        dailyLimitCents: pilot.dailyLimit,
      } } : {}),
    }) : null;
    // Budget reservations can wait on other transactions. Permission must still
    // be current after that wait, immediately before a new outbound request.
    await assertAiConsent();
    assertExternalProviderCallAllowed(config.provider);
    signal.throwIfAborted();
    if (pilot && pilot.expiry <= Date.now()) throw new AppError("billingAiProviderUnavailable", "CONFLICT", 409);
    completeAttempt = beginAiProviderAttempt({ provider: config.provider, model: config.model, feature, pilot: Boolean(pilot) });
    outboundStarted = true;
    const response = await fetch(config.url, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        ...(pilot ? { "OpenAI-Project": pilot.projectId } : {}),
      },
      body: requestBody,
      signal,
    });
    const result = await readAiProviderResponse(response);
    const { inputTokens, outputTokens } = readAiProviderTokenUsage(result.usage);
    const known = inputTokens !== undefined && outputTokens !== undefined;
    const rejected = isDefiniteAiProviderRejection(response.status);
    const knownPilotPrice = (result.service_tier === undefined || result.service_tier === "default") &&
      (result.model === undefined || result.model === OPENAI_TEXT_PILOT_MODEL || result.model === "gpt-5.4-mini");
    const actualPilotUsdMicros = pilot && knownPilotPrice && known
      ? openAiTextPilotUsdMicros(inputTokens, outputTokens) : undefined;
    const knownDraftPrice = (result.service_tier === undefined || result.service_tier === "default") &&
      (result.model === undefined || result.model === MMARKET_OPENAI_VISION_MODEL || result.model === "gpt-5.4-mini");
    const actualDraftUsdMicros = draftVision && knownDraftPrice && known
      ? expenseModule?.openAiDraftVisionUsdMicros(inputTokens, outputTokens) : undefined;
    const actualMinor = rejected ? 0 : draftVision
      ? actualDraftUsdMicros === undefined ? undefined : Math.ceil(actualDraftUsdMicros / 100)
      : pilot
      ? actualPilotUsdMicros === undefined ? undefined : Math.ceil(actualPilotUsdMicros / 100)
      : known ? expenseModule?.aiExpenseMinor(inputTokens, outputTokens, config.model) : undefined;
    completeAttempt({ response, body: result, estimatedCostUsdMicros: actualPilotUsdMicros ?? actualDraftUsdMicros,
      internalEstimatedCostKgsMinor: actualMinor });
    completeAttempt = undefined;
    if (budget.active && expenseModule) {
      budget.finish(rejected ? { input_tokens: 0, output_tokens: 0 } : result.usage);
      if (pilot) {
        await expenseModule.settleProviderExpense(expense, actualMinor,
          rejected ? 0 : actualPilotUsdMicros === undefined ? undefined : Math.ceil(actualPilotUsdMicros / 10000));
      } else {
        await expenseModule.settleProviderExpense(expense, actualMinor);
      }
    }
    return response;
  } catch (error) {
    completeAttempt?.();
    // Only a request that was never dispatched can release its estimate. An
    // uncertain transport outcome still occupies the declared request ceiling.
    budget.finish(outboundStarted ? undefined : { input_tokens: 0, output_tokens: 0 });
    if (outboundStarted) await expenseModule?.settleProviderExpense(expense);
    else await expenseModule?.settleProviderExpense(expense, 0);
    throw error;
  }
}

// Never render reasoning, refusals or tool arguments as an assistant answer.
export function aiOutputText(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const value = body as {
    status?: string;
    output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
  };
  if (value.status && value.status !== "completed") return "";
  return (value.output ?? [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? [])
    .filter((item) => item.type === "output_text")
    .map((item) => item.text ?? "")
    .join("")
    .trim();
}
