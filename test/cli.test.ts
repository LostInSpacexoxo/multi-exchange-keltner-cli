import { test } from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function cli(args: string, home = tmpdir(), status = 0) {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "./test/cli-transport.mjs",
      "--import",
      "tsx",
      "src/cli.ts",
      ...args.split(" "),
    ],
    { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } },
  );
  assert.equal(result.status, status, result.stderr + result.stdout);
  return result;
}
test("CLI tables, JSON, validation and public commands", () => {
  assert.equal(JSON.parse(cli("venues --json").stdout).length, 10);
  assert.match(cli("channels --venue binance").stdout, /upper/);
  assert.equal(
    JSON.parse(cli("--json scan --venue binance").stdout)[0].breakout,
    "above",
  );
  assert.equal(
    JSON.parse(cli("consensus --venue binance --json").stdout).direction,
    "above",
  );
  assert.match(
    JSON.parse(cli("scan --venue invalid --json", undefined, 1).stdout).error,
    /venue/,
  );
  assert.equal(
    JSON.parse(cli("scan --venue gateio --json", undefined, 1).stdout)[0].ok,
    false,
  );
});
test("CLI plan and preview persist across invocations, live actions require opt in", (t) => {
  const home = mkdtempSync(join(tmpdir(), "cli-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { id, mode } = JSON.parse(
    cli("plan-order --venue binance --usd 20 --json", home).stdout,
  );
  assert.equal(mode, "dry-run");
  const args = "place-order --id " + id + " --json";
  assert.equal(JSON.parse(cli(args, home).stdout).status, "preview");
  const live = cli(args + " --live", home, 1);
  assert.match(live.stderr, /SIEBLY.*0\.1%/);
  assert.match(JSON.parse(live.stdout).error, /confirmation/);
  assert.match(cli("cancel-owned --id " + id, home, 1).stderr, /owned/);
});
