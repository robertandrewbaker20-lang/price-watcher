import { readAiExtractConfig } from "../config";
import { detectSite } from "../sites";
import { withAiBackup } from "./ai";
import { scrapeBambu } from "./bambu";
import { fetchRenderedHtml, isTransientScrapeError } from "./browser";
import { scrapeDuluth } from "./duluth";
import { scrapeFromHtml } from "./generic";
import type { ScrapeContext, ScrapeResult } from "./types";

async function scrapeOnce(
  ctx: ScrapeContext
): Promise<{ result: ScrapeResult; html: string | null }> {
  const site = detectSite(ctx.url);
  try {
    if (site === "duluth") return { result: await scrapeDuluth(ctx), html: null };
    if (site === "bambu") return { result: await scrapeBambu(ctx), html: null };

    const { html } = await fetchRenderedHtml(ctx.url);
    const result = scrapeFromHtml(html, ctx.url);
    result.raw = { ...result.raw, source: "generic" };
    return { result, html };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      result: {
        title: null,
        price: null,
        currency: "USD",
        inStock: null,
        sizeAvailable: null,
        image: null,
        raw: { source: site, url: ctx.url },
        error: message,
      },
      html: null,
    };
  }
}

export async function scrapeProduct(ctx: ScrapeContext): Promise<ScrapeResult> {
  let { result, html } = await scrapeOnce(ctx);
  if (result.price == null && result.error && isTransientScrapeError(result.error)) {
    const second = await scrapeOnce(ctx);
    result = second.result;
    html = second.html ?? html;
  }
  if (result.price != null) return result;
  return withAiBackup(result, {
    html,
    url: ctx.url,
    config: readAiExtractConfig(process.env),
    lastPrice: ctx.lastPrice ?? null,
    expectedCurrency: ctx.expectedCurrency ?? null,
  });
}
