import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { backoffDelayMs, parseEvery } from "../src/lib/interval";
import {
  createMemoryLock,
  createProcessLock,
  isNetworkError,
  runGuardedPass,
  runWatchLoop,
  siteHost,
  type Clock,
} from "../src/lib/schedule";

function manualClock() {
  let now = 0;
  const sleeps: number[] = [];
  const clock: Clock = {
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
  };
  return { clock, sleeps, now: () => now };
}

test("intervals and backoff delays are pure", () => {
  assert.equal(parseEvery("6h"), 6 * 60 * 60 * 1000);
  assert.equal(parseEvery("30m"), 30 * 60 * 1000);
  assert.equal(parseEvery("90s"), 90_000);
  assert.equal(parseEvery("1d"), 86_400_000);
  assert.throws(() => parseEvery("6"), /Invalid interval/);
  assert.equal(backoffDelayMs(1, 1000), 1000);
  assert.equal(backoffDelayMs(2, 1000), 2000);
  assert.equal(backoffDelayMs(3, 1000), 4000);
  assert.equal(backoffDelayMs(10, 1000, 5000), 5000);
});

test("the same site waits out the interval and a different site does not", async () => {
  const { clock, sleeps } = manualClock();
  const calls: string[] = [];
  await runGuardedPass({
    items: [
      { url: "https://example.com/a" },
      { url: "https://example.com/b" },
      { url: "https://other.test/c" },
    ],
    siteOf: (item) => siteHost(item.url),
    clock,
    siteIntervalMs: 10_000,
    maxAttempts: 1,
    baseDelayMs: 1000,
    isRetryable: () => false,
    run: async (item) => {
      calls.push(item.url);
      return { error: undefined as string | undefined };
    },
  });
  assert.deepEqual(calls, [
    "https://example.com/a",
    "https://example.com/b",
    "https://other.test/c",
  ]);
  assert.deepEqual(sleeps, [10_000]);
});

test("network errors wait with exponential backoff and then stop", async () => {
  const { clock, sleeps } = manualClock();
  let attempts = 0;
  const result = await runGuardedPass({
    items: [{ url: "https://example.com/a" }],
    siteOf: (item) => siteHost(item.url),
    clock,
    siteIntervalMs: 0,
    maxAttempts: 4,
    baseDelayMs: 1000,
    isRetryable: (value) => Boolean(value.error && isNetworkError(value.error)),
    run: async () => {
      attempts += 1;
      if (attempts < 3) return { error: "net::ERR_CONNECTION_RESET" };
      return { error: undefined as string | undefined };
    },
  });
  assert.equal(attempts, 3);
  assert.equal(result[0]?.error, undefined);
  assert.deepEqual(sleeps, [1000, 2000]);
});

test("a page with no price is not retried", async () => {
  const { clock, sleeps } = manualClock();
  let attempts = 0;
  await runGuardedPass({
    items: [{ url: "https://example.com/a" }],
    siteOf: (item) => siteHost(item.url),
    clock,
    siteIntervalMs: 0,
    maxAttempts: 3,
    baseDelayMs: 1000,
    isRetryable: (value) => Boolean(value.error && isNetworkError(value.error)),
    run: async () => {
      attempts += 1;
      return { error: "Could not extract a price from this page" };
    },
  });
  assert.equal(attempts, 1);
  assert.deepEqual(sleeps, []);
});

test("a second pass is skipped while the first pass is still running", async () => {
  const lock = createMemoryLock();
  let release: () => void = () => {};
  const first = lock.run(
    () =>
      new Promise<string>((resolve) => {
        release = () => resolve("first");
      })
  );
  const second = await lock.run(async () => "second");
  assert.equal(second.status, "skipped");
  release();
  assert.deepEqual(await first, { status: "ran", value: "first" });
  const third = await lock.run(async () => "third");
  assert.deepEqual(third, { status: "ran", value: "third" });
});

test("the watch loop waits out the interval between passes", async () => {
  const { clock, sleeps } = manualClock();
  let passes = 0;
  const outcome = await runWatchLoop({
    everyMs: 6 * 60 * 60 * 1000,
    clock,
    lock: createMemoryLock(),
    maxPasses: 2,
    runPass: async () => {
      passes += 1;
    },
  });
  assert.equal(passes, 2);
  assert.equal(outcome.ran, 2);
  assert.equal(outcome.skipped, 0);
  assert.deepEqual(sleeps, [6 * 60 * 60 * 1000]);
});

test("a live lock file skips the run and a dead one is replaced", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "price-watcher-lock-"));
  const lockPath = path.join(dir, "watch.lock");
  try {
    await writeFile(lockPath, `${process.pid}\n`);
    const held = await createProcessLock(lockPath).run(async () => "nope");
    assert.equal(held.status, "skipped");

    await writeFile(lockPath, "2147483646\n");
    const taken = await createProcessLock(lockPath).run(async () => "ran");
    assert.deepEqual(taken, { status: "ran", value: "ran" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
