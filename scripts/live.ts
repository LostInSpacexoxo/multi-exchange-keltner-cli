import { scan } from "../src/markets.js";
if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error("Set RUN_LIVE_TESTS=1 to enable public network requests.");
  process.exitCode = 1;
} else {
  for (const row of await scan()) {
    console.log(
      row.venue,
      row.ok ? "PASS" : "FAIL",
      row.ok ? new Date(row.time).toISOString() : row.error,
    );
    if (!row.ok) process.exitCode = 1;
  }
}
