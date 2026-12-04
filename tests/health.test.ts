import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { eq } from "drizzle-orm";
import { openDatabase, type AppDatabase } from "../src/lib/db";
import { watchedItems, type WatchedItem } from "../src/lib/db/schema";
import { failingBadge, pageIsFailing } from "../src/lib/health";
import { recordCheck, type SendEmail } from "../src/lib/record";
import type { ScrapeResult } from "../src/lib/scrapers/types";

async function withDb(run: (database: AppDatabase) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "price-watcher-health-"));
  const opened = openDatabase(dir);
  try {
    await run(opened.db);
  } finally {
    opened.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function addProduct(database: AppDatabase): Promise<WatchedItem> {
  await database.insert(watchedItems).values({
    id: "lantern",
    url: "https://example.com/products/camp-lantern",
    title: "Camp Lantern",
    notes: null,
    preferredSize: null,
    targetPrice: null,
    active: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
  });
  const rows = await database
    .select()
    .from(watchedItems)
    .where(eq(watchedItems.id, "lantern"));
  const item = rows[0];
  if (!item) throw new Error("product insert failed");
  return item;
}

const blocked: ScrapeResult = {
  title: "Camp Lantern",
  price: null,
  currency: "USD",
  inStock: null,
  sizeAvailable: null,
  image: null,
  raw: { source: "test" },
  error: "The page timed out",
};

const sendEmail: SendEmail = async () => {
  throw new Error("email should not be called");
};

test("the failing badge appears on the third straight failure and clears after a price", async () => {
  assert.equal(failingBadge(2), null);
  assert.equal(pageIsFailing(2), false);
  assert.equal(failingBadge(3), "This page is failing");

  await withDb(async (database) => {
    const item = await addProduct(database);
    await recordCheck(database, item, blocked, {
      now: new Date("2026-04-01T00:00:00Z"),
      sendEmail,
    });
    await recordCheck(database, item, blocked, {
      now: new Date("2026-04-02T00:00:00Z"),
      sendEmail,
    });
    let rows = await database.select().from(watchedItems);
    assert.equal(rows[0]?.consecutiveFailures, 2);
    assert.equal(failingBadge(rows[0]?.consecutiveFailures ?? 0), null);

    await recordCheck(database, item, blocked, {
      now: new Date("2026-04-03T00:00:00Z"),
      sendEmail,
    });
    rows = await database.select().from(watchedItems);
    assert.equal(rows[0]?.consecutiveFailures, 3);
    assert.equal(rows[0]?.lastError, "The page timed out");
    assert.equal(failingBadge(rows[0]?.consecutiveFailures ?? 0), "This page is failing");

    await recordCheck(
      database,
      item,
      {
        title: "Camp Lantern",
        price: 64,
        currency: "USD",
        inStock: true,
        sizeAvailable: null,
        image: null,
        reader: "ai",
        raw: { source: "test" },
      },
      { now: new Date("2026-04-04T00:00:00Z"), sendEmail }
    );
    rows = await database.select().from(watchedItems);
    assert.equal(rows[0]?.consecutiveFailures, 0);
    assert.equal(rows[0]?.lastReader, "ai");
    assert.equal(
      rows[0]?.lastSuccessAt?.getTime(),
      Date.parse("2026-04-04T00:00:00Z")
    );
    assert.equal(failingBadge(rows[0]?.consecutiveFailures ?? 0), null);
  });
});
