import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { eq } from "drizzle-orm";
import { openDatabase } from "../src/lib/db";
import { notifications, priceHistory, watchedItems } from "../src/lib/db/schema";

const LEGACY_SQL = `
  CREATE TABLE watched_items (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    title TEXT,
    notes TEXT,
    preferred_size TEXT,
    target_price REAL,
    active INTEGER NOT NULL DEFAULT 1,
    last_checked INTEGER,
    last_price REAL,
    last_currency TEXT,
    last_in_stock INTEGER,
    last_size_available INTEGER,
    last_image TEXT,
    last_error TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE price_history (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES watched_items(id) ON DELETE CASCADE,
    price REAL,
    currency TEXT,
    in_stock INTEGER,
    size_available INTEGER,
    checked_at INTEGER NOT NULL,
    raw_data TEXT,
    error TEXT
  );
  CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES watched_items(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    success INTEGER NOT NULL DEFAULT 1
  );
`;

test("an existing database gains the new columns and keeps its rows", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "price-watcher-migrate-"));
  try {
    const legacy = new Database(path.join(dir, "price-watcher.db"));
    legacy.exec(LEGACY_SQL);
    legacy
      .prepare(
        `INSERT INTO watched_items (id, url, title, active, last_price, last_currency, created_at)
         VALUES (?, ?, ?, 1, ?, ?, ?)`
      )
      .run(
        "shirt",
        "https://example.com/products/trail-wool-shirt",
        "Trail Wool Shirt",
        48,
        "USD",
        1760000000000
      );
    legacy
      .prepare(
        `INSERT INTO price_history (id, item_id, price, currency, checked_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run("h1", "shirt", 48, "USD", 1760000000000);
    legacy
      .prepare(
        `INSERT INTO notifications (id, item_id, type, subject, message, sent_at, success)
         VALUES (?, ?, ?, ?, ?, ?, 1)`
      )
      .run("n1", "shirt", "price_drop", "Price drop", "Now: $48.00", 1760000000000);
    legacy.close();

    const opened = openDatabase(dir);
    const items = await opened.db.select().from(watchedItems);
    const history = await opened.db.select().from(priceHistory);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.title, "Trail Wool Shirt");
    assert.equal(items[0]?.lastPrice, 48);
    assert.equal(items[0]?.consecutiveFailures, 0);
    assert.equal(items[0]?.lastSuccessAt, null);
    assert.equal(items[0]?.lastReader, null);
    assert.equal(history.length, 1);
    assert.equal(history[0]?.price, 48);
    assert.equal(history[0]?.reader, null);
    assert.equal(history[0]?.wasPrice, null);

    await opened.db
      .update(watchedItems)
      .set({ consecutiveFailures: 2, lastReader: "jsonld" })
      .where(eq(watchedItems.id, "shirt"));
    opened.close();

    const again = openDatabase(dir);
    const kept = await again.db.select().from(watchedItems);
    const notes = await again.db.select().from(notifications);
    assert.equal(kept.length, 1);
    assert.equal(kept[0]?.consecutiveFailures, 2);
    assert.equal(kept[0]?.lastReader, "jsonld");
    assert.equal(kept[0]?.lastPrice, 48);
    assert.equal(notes.length, 1);
    assert.equal(notes[0]?.price, null);
    again.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
