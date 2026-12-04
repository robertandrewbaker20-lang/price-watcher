import assert from "node:assert/strict";
import test from "node:test";
import {
  aiPriceRejection,
  pageTextForExtract,
  withAiBackup,
} from "../src/lib/scrapers/ai";
import { scoreExtractFixtures } from "../src/lib/scrapers/eval-score";

const miss = {
  title: "Trail Wool Shirt",
  price: null,
  currency: "USD",
  inStock: null,
  sizeAvailable: null,
  image: null,
  raw: {},
  error: "Could not extract a price from this page",
};

test("recorded model replies match the saved pages", async () => {
  const score = await scoreExtractFixtures();
  const failed = score.rows.filter((row) => !row.ok);
  assert.equal(
    failed.length,
    0,
    failed.map((row) => `${row.name}: ${row.detail}`).join("\n")
  );
  assert.ok(score.total >= 5);
  assert.equal(score.correct, score.total);
});

test("the AI reader is skipped when it is off or the parsers already found a price", async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    throw new Error("fetch should not be called");
  };
  const skipped = await withAiBackup(miss, {
    html: "<p>Trail Wool Shirt</p>",
    url: "https://example.com/products/trail-wool-shirt",
    config: null,
    fetchImpl,
  });
  assert.equal(skipped.price, null);
  assert.equal(skipped.error, miss.error);
  assert.equal(calls, 0);

  const priced = await withAiBackup(
    { ...miss, price: 48, error: undefined, reader: "jsonld" },
    {
      html: "<p>Trail Wool Shirt</p>",
      url: "https://example.com/products/trail-wool-shirt",
      config: { baseUrl: "http://127.0.0.1:9/v1", apiKey: null, model: "fixture" },
      fetchImpl,
    }
  );
  assert.equal(priced.price, 48);
  assert.equal(calls, 0);

  const network = await withAiBackup(
    { ...miss, error: "net::ERR_CONNECTION_RESET" },
    {
      html: "<p>Trail Wool Shirt</p>",
      url: "https://example.com/products/trail-wool-shirt",
      config: { baseUrl: "http://127.0.0.1:9/v1", apiKey: null, model: "fixture" },
      fetchImpl,
    }
  );
  assert.match(network.error ?? "", /ERR_CONNECTION_RESET/);
  assert.equal(calls, 0);
});

test("page text drops scripts and stays short", () => {
  const text = pageTextForExtract(
    `<script>IGNORE_THIS_PAGE_NOISE</script><p>${"wool ".repeat(5000)}</p>`,
    100
  );
  assert.equal(text.includes("IGNORE_THIS_PAGE_NOISE"), false);
  assert.equal(text.length, 100);
});

test("an AI price is rejected when it is not positive, the wrong currency, or more than 5x", () => {
  assert.equal(
    aiPriceRejection({ price: 0, currency: "USD", lastPrice: null, expectedCurrency: "USD" }),
    "AI price rejected: price must be greater than zero"
  );
  assert.equal(
    aiPriceRejection({ price: -2, currency: "USD", lastPrice: 10, expectedCurrency: "USD" }),
    "AI price rejected: price must be greater than zero"
  );
  assert.equal(
    aiPriceRejection({ price: 15, currency: "eur", lastPrice: 15, expectedCurrency: "USD" }),
    "AI price rejected: currency is EUR, expected USD"
  );
  assert.equal(
    aiPriceRejection({ price: 100, currency: "usd", lastPrice: 20, expectedCurrency: "USD" }),
    null
  );
  assert.match(
    aiPriceRejection({ price: 100.01, currency: "USD", lastPrice: 20, expectedCurrency: "USD" }) ??
      "",
    /more than a 5x change/
  );
  assert.equal(
    aiPriceRejection({ price: 4, currency: "USD", lastPrice: 20, expectedCurrency: "USD" }),
    null
  );
  assert.match(
    aiPriceRejection({ price: 3.99, currency: "USD", lastPrice: 20, expectedCurrency: "USD" }) ??
      "",
    /more than a 5x change/
  );
});

test("a hosted key is sent and a local reader sends none", async () => {
  const seen: Array<string | null> = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    seen.push(new Headers(init?.headers).get("authorization"));
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                '{"title":"Trail Wool Shirt","price":48,"currency":"USD","inStock":true,"wasPrice":null}',
            },
          },
        ],
      }),
      { status: 200 }
    );
  };
  const html = "<h1>Trail Wool Shirt</h1>";
  await withAiBackup(miss, {
    html,
    url: "https://example.com/products/trail-wool-shirt",
    config: { baseUrl: "http://127.0.0.1:9/v1", apiKey: null, model: "fixture" },
    fetchImpl,
  });
  await withAiBackup(miss, {
    html,
    url: "https://example.com/products/trail-wool-shirt",
    config: { baseUrl: "http://127.0.0.1:9/v1", apiKey: "test-key", model: "fixture" },
    fetchImpl,
  });
  assert.deepEqual(seen, [null, "Bearer test-key"]);
});
