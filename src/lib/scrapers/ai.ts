import { z } from "zod";
import type { ScrapeResult } from "./types";

const PAGE_TEXT_LIMIT = 8_000;

export type AiExtractConfig = {
  baseUrl: string;
  apiKey: string | null;
  model: string;
};

const aiExtractSchema = z.object({
  title: z.string().nullable(),
  price: z.number(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  inStock: z.boolean().nullable(),
  wasPrice: z.number().nullable(),
});

export type AiExtract = z.infer<typeof aiExtractSchema>;

const chatResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.unknown(),
        }),
      })
    )
    .min(1),
});

const SYSTEM_PROMPT = [
  "You extract one product offer from page text.",
  "Reply with JSON only, no markdown, in this shape:",
  '{"title": string | null, "price": number, "currency": string, "inStock": boolean | null, "wasPrice": number | null}',
  "price is the current selling price, not shipping and not a related item.",
  "wasPrice is a struck-through, list, or regular price higher than price, or null.",
  "currency is a 3-letter code. Use null when a field is unknown.",
].join(" ");

export function pageTextForExtract(html: string, maxChars = PAGE_TEXT_LIMIT): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}

function coerceNumber(value: unknown): unknown {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return value;
  const cleaned = value.replace(/[$,]/g, "").trim();
  if (!cleaned) return value;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : value;
}

function coerceStock(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (value == null || value === "") return null;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["true", "yes", "in stock", "instock"].includes(text)) return true;
    if (["false", "no", "out of stock", "outofstock", "sold out"].includes(text)) {
      return false;
    }
  }
  return null;
}

function normalizeAiPayload(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const row = value as Record<string, unknown>;
  const title =
    typeof row.title === "string" && row.title.trim().length > 0
      ? row.title.trim()
      : null;
  const was =
    row.wasPrice == null || row.wasPrice === "" ? null : coerceNumber(row.wasPrice);
  return {
    title,
    price: coerceNumber(row.price),
    currency:
      typeof row.currency === "string" ? row.currency.trim().toUpperCase() : row.currency,
    inStock: coerceStock(row.inStock),
    wasPrice: typeof was === "number" ? was : null,
  };
}

export function extractJsonObject(content: string): string | null {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const source = fenced?.[1] ?? content;
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  return source.slice(start, end + 1);
}

export function parseModelContent(
  content: string
): { ok: true; value: AiExtract } | { ok: false; error: string } {
  const jsonText = extractJsonObject(content);
  if (!jsonText) return { ok: false, error: "AI response was not JSON" };
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: "AI response was not JSON" };
  }
  const parsed = aiExtractSchema.safeParse(normalizeAiPayload(raw));
  if (!parsed.success) {
    return { ok: false, error: "AI response did not match the price schema" };
  }
  return { ok: true, value: parsed.data };
}

function messageText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = content.flatMap((part) => {
      if (typeof part === "string") return [part];
      if (
        part &&
        typeof part === "object" &&
        "text" in part &&
        typeof part.text === "string"
      ) {
        return [part.text];
      }
      return [];
    });
    return parts.length > 0 ? parts.join("\n") : null;
  }
  if (content && typeof content === "object") return JSON.stringify(content);
  return null;
}

export function aiPriceRejection(input: {
  price: number;
  currency: string;
  lastPrice: number | null;
  expectedCurrency: string;
}): string | null {
  if (!(input.price > 0)) {
    return "AI price rejected: price must be greater than zero";
  }
  const expected = input.expectedCurrency.trim().toUpperCase() || "USD";
  const got = input.currency.trim().toUpperCase();
  if (got !== expected) {
    return `AI price rejected: currency is ${got}, expected ${expected}`;
  }
  if (input.lastPrice != null && input.lastPrice > 0) {
    const ratio = input.price / input.lastPrice;
    if (ratio > 5 || ratio < 1 / 5) {
      return "AI price rejected: more than a 5x change from the last price";
    }
  }
  return null;
}

export function guardAiResult(
  result: ScrapeResult,
  history: { lastPrice: number | null; expectedCurrency: string | null }
): ScrapeResult {
  if (result.reader !== "ai" || result.price == null) return result;
  const reason = aiPriceRejection({
    price: result.price,
    currency: result.currency,
    lastPrice: history.lastPrice,
    expectedCurrency: history.expectedCurrency ?? "USD",
  });
  if (!reason) return result;
  return {
    ...result,
    price: null,
    wasPrice: null,
    reader: null,
    error: reason,
  };
}

function emptyAiResult(url: string, error: string): ScrapeResult {
  return {
    title: null,
    price: null,
    currency: "USD",
    inStock: null,
    sizeAvailable: null,
    image: null,
    raw: { source: "ai", url },
    error,
  };
}

export function isMissingPrice(result: ScrapeResult): boolean {
  if (result.price != null) return false;
  if (!result.error) return true;
  return /could not extract a price/i.test(result.error);
}

export async function extractWithAi(input: {
  html: string;
  url: string;
  config: AiExtractConfig;
  fetchImpl?: typeof fetch;
}): Promise<ScrapeResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const text = pageTextForExtract(input.html);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (input.config.apiKey) headers.Authorization = `Bearer ${input.config.apiKey}`;

  let response: Response;
  try {
    response = await fetchImpl(`${input.config.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: input.config.model,
        temperature: 0,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: `URL: ${input.url}\n\n${text}` },
        ],
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return emptyAiResult(input.url, message);
  }

  if (!response.ok) {
    return emptyAiResult(input.url, `AI reader failed (${response.status})`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return emptyAiResult(input.url, "AI response was not JSON");
  }

  const envelope = chatResponseSchema.safeParse(payload);
  if (!envelope.success) {
    return emptyAiResult(input.url, "AI response did not match the price schema");
  }
  const content = messageText(envelope.data.choices[0]?.message.content);
  if (!content) {
    return emptyAiResult(input.url, "AI response was not JSON");
  }
  const parsed = parseModelContent(content);
  if (!parsed.ok) {
    return emptyAiResult(input.url, parsed.error);
  }

  const price = Math.round(parsed.value.price * 100) / 100;
  let wasPrice =
    parsed.value.wasPrice != null && parsed.value.wasPrice > 0
      ? Math.round(parsed.value.wasPrice * 100) / 100
      : null;
  if (wasPrice != null && wasPrice <= price) wasPrice = null;

  return {
    title: parsed.value.title?.slice(0, 300) ?? null,
    price,
    currency: parsed.value.currency,
    inStock: parsed.value.inStock,
    sizeAvailable: null,
    image: null,
    wasPrice,
    reader: "ai",
    raw: { source: "ai", url: input.url, model: input.config.model },
  };
}

export async function withAiBackup(
  parsed: ScrapeResult,
  input: {
    html: string | null;
    url: string;
    config: AiExtractConfig | null;
    fetchImpl?: typeof fetch;
    lastPrice?: number | null;
    expectedCurrency?: string | null;
  }
): Promise<ScrapeResult> {
  if (parsed.price != null) return parsed;
  if (!isMissingPrice(parsed)) return parsed;
  if (!input.config || !input.html) return parsed;
  const extracted = await extractWithAi({
    html: input.html,
    url: input.url,
    config: input.config,
    fetchImpl: input.fetchImpl,
  });
  if (extracted.price == null && parsed.title && !extracted.title) {
    extracted.title = parsed.title;
  }
  return guardAiResult(extracted, {
    lastPrice: input.lastPrice ?? null,
    expectedCurrency: input.expectedCurrency ?? null,
  });
}
