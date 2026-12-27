import process from "node:process";
import console from "node:console";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const name = "multi-exchange-keltner-cli";
const cwd = mkdtempSync(join(tmpdir(), "keltner-consumer-"));
const run = (file, args, dir = cwd) =>
  execFileSync(file, args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
try {
  const output = run(
    "npm",
    ["pack", "--silent", "--pack-destination", cwd],
    process.cwd(),
  );
  const filename = output.trim().split("\n").at(-1);
  assert.equal(filename, name + "-0.1.0.tgz");
  const files = run("tar", ["-tzf", filename]).trim().split("\n");
  for (const required of [
    "package.json",
    "README.md",
    "LICENSE",
    "dist/cli.js",
    "dist/index.js",
    "dist/index.d.ts",
  ])
    assert.ok(files.includes("package/" + required), required);
  const privatePaths =
    /\/(?:work[s]pace|home|Users|root|tmp)\/|[A-Z]:[\\/]Users[\\/]|file:\/\/|\.npmrc|\.env\b(?!\s*[.[])/i;
  const sensitive =
    /-----BEGIN [\w ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|npm_)[\w-]{25,}|AKIA[A-Z\d]{16}|0x[\da-f]{64}\b|(?:api[_-]?(?:secret|key)|private[_-]?key|pass(?:word|phrase)|token)\s*["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i;
  for (const file of files) {
    assert.match(
      file,
      /^package\/(?:package\.json|README\.md|LICENSE|dist\/[\w-]+(?:\.js|\.d\.ts))$/,
    );
    const body = run("tar", ["-xOzf", filename, file]);
    assert.ok(
      !privatePaths.test(body) && !sensitive.test(body),
      "Review sensitive content in " + file,
    );
  }
  console.log("Tarball contents and sensitive-data scan passed");
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  run("npm", [
    "install",
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    "./" + filename,
  ]);
  const cli = join(cwd, "node_modules", ".bin", name);
  assert.equal(JSON.parse(run(cli, ["venues", "--json"])).length, 10);
  assert.equal(run(cli, ["--version"]).trim(), "0.1.0");
  run(process.execPath, [
    "--input-type=module",
    "-e",
    `
 import {venues,channel,planOrder,placeOrder,cancelOwned,scan,consensus} from "${name}";
 if(venues.length!==10||![channel,planOrder,placeOrder,cancelOwned,scan,consensus].every(f=>typeof f==="function"))process.exit(1);
 `,
  ]);
  writeFileSync(
    join(cwd, "consumer.ts"),
    `
 import {scan,channel,placeOrder, type Venue,type Channel,type Plan,type Candle,type ScanRow} from "${name}";
 const venue: Venue="kraken";
 const rows: Promise<ScanRow[]>=scan([venue]);
 const analyze: (bars:Candle[])=>Channel=channel;
 const preview: (id:string)=>Promise<Plan>=placeOrder;
 // @ts-expect-error unsupported venue
 scan(["unsupported"]);
 `,
  );
  run(process.execPath, [
    resolve("node_modules/typescript/bin/tsc"),
    "--strict",
    "--module",
    "NodeNext",
    "--target",
    "ES2023",
    "--noEmit",
    "consumer.ts",
  ]);
  console.log(
    "Isolated install, executable, ESM and strict TypeScript consumer passed",
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
