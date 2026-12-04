import path from "node:path";
import { scoreExtractFixtures } from "../src/lib/scrapers/eval-score";

export async function main() {
  const score = await scoreExtractFixtures(
    path.join(process.cwd(), "tests/fixtures/eval")
  );
  for (const row of score.rows) {
    console.log(`${row.ok ? "ok" : "fail"} ${row.name}${row.ok ? "" : `: ${row.detail}`}`);
  }
  const pct = score.total === 0 ? 0 : Math.round((score.correct / score.total) * 100);
  console.log(`${score.correct}/${score.total} correct (${pct}%)`);
  if (score.correct !== score.total || score.total < 5) process.exitCode = 1;
}

const entry = process.argv[1] ?? "";
if (entry.includes("eval-extract")) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
