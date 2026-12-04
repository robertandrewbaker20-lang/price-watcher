import { z } from "zod";
import { DROP_THRESHOLD_PCT } from "./domain";
import { parseEvery } from "./interval";
import type { AiExtractConfig } from "./scrapers/ai";

export type { AiExtractConfig };

const OLLAMA_BASE_URL = "http://localhost:11434/v1";

const DEFAULT_FROM = "Price Watcher <onboarding@resend.dev>";

const MIN_SESSION_SECRET = 16;

export type AppConfig = {
  alertEmail: string | null;
  alertFrom: string;
  resendApiKey: string | null;
  dryRun: boolean;
  dataDir: string | null;
  pwChannel: "chrome" | "chromium" | null;
  appPassword: string | null;
  sessionSecret: string | null;
  dropThresholdPct: number;
  siteIntervalMs: number;
  watchEvery: string;
  checkBackoffMs: number;
  checkMaxAttempts: number;
  aiExtract: AiExtractConfig | null;
};

function blankToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  return trimmed.length === 0 ? undefined : trimmed;
}

function readNumber(
  raw: string | undefined,
  name: string,
  fallback: number,
  allowZero: boolean
): number {
  const text = blankToUndefined(raw);
  if (text === undefined) return fallback;
  const value = Number(text);
  const valid =
    Number.isFinite(value) && (allowZero ? value >= 0 : value > 0);
  if (!valid) {
    throw new Error(
      `Invalid configuration: ${name} must be a number ${allowZero ? "of zero or more" : "greater than zero"}`
    );
  }
  return value;
}

export function readAiExtractConfig(
  env: Readonly<Record<string, string | undefined>>
): AiExtractConfig | null {
  const baseUrl = blankToUndefined(env.AI_EXTRACT_BASE_URL);
  const apiKey = blankToUndefined(env.AI_EXTRACT_API_KEY);
  const model = blankToUndefined(env.AI_EXTRACT_MODEL);
  if (!baseUrl && !apiKey && !model) return null;
  if (!model) {
    throw new Error(
      "Invalid configuration: AI_EXTRACT_MODEL is required when AI extract is set"
    );
  }
  const resolved = (baseUrl ?? OLLAMA_BASE_URL).replace(/\/$/, "");
  let parsed: URL;
  try {
    parsed = new URL(resolved);
  } catch {
    throw new Error(
      "Invalid configuration: AI_EXTRACT_BASE_URL must be an http(s) URL"
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      "Invalid configuration: AI_EXTRACT_BASE_URL must be an http(s) URL"
    );
  }
  return { baseUrl: resolved, apiKey: apiKey ?? null, model };
}

function readWatchEvery(raw: string | undefined): string {
  const text = blankToUndefined(raw) ?? "6h";
  try {
    parseEvery(text);
  } catch {
    throw new Error(
      "Invalid configuration: WATCH_EVERY must look like 6h, 30m, or 1d"
    );
  }
  return text;
}

export function readConfig(
  env: Readonly<Record<string, string | undefined>>
): AppConfig {
  const alertEmail = blankToUndefined(env.ALERT_EMAIL);
  if (alertEmail !== undefined && !z.email().safeParse(alertEmail).success) {
    throw new Error(
      "Invalid configuration: ALERT_EMAIL must be an email address"
    );
  }

  const resendApiKey = blankToUndefined(env.RESEND_API_KEY) ?? null;
  if (resendApiKey && !alertEmail) {
    throw new Error(
      "Invalid configuration: ALERT_EMAIL is required when RESEND_API_KEY is set"
    );
  }

  const dryRaw = blankToUndefined(env.ALERT_DRY_RUN)?.toLowerCase();
  const channelRaw = blankToUndefined(env.PW_CHANNEL);
  if (
    channelRaw !== undefined &&
    channelRaw !== "chrome" &&
    channelRaw !== "chromium"
  ) {
    throw new Error(
      "Invalid configuration: PW_CHANNEL must be chrome or chromium"
    );
  }

  const appPassword = blankToUndefined(env.APP_PASSWORD) ?? null;
  const sessionSecret = blankToUndefined(env.SESSION_SECRET) ?? null;
  const aiExtract = readAiExtractConfig(env);
  const attemptsText = blankToUndefined(env.CHECK_MAX_ATTEMPTS);
  let checkMaxAttempts = 3;
  if (attemptsText !== undefined) {
    const attempts = Number(attemptsText);
    if (!Number.isInteger(attempts) || attempts < 1) {
      throw new Error(
        "Invalid configuration: CHECK_MAX_ATTEMPTS must be an integer of at least 1"
      );
    }
    checkMaxAttempts = attempts;
  }
  if (appPassword && (!sessionSecret || sessionSecret.length < MIN_SESSION_SECRET)) {
    throw new Error(
      "Invalid configuration: SESSION_SECRET of at least 16 characters is required when APP_PASSWORD is set"
    );
  }

  return {
    alertEmail: alertEmail ?? null,
    alertFrom: blankToUndefined(env.ALERT_FROM) ?? DEFAULT_FROM,
    resendApiKey,
    dryRun: dryRaw === "1" || dryRaw === "true" || dryRaw === "yes",
    dataDir: blankToUndefined(env.DATA_DIR) ?? null,
    pwChannel: channelRaw === "chrome" || channelRaw === "chromium" ? channelRaw : null,
    appPassword,
    sessionSecret,
    dropThresholdPct: DROP_THRESHOLD_PCT,
    siteIntervalMs: Math.round(
      readNumber(env.SITE_INTERVAL_SECONDS, "SITE_INTERVAL_SECONDS", 15, true) *
        1000
    ),
    watchEvery: readWatchEvery(env.WATCH_EVERY),
    checkBackoffMs: readNumber(env.CHECK_BACKOFF_MS, "CHECK_BACKOFF_MS", 2000, true),
    checkMaxAttempts,
    aiExtract,
  };
}
