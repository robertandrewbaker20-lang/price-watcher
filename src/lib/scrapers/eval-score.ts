import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { withAiBackup, type AiExtractConfig } from "./ai";
import type { PriceReader } from "./types";

const FIXTURE_CONFIG: AiExtractConfig = {
  baseUrl: "http://127.0.0.1:9/v1",
  apiKey: null,
  model: "fixture-model",
};

type Expectation = {
  marker: string;
  title: string | null;
  price: number | null;
  currency: string;
  inStock: boolean | null;
  wasPrice: number | null;
  reader: PriceReader | null;
  error: string | null;
  lastPrice: number | null;
  lastCurrency: string | null;
  url?: string;
};

export type ExtractScoreRow = {
  name: string;
  ok: boolean;
  detail: string;
};

function same(actual: unknown, expected: unknown): boolean {
  return actual === expected || (actual == null && expected == null);
}

export async function scoreExtractFixtures(
  dir = path.join(process.cwd(), "tests/fixtures/eval")
): Promise<{ rows: ExtractScoreRow[]; correct: number; total: number }> {
  const files = (await readdir(dir)).filter((name) => name.endsWith(".html")).sort();
  const rows: ExtractScoreRow[] = [];

  for (const file of files) {
    const name = file.replace(/\.html$/, "");
    const html = await readFile(path.join(dir, file), "utf8");
    const recorded = JSON.parse(
      await readFile(path.join(dir, `${name}.response.json`), "utf8")
    ) as { content: string };
    const expected = JSON.parse(
      await readFile(path.join(dir, `${name}.expected.json`), "utf8")
    ) as Expectation;

    let requestBody = "";
    const result = await withAiBackup(
      {
        title: null,
        price: null,
        currency: "USD",
        inStock: null,
        sizeAvailable: null,
        image: null,
        raw: {},
        error: "Could not extract a price from this page",
      },
      {
        html,
        url: expected.url ?? `https://example.com/products/${name}`,
        config: FIXTURE_CONFIG,
        lastPrice: expected.lastPrice,
        expectedCurrency: expected.lastCurrency,
        fetchImpl: async (_url, init) => {
          requestBody = String(init?.body ?? "");
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: recorded.content } }],
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        },
      }
    );

    const problems: string[] = [];
    if (!requestBody.includes(expected.marker)) {
      problems.push(`request missed ${expected.marker}`);
    }
    if (requestBody.includes("IGNORE_THIS_PAGE_NOISE")) {
      problems.push("request included script text");
    }
    if (!same(result.title, expected.title)) {
      problems.push(`title ${result.title} != ${expected.title}`);
    }
    if (!same(result.price, expected.price)) {
      problems.push(`price ${result.price} != ${expected.price}`);
    }
    if (!same(result.currency, expected.currency)) {
      problems.push(`currency ${result.currency} != ${expected.currency}`);
    }
    if (!same(result.inStock, expected.inStock)) {
      problems.push(`inStock ${result.inStock} != ${expected.inStock}`);
    }
    if (!same(result.wasPrice ?? null, expected.wasPrice)) {
      problems.push(`wasPrice ${result.wasPrice} != ${expected.wasPrice}`);
    }
    if (!same(result.reader ?? null, expected.reader)) {
      problems.push(`reader ${result.reader} != ${expected.reader}`);
    }
    if (!same(result.error ?? null, expected.error)) {
      problems.push(`error ${result.error} != ${expected.error}`);
    }

    rows.push({
      name,
      ok: problems.length === 0,
      detail: problems.length === 0 ? "ok" : problems.join("; "),
    });
  }

  const correct = rows.filter((row) => row.ok).length;
  return { rows, correct, total: rows.length };
}
