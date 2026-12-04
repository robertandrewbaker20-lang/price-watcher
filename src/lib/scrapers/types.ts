export type PriceReader = "jsonld" | "meta" | "site" | "ai";

export type ScrapeResult = {
  title: string | null;
  price: number | null;
  currency: string;
  inStock: boolean | null;
  sizeAvailable: boolean | null;
  image: string | null;
  raw: Record<string, unknown>;
  error?: string;
  wasPrice?: number | null;
  reader?: PriceReader | null;
};

export type ScrapeContext = {
  url: string;
  preferredSize?: string | null;
  nameHint?: string | null;
  lastPrice?: number | null;
  expectedCurrency?: string | null;
};
