#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import {
  cancelOwned,
  consensus,
  disclosure,
  markets,
  placeOrder,
  planOrder,
  scan,
  venues,
  type Plan,
  type Venue,
} from "./index.js";

const json = process.argv.includes("--json");
const cli = new Command()
  .name("multi-exchange-keltner-cli")
  .version("0.1.0")
  .description("Compare closed hourly BTC Keltner channels across ten venues")
  .option("--json", "emit machine-readable JSON")
  .exitOverride()
  .configureOutput({ writeErr: () => {} });
function venue(value: string): Venue {
  const name = venues.find((v) => v === value);
  if (!name) throw new Error("Expected venue: " + venues.join(", "));
  return name;
}
function print(rows: object[]) {
  if (json) console.log(JSON.stringify(rows));
  else console.table(rows);
}
function showPlan(plan: Plan, live = false) {
  const result = { mode: live ? "live" : "dry-run", ...plan };
  if (json) console.log(JSON.stringify(result));
  else
    console.table({
      ...result,
      candleTime: new Date(plan.candleTime).toISOString(),
      expires: new Date(plan.expires).toISOString(),
    });
}
cli
  .command("venues")
  .description("List supported BTC markets")
  .action(() => {
    print(
      venues.map((venue) => ({
        venue,
        symbol: markets[venue],
        market: venue === "hyperliquid" ? "perpetual" : "spot",
      })),
    );
  });
for (const [command, help] of Object.entries({
  scan: "Compare breakouts, channel position and volatility",
  channels: "Show EMA, ATR and channel boundaries",
  consensus: "Count successful signals and show the majority direction",
})) {
  cli
    .command(command)
    .description(help)
    .option("--venue <name>", "only scan this venue", venue)
    .action(async (options: { venue?: Venue }) => {
      const rows = await scan(options.venue ? [options.venue] : venues);
      const successes = rows.filter((r) => r.ok),
        errors = rows.filter((r) => !r.ok);
      if (!successes.length) process.exitCode = 1;
      if (command === "consensus") {
        const summary = consensus(successes);
        if (json) console.log(JSON.stringify({ ...summary, errors }));
        else {
          console.table([summary]);
          if (errors.length) console.table(errors);
        }
        return;
      }
      if (json) return print(rows);
      print(
        rows.map((r) => {
          if (!r.ok) return { venue: r.venue, error: r.error };
          const common = {
            venue: r.venue,
            symbol: r.symbol,
            openUTC: new Date(r.time).toISOString().slice(0, 13) + "Z",
            close: r.close,
          };
          return command === "channels"
            ? {
                ...common,
                lower: r.lower.toFixed(2),
                mid: r.mid.toFixed(2),
                upper: r.upper.toFixed(2),
                atr: r.atr.toFixed(2),
              }
            : {
                ...common,
                position: r.position.toFixed(3),
                width: (100 * r.bandwidth).toFixed(2) + "%",
                state: r.state,
                breakout: r.breakout,
              };
        }),
      );
    });
}
cli
  .command("plan-order")
  .description("Save a five-minute limit plan from the latest breakout")
  .requiredOption("--venue <name>", "one venue", venue)
  .requiredOption("--usd <amount>", "maximum quote budget up to 100")
  .action(async ({ venue, usd }: { venue: Venue; usd: string }) =>
    showPlan(await planOrder(venue, usd)),
  );
for (const [name, execute, action] of [
  ["place-order", placeOrder, "PLACE"],
  ["cancel-owned", cancelOwned, "CANCEL"],
] as const) {
  cli
    .command(name)
    .description(
      "Preview by journal ID or confirm a live " +
        action.toLowerCase() +
        " request",
    )
    .requiredOption("--id <uuid>", "local plan ID")
    .option("--live", "send a signed request with confirmation")
    .option("--confirm <phrase>", action + "-<uuid>")
    .action(
      async ({
        id,
        live,
        confirm,
      }: {
        id: string;
        live?: boolean;
        confirm?: string;
      }) => {
        showPlan(await execute(id, { live, confirm }), live);
      },
    );
}
if (process.argv.includes("--live")) console.error(disclosure);
try {
  await cli.parseAsync();
} catch (error) {
  if (error instanceof CommanderError && error.exitCode === 0)
    process.exitCode = 0;
  else {
    const message = error instanceof Error ? error.message : "Command failed";
    if (json) console.log(JSON.stringify({ error: message }));
    else console.error(message);
    process.exitCode = 1;
  }
}
