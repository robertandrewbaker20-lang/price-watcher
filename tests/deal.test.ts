import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { eq } from "drizzle-orm";
import { assessDeal, dealPhrases } from "../src/lib/deal";
import { openDatabase, type AppDatabase } from "../src/lib/db";
import { priceHistory, watchedItems, type WatchedItem } from "../src/lib/db/schema";
import { recordCheck, type SendEmail } from "../src/lib/record";
import type { ScrapeResult } from "../src/lib/scrapers/types";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function point(daysAgo: number, price: number) {
  return { price, checkedAt: NOW - daysAgo * DAY };
}

test("a short history does not call a price low", () => {
  const deal = assessDeal({
    points: [point(10, 40), point(0, 30)],
    currentPrice: 30,
    wasPrice: 80,
    now: NOW,
  });
  assert.equal(deal.label, "Not enough history yet");
  assert.equal(deal.wasPriceFlag, "Not enough history yet");
  assert.equal(deal.lowestIn30, false);
  assert.equal(deal.lowestIn90, false);
  assert.deepEqual(dealPhrases(deal), ["Not enough history yet"]);
});

test("the 30-day low is named when the history is shorter than 90 days", () => {
  const deal = assessDeal({
    points: [point(40, 80), point(20, 70), point(0, 60)],
    currentPrice: 60,
    wasPrice: null,
    now: NOW,
  });
  assert.equal(deal.low30, 60);
  assert.equal(deal.lowestIn30, true);
  assert.equal(deal.lowestIn90, false);
  assert.equal(deal.label, "Lowest in 30 days");
  assert.equal(deal.wasPriceFlag, null);
});

test("the 90-day low wins over the 30-day low", () => {
  const deal = assessDeal({
    points: [point(100, 90), point(40, 70), point(5, 60), point(0, 50)],
    currentPrice: 50,
    wasPrice: null,
    now: NOW,
  });
  assert.equal(deal.low90, 50);
  assert.equal(deal.low30, 50);
  assert.equal(deal.typical, 60);
  assert.equal(deal.lowestIn90, true);
  assert.equal(deal.lowestIn30, true);
  assert.equal(deal.label, "Lowest in 90 days");
});

test("a price below an older 90-day price is only the 30-day low", () => {
  const deal = assessDeal({
    points: [point(100, 70), point(60, 40), point(20, 80), point(0, 60)],
    currentPrice: 60,
    wasPrice: null,
    now: NOW,
  });
  assert.equal(deal.low90, 40);
  assert.equal(deal.low30, 60);
  assert.equal(deal.lowestIn90, false);
  assert.equal(deal.lowestIn30, true);
  assert.equal(deal.label, "Lowest in 30 days");
});

test("a flat price is the low and reads as the usual price", () => {
  const deal = assessDeal({
    points: [point(100, 50), point(40, 50), point(0, 50)],
    currentPrice: 50,
    wasPrice: null,
    now: NOW,
  });
  assert.equal(deal.lowestIn90, true);
  assert.equal(deal.typical, 50);
  assert.equal(deal.label, "About the usual price");
});

test("a price above the median reads as higher than usual", () => {
  const deal = assessDeal({
    points: [point(40, 80), point(20, 80), point(10, 80), point(0, 100)],
    currentPrice: 100,
    wasPrice: null,
    now: NOW,
  });
  assert.equal(deal.typical, 80);
  assert.equal(deal.label, "Higher than usual");
});

test("a price under the median that is not the low reads as lower than usual", () => {
  const deal = assessDeal({
    points: [point(40, 100), point(20, 40), point(10, 100), point(0, 80)],
    currentPrice: 80,
    wasPrice: null,
    now: NOW,
  });
  assert.equal(deal.low30, 40);
  assert.equal(deal.typical, 90);
  assert.equal(deal.lowestIn30, false);
  assert.equal(deal.label, "Lower than usual");
});

test("a was price the item never sold near is inflated after 30 days", () => {
  const inflated = assessDeal({
    points: [point(40, 40), point(10, 50), point(0, 48)],
    currentPrice: 48,
    wasPrice: 100,
    now: NOW,
  });
  assert.equal(inflated.wasPriceFlag, "Was-price looks inflated");

  const near = assessDeal({
    points: [point(40, 96), point(0, 48)],
    currentPrice: 48,
    wasPrice: 100,
    now: NOW,
  });
  assert.equal(near.wasPriceFlag, null);

  const edge = assessDeal({
    points: [point(40, 95), point(0, 48)],
    currentPrice: 48,
    wasPrice: 100,
    now: NOW,
  });
  assert.equal(edge.wasPriceFlag, null);
});

test("an old price outside 90 days still counts for the was-price check", () => {
  const deal = assessDeal({
    points: [point(120, 200), point(10, 50), point(0, 50)],
    currentPrice: 50,
    wasPrice: 190,
    now: NOW,
  });
  assert.equal(deal.low90, 50);
  assert.equal(deal.wasPriceFlag, null);
});

async function withDb(run: (database: AppDatabase) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "price-watcher-deal-"));
  const opened = openDatabase(dir);
  try {
    await run(opened.db);
  } finally {
    opened.close();
    await rm(dir, { recursive: true, force: true });
  }
}

function reading(price: number, wasPrice: number | null = null): ScrapeResult {
  return {
    title: "Trail Wool Shirt",
    price,
    currency: "USD",
    inStock: true,
    sizeAvailable: null,
    image: null,
    wasPrice,
    reader: "jsonld",
    raw: { source: "test" },
  };
}

test("the alert email includes the deal words and stores the was price once", async () => {
  await withDb(async (database) => {
    await database.insert(watchedItems).values({
      id: "shirt",
      url: "https://example.com/products/trail-wool-shirt",
      title: "Trail Wool Shirt",
      notes: null,
      preferredSize: null,
      targetPrice: null,
      active: true,
      createdAt: new Date(NOW - 100 * DAY),
    });
    const rows = await database
      .select()
      .from(watchedItems)
      .where(eq(watchedItems.id, "shirt"));
    const item = rows[0] as WatchedItem;
    const sent: string[] = [];
    const sendEmail: SendEmail = async ({ text }) => {
      sent.push(text);
      return { ok: true, delivered: true };
    };

    await recordCheck(database, item, reading(100), {
      now: new Date(NOW - 90 * DAY),
      sendEmail,
    });
    await recordCheck(database, item, reading(85), {
      now: new Date(NOW - 40 * DAY),
      sendEmail,
    });
    const dropped = await recordCheck(database, item, reading(50, 200), {
      now: new Date(NOW),
      sendEmail,
    });
    const again = await recordCheck(database, item, reading(50, 200), {
      now: new Date(NOW + DAY),
      sendEmail,
    });

    const history = await database.select().from(priceHistory);
    assert.equal(dropped.alerted, true);
    assert.equal(dropped.dealLabel, "Lowest in 90 days. Was-price looks inflated");
    assert.equal(sent.length, 1);
    assert.match(sent[0] ?? "", /Lowest in 90 days/);
    assert.match(sent[0] ?? "", /Was-price looks inflated/);
    assert.equal(again.recorded, false);
    assert.equal(again.alerted, false);
    assert.equal(history.length, 3);
    assert.equal(history.find((row) => row.price === 50)?.wasPrice, 200);
    assert.equal(history.find((row) => row.price === 50)?.reader, "jsonld");
  });
});
