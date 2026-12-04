import assert from "node:assert/strict";
import test from "node:test";
import { readConfig } from "../src/lib/config";

test("missing email config does not invent a recipient", () => {
  const config = readConfig({});
  assert.equal(config.alertEmail, null);
  assert.equal(config.resendApiKey, null);
  assert.equal(config.dryRun, false);
  assert.equal(config.dropThresholdPct, 20);
});

test("a blank email is treated as unset", () => {
  const config = readConfig({ ALERT_EMAIL: "   " });
  assert.equal(config.alertEmail, null);
});

test("an invalid email is rejected", () => {
  assert.throws(
    () => readConfig({ ALERT_EMAIL: "not-an-email" }),
    /ALERT_EMAIL must be an email address/
  );
});

test("a Resend key requires an inbox", () => {
  assert.throws(
    () => readConfig({ RESEND_API_KEY: "test-key" }),
    /ALERT_EMAIL is required/
  );
});

test("AI extract stays off until a model is set", () => {
  const config = readConfig({});
  assert.equal(config.aiExtract, null);
  assert.equal(config.siteIntervalMs, 15_000);
  assert.equal(config.watchEvery, "6h");
  assert.equal(config.checkBackoffMs, 2000);
  assert.equal(config.checkMaxAttempts, 3);

  const local = readConfig({ AI_EXTRACT_MODEL: "llama3.2" });
  assert.equal(local.aiExtract?.baseUrl, "http://localhost:11434/v1");
  assert.equal(local.aiExtract?.apiKey, null);
  assert.equal(local.aiExtract?.model, "llama3.2");

  const hosted = readConfig({
    AI_EXTRACT_MODEL: "hosted-small",
    AI_EXTRACT_BASE_URL: "https://example.com/v1/",
    AI_EXTRACT_API_KEY: "test-key",
  });
  assert.equal(hosted.aiExtract?.baseUrl, "https://example.com/v1");
  assert.equal(hosted.aiExtract?.apiKey, "test-key");
});

test("a base URL without a model is rejected", () => {
  assert.throws(
    () => readConfig({ AI_EXTRACT_BASE_URL: "http://127.0.0.1:11434/v1" }),
    /AI_EXTRACT_MODEL is required/
  );
  assert.throws(
    () => readConfig({ WATCH_EVERY: "soon" }),
    /WATCH_EVERY must look like/
  );
});

test("dry-run and browser channel are explicit", () => {
  const config = readConfig({
    ALERT_EMAIL: "alerts@example.com",
    ALERT_DRY_RUN: "1",
    PW_CHANNEL: "chromium",
  });
  assert.equal(config.alertEmail, "alerts@example.com");
  assert.equal(config.dryRun, true);
  assert.equal(config.pwChannel, "chromium");
  assert.throws(
    () => readConfig({ PW_CHANNEL: "firefox" }),
    /PW_CHANNEL must be chrome or chromium/
  );
});
