import fs from "fs";
import { backoffDelayMs } from "./interval";

export type Clock = {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

export type RunOutcome<T> =
  | { status: "ran"; value: T }
  | { status: "skipped" };

export type RunLock = {
  run<T>(fn: () => Promise<T>): Promise<RunOutcome<T>>;
};

export function systemClock(shouldStop?: () => boolean): Clock {
  return {
    now: () => Date.now(),
    sleep(ms: number) {
      if (!shouldStop) {
        return new Promise((resolve) => setTimeout(resolve, ms));
      }
      return new Promise((resolve) => {
        const started = Date.now();
        const timer = setInterval(() => {
          if (shouldStop() || Date.now() - started >= ms) {
            clearInterval(timer);
            resolve();
          }
        }, 1000);
      });
    },
  };
}

export function createMemoryLock(): RunLock {
  let running = false;
  return {
    async run<T>(fn: () => Promise<T>): Promise<RunOutcome<T>> {
      if (running) return { status: "skipped" };
      running = true;
      try {
        const value = await fn();
        return { status: "ran", value };
      } finally {
        running = false;
      }
    },
  };
}

function isAlreadyThere(err: unknown): boolean {
  return (
    err != null &&
    typeof err === "object" &&
    "code" in err &&
    err.code === "EEXIST"
  );
}

function lockIsLive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code =
      err != null && typeof err === "object" && "code" in err ? err.code : null;
    return code !== "ESRCH";
  }
}

function stealIfStale(lockPath: string): boolean {
  let pid = Number.NaN;
  try {
    pid = Number(fs.readFileSync(lockPath, "utf8").trim());
  } catch {
    return true;
  }
  if (lockIsLive(pid)) return false;
  try {
    fs.unlinkSync(lockPath);
  } catch {
    return false;
  }
  return true;
}

function writeLock(lockPath: string): void {
  const fd = fs.openSync(lockPath, "wx");
  try {
    fs.writeFileSync(fd, `${process.pid}\n`);
  } finally {
    fs.closeSync(fd);
  }
}

function tryAcquire(lockPath: string): boolean {
  try {
    writeLock(lockPath);
    return true;
  } catch (err) {
    if (!isAlreadyThere(err)) throw err;
    if (!stealIfStale(lockPath)) return false;
    try {
      writeLock(lockPath);
      return true;
    } catch (again) {
      if (isAlreadyThere(again)) return false;
      throw again;
    }
  }
}

function releaseLock(lockPath: string): void {
  try {
    const pid = Number(fs.readFileSync(lockPath, "utf8").trim());
    if (pid === process.pid) fs.unlinkSync(lockPath);
  } catch {
    // The lock is already gone.
  }
}

export function createProcessLock(lockPath: string): RunLock {
  return {
    async run<T>(fn: () => Promise<T>): Promise<RunOutcome<T>> {
      if (!tryAcquire(lockPath)) return { status: "skipped" };
      try {
        const value = await fn();
        return { status: "ran", value };
      } finally {
        releaseLock(lockPath);
      }
    },
  };
}

export function siteHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return url;
  }
}

export function createSiteGate(options: { intervalMs: number; clock: Clock }) {
  const last = new Map<string, number>();
  return {
    async wait(site: string) {
      if (options.intervalMs <= 0) {
        last.set(site, options.clock.now());
        return;
      }
      const previous = last.get(site);
      const now = options.clock.now();
      if (previous != null && now - previous < options.intervalMs) {
        await options.clock.sleep(options.intervalMs - (now - previous));
      }
      last.set(site, options.clock.now());
    },
  };
}

export function isNetworkError(message: string): boolean {
  return /timeout|timed out|net::|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|Target (page|closed)|Navigation|ERR_/i.test(
    message
  );
}

export async function retryResult<T>(options: {
  maxAttempts: number;
  baseDelayMs: number;
  clock: Clock;
  isRetryable: (result: T) => boolean;
  run: () => Promise<T>;
}): Promise<T> {
  const attempts = Math.max(1, options.maxAttempts);
  let last = await options.run();
  for (let failed = 1; failed < attempts; failed += 1) {
    if (!options.isRetryable(last)) return last;
    await options.clock.sleep(backoffDelayMs(failed, options.baseDelayMs));
    last = await options.run();
  }
  return last;
}

export async function runGuardedPass<T, R>(options: {
  items: T[];
  siteOf: (item: T) => string;
  clock: Clock;
  siteIntervalMs: number;
  maxAttempts: number;
  baseDelayMs: number;
  isRetryable: (result: R) => boolean;
  run: (item: T) => Promise<R>;
}): Promise<R[]> {
  const gate = createSiteGate({
    intervalMs: options.siteIntervalMs,
    clock: options.clock,
  });
  const results: R[] = [];
  for (const item of options.items) {
    const site = options.siteOf(item);
    const result = await retryResult({
      maxAttempts: options.maxAttempts,
      baseDelayMs: options.baseDelayMs,
      clock: options.clock,
      isRetryable: options.isRetryable,
      run: async () => {
        await gate.wait(site);
        return options.run(item);
      },
    });
    results.push(result);
  }
  return results;
}

export async function runWatchLoop(options: {
  everyMs: number;
  clock: Clock;
  lock: RunLock;
  runPass: () => Promise<void>;
  shouldStop?: () => boolean;
  maxPasses?: number;
}): Promise<{ ran: number; skipped: number }> {
  let ran = 0;
  let skipped = 0;
  let completed = 0;
  while (!options.shouldStop?.()) {
    if (options.maxPasses != null && completed >= options.maxPasses) break;
    const outcome = await options.lock.run(options.runPass);
    if (outcome.status === "ran") ran += 1;
    else skipped += 1;
    completed += 1;
    if (options.maxPasses != null && completed >= options.maxPasses) break;
    if (options.shouldStop?.()) break;
    await options.clock.sleep(options.everyMs);
  }
  return { ran, skipped };
}
