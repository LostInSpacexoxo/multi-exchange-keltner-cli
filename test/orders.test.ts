import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { HOUR } from "../src/markets.js";
import { planOrder, placeOrder, cancelOwned } from "../src/orders.js";
import { intercept } from "./transport.js";

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "journal-"));
  const saved = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = saved;
    rmSync(home, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ["Date"], now: HOUR * 480000 });
  process.env.BINANCE_API_KEY = randomBytes(16).toString("hex");
  process.env.BINANCE_API_SECRET = randomBytes(16).toString("hex");
  const data = { signed: 0, close: 50000.99, fail: false };
  intercept((req) => {
    if (req.method === "get") {
      return Array.from({ length: 100 }, (_, i) => {
        const time = Math.floor(Date.now() / HOUR) * HOUR - (100 - i) * HOUR;
        const price = i === 99 ? data.close : 48000;
        return [time, price, price + 1, price - 1, price, 1];
      });
    }
    data.signed++;
    if (data.fail) throw new Error("transport details");
    if (req.method === "delete")
      return {
        orderId: Number(new URL(req.url!).searchParams.get("orderId")),
        status: "CANCELED",
      };
    return { orderId: data.signed, status: "NEW" };
  });
  return data;
}
const preview = (usd = "100") => planOrder("binance", usd);
const place = (id: string) =>
  placeOrder(id, { live: true, confirm: "PLACE-" + id });
const cancel = (id: string) =>
  cancelOwned(id, { live: true, confirm: "CANCEL-" + id });
test("rounds away from crossing and confirms one exact saved plan", async (t) => {
  const data = setup(t);
  const p = await preview("30.49");
  assert.equal(p.price, "50000");
  assert.equal(p.size, "0.0006");
  assert.equal(p.notional, "30");
  assert.equal((await placeOrder(p.id)).status, "preview");
  await assert.rejects(placeOrder(p.id, { live: true }), /confirm/i);
  await assert.rejects(cancel(p.id), /owned/);
  await assert.rejects(cancel("missing"), /Unknown/);
  assert.equal(data.signed, 0);
  await place(p.id);
  await assert.rejects(place(p.id), /preview/);
  assert.equal((await cancelOwned(p.id)).status, "open");
  await assert.rejects(
    cancelOwned(p.id, { live: true, confirm: "PLACE-" + p.id }),
    /confirm/i,
  );
  process.env.BINANCE_API_KEY = randomBytes(24).toString("hex");
  await assert.rejects(cancel(p.id), /account/);
  assert.equal(data.signed, 1);
});
test("invalid size, no breakout and stale plans fail closed", async (t) => {
  const data = setup(t);
  for (const usd of ["0", "-1", "1e3", "100.01", "0.01", "NaN"])
    await assert.rejects(preview(usd));
  data.close = 48000;
  await assert.rejects(preview(), /breakout/);
  data.close = 45000.1;
  const plan = await preview();
  assert.equal(plan.side, "sell");
  assert.equal(plan.price, "45001");
  t.mock.timers.tick(300001);
  await assert.rejects(place(plan.id), /expired/);
  assert.equal(data.signed, 0);
});
test("concurrent reservations and uncertain requests consume open slots", async (t) => {
  const data = setup(t);
  const plans = await Promise.all(
    Array.from({ length: 4 }, () => preview("25")),
  );
  data.fail = true;
  await assert.rejects(place(plans[0]!.id), /uncertain/);
  data.fail = false;
  const results = await Promise.allSettled(
    plans.slice(1).map((p) => place(p.id)),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
  assert.equal(data.signed, 3);
  await assert.rejects(place(plans[0]!.id), /preview/);
});
test("cancel does not reset rolling caps, which expire at their boundaries", async (t) => {
  setup(t);
  for (let hour = 0; hour < 2; hour++) {
    for (const amount of ["100", "100", "50"]) {
      const { id } = await preview(amount);
      await place(id);
      assert.equal((await cancel(id)).status, "closed");
    }
    await assert.rejects(preview("5"), /hour/);
    t.mock.timers.tick(HOUR);
  }
  await assert.rejects(preview("5"), /day/);
  t.mock.timers.tick(22 * HOUR);
  await preview();
});
test("an ambiguous cancellation only releases a verified terminal order", async (t) => {
  setup(t);
  const { id } = await preview();
  await place(id);
  let orderId = 2;
  intercept((req) => {
    if (req.method === "delete") throw new Error("already filled");
    return { orderId, status: "FILLED" };
  });
  await assert.rejects(cancel(id), /unconfirmed/);
  assert.equal((await cancelOwned(id)).status, "open");
  orderId = 1;
  assert.equal((await cancel(id)).status, "closed");
  await assert.rejects(cancel(id), /owned/);
});
test("missing credentials leave the preview unused", async (t) => {
  const data = setup(t);
  const { id } = await preview();
  delete process.env.BINANCE_API_KEY;
  await assert.rejects(place(id), /Missing BINANCE_API_KEY/);
  assert.equal((await placeOrder(id)).status, "preview");
  assert.equal(data.signed, 0);
});
