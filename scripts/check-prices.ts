import { config as loadEnv } from "dotenv";
import path from "path";

loadEnv({ path: path.join(process.cwd(), ".env.local") });
loadEnv({ path: path.join(process.cwd(), ".env") });

const args = process.argv.slice(2);

if (args.includes("--help") || args.includes("-h")) {
  console.log(`Usage: npm run check -- [--dry-run] [--every 6h]
       npm run watch

Check every active product. A price observation is stored when the price, stock, size, error, or was-price changed.
Running the check again on the same result does not add a row or send another alert.
Requests to the same site are spaced, and a network error is retried with exponential backoff.
A pass that is already running is skipped.

  --dry-run      Record the alert and do not call Resend
  --every 6h     Keep checking. 6h, 30m, 90s, and 1d are valid. npm run watch uses 6h.
`);
  process.exit(0);
}

if (args.includes("--dry-run")) {
  process.env.ALERT_DRY_RUN = "1";
}

function readEvery(argv: string[]): string | null {
  let value: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] !== "--every") continue;
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      throw new Error("--every needs a value like 6h");
    }
    value = next;
    i += 1;
  }
  return value;
}

function loggedOnly(note: string | null): boolean {
  return note === "dry-run" || note === "RESEND_API_KEY not set";
}

function lineFor(result: {
  title: string | null;
  itemId: string;
  error?: string;
  alerted: boolean;
  emailed: boolean;
  emailNote: string | null;
  recorded: boolean;
  price: number | null;
  alertReason: string | null;
  dealLabel: string | null;
}): string {
  const name = result.title ?? result.itemId;
  if (result.error) return `- ${name}: ERROR ${result.error}`;
  const price = result.price == null ? "n/a" : `$${result.price.toFixed(2)}`;
  const deal = result.dealLabel ? ` (${result.dealLabel})` : "";
  if (result.alerted) {
    const delivery = result.emailed
      ? "email sent"
      : loggedOnly(result.emailNote)
        ? "logged, email not sent"
        : `email failed: ${result.emailNote ?? "unknown error"}`;
    return `- ${name}: ALERT ${price}: ${result.alertReason ?? "price drop"} (${delivery})${deal}`;
  }
  if (result.recorded) return `- ${name}: recorded ${price}${deal}`;
  return `- ${name}: unchanged ${price}${deal}`;
}

async function runOnce(): Promise<number> {
  const { checkAllActive } = await import("../src/lib/check");
  const { closeBrowser } = await import("../src/lib/scrapers/browser");

  console.log(`[price-watcher] Checking active products ${new Date().toISOString()}`);
  const results = await checkAllActive();

  if (results.length === 0) {
    console.log("No active products. Add one in the app, then run this again.");
  }

  for (const result of results) {
    console.log(lineFor(result));
  }

  const recorded = results.filter((result) => result.recorded).length;
  const unchanged = results.filter(
    (result) => !result.recorded && !result.error
  ).length;
  const alerts = results.filter((result) => result.alerted).length;
  const errors = results.filter((result) => result.error).length;
  const mailFailures = results.filter(
    (result) => result.alerted && !result.emailed && !loggedOnly(result.emailNote)
  ).length;
  console.log(
    `[price-watcher] Done. ${results.length} product(s). recorded ${recorded}, unchanged ${unchanged}, alerts ${alerts}, errors ${errors}, email failures ${mailFailures}.`
  );

  await closeBrowser();
  return errors > 0 || mailFailures > 0 ? 1 : 0;
}

async function main() {
  const everyArg = readEvery(args);
  const { readConfig } = await import("../src/lib/config");
  const config = readConfig(process.env);
  const { watchLockPath } = await import("../src/lib/db");
  const { createProcessLock, runWatchLoop, systemClock } = await import(
    "../src/lib/schedule"
  );
  const { parseEvery } = await import("../src/lib/interval");

  const watch = args.includes("--watch") || everyArg != null;
  const every = everyArg ?? config.watchEvery;
  const fileLock = createProcessLock(watchLockPath());
  const lock = {
    async run<T>(fn: () => Promise<T>) {
      const outcome = await fileLock.run(fn);
      if (outcome.status === "skipped") {
        console.log(
          "[price-watcher] A check is already running. This pass was skipped."
        );
      }
      return outcome;
    },
  };
  let stopping = false;
  process.on("SIGINT", () => {
    stopping = true;
  });
  process.on("SIGTERM", () => {
    stopping = true;
  });

  if (watch) {
    const everyMs = parseEvery(every);
    console.log(`[price-watcher] Watching every ${every}.`);
    await runWatchLoop({
      everyMs,
      clock: systemClock(() => stopping),
      lock,
      shouldStop: () => stopping,
      runPass: async () => {
        await runOnce();
      },
    });
    const { closeBrowser } = await import("../src/lib/scrapers/browser");
    await closeBrowser();
    return;
  }

  const outcome = await lock.run(async () => runOnce());
  if (outcome.status === "skipped") {
    console.log("A check is already running.");
    process.exitCode = 1;
    return;
  }
  if (outcome.value > 0) process.exitCode = outcome.value;
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  const { closeBrowser } = await import("../src/lib/scrapers/browser");
  await closeBrowser();
  process.exit(1);
});
