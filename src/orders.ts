import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { broker, type Limit } from "./brokers.js";
import { candles, HOUR, markets, venues, type Venue } from "./markets.js";
import { channel } from "./channel.js";

export interface Confirmation {
  live?: boolean;
  confirm?: string;
}
type Status = "preview" | "reserved" | "open" | "closed";
export interface Plan extends Limit {
  id: string;
  venue: Venue;
  symbol: string;
  candleTime: number;
  expires: number;
  breakout: "above" | "below";
  notional: string;
  status: Status;
  orderId: string | null;
}
interface Entry {
  id: string;
  venue: Venue;
  candleTime: number;
  created: number;
  side: Limit["side"];
  price: number;
  lots: number;
  status: Status;
  orderId: string | null;
  account: string | null;
}

// One whole quote unit per price tick, 100000 lots per BTC. Thus price * lots
// is an exact integer amount in hundred-thousandths of a quote unit.
const scale = 100000;
function describe(row: Entry): Plan {
  const { id, venue, candleTime, created, side, price, lots, status, orderId } =
    row;
  if (
    !venues.includes(venue) ||
    !["buy", "sell"].includes(side) ||
    ![lots, price].every((n) => Number.isSafeInteger(n) && n > 0) ||
    lots * price > 100 * scale
  )
    throw new Error("Invalid order or per-order cap exceeded");
  return {
    id,
    venue,
    symbol: markets[venue],
    candleTime,
    expires: Math.min(created + 300000, candleTime + 2 * HOUR),
    side,
    breakout: side === "buy" ? "above" : "below",
    price: String(price),
    size: String(lots / scale),
    notional: String((price * lots) / scale),
    status,
    orderId,
  };
}

// Never hold the write lock across an SDK call.
function transaction<T>(work: (db: DatabaseSync) => T): T {
  const directory = join(homedir(), ".multi-exchange-keltner-cli");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, "orders.sqlite"), {
    timeout: 5000,
  });
  try {
    db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE IF NOT EXISTS orders(
 id TEXT PRIMARY KEY,venue TEXT NOT NULL,candleTime INTEGER NOT NULL,created INTEGER NOT NULL,
 side TEXT NOT NULL,price INTEGER NOT NULL,lots INTEGER NOT NULL,status TEXT NOT NULL,
 submitted INTEGER,account TEXT,orderId TEXT,
 UNIQUE(venue,account,orderId)
 ) STRICT;`);
    const result = work(db);
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
}

function lookup(db: DatabaseSync, id: string) {
  const row = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
  if (!row) throw new Error("Unknown journal ID");
  return row as unknown as Entry;
}
function enforce(db: DatabaseSync, row: Entry) {
  const now = Date.now();
  if (row.status !== "preview") throw new Error("Expected an unused preview");
  if (
    row.created > now ||
    row.candleTime + HOUR > now ||
    now >= describe(row).expires
  )
    throw new Error("Plan expired or clock changed");
  const totals = db
    .prepare(
      `SELECT
 count(*) FILTER(WHERE status IN ('reserved','open')) AS active,
 coalesce(sum(price*lots) FILTER(WHERE submitted>?),0) AS hourly,
 coalesce(sum(price*lots) FILTER(WHERE submitted>?),0) AS daily
 FROM orders`,
    )
    .get(now - HOUR, now - 24 * HOUR)!;
  const amount = row.price * row.lots;
  if (Number(totals.active) >= 3)
    throw new Error("Three open orders or reservations");
  if (Number(totals.hourly) + amount > 250 * scale)
    throw new Error("Rolling hour cap exceeded");
  if (Number(totals.daily) + amount > 500 * scale)
    throw new Error("Rolling day cap exceeded");
  return now;
}

export async function planOrder(venue: Venue, usd: string): Promise<Plan> {
  if (
    typeof usd !== "string" ||
    !/^\d{1,3}(\.\d{1,5})?$/.test(usd) ||
    Number(usd) > 100 ||
    Number(usd) <= 0
  )
    throw new Error("Use a positive decimal budget up to $100");
  const signal = channel(await candles(venue));
  if (signal.breakout === "inside")
    throw new Error("No close outside the channel (no breakout)");
  const buy = signal.breakout === "above";
  const price = buy ? Math.floor(signal.close) : Math.ceil(signal.close);
  if (!price) throw new Error("Invalid rounded price");
  const [units, fraction = ""] = usd.split(".");
  const budget = Number(units) * scale + Number(fraction.padEnd(5, "0"));
  const lots = Math.floor(budget / price);
  if (!lots) throw new Error("Budget below one lot");
  const row: Entry = {
    id: randomUUID(),
    venue,
    side: buy ? "buy" : "sell",
    price,
    lots,
    candleTime: signal.time,
    created: Date.now(),
    status: "preview",
    orderId: null,
    account: null,
  };
  return transaction((db) => {
    enforce(db, row);
    db.prepare(
      "INSERT INTO orders(id,venue,candleTime,created,side,price,lots,status) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      row.id,
      venue,
      row.candleTime,
      row.created,
      row.side,
      row.price,
      row.lots,
      row.status,
    );
    return describe(row);
  });
}

function confirmed(
  options: Confirmation,
  action: "PLACE" | "CANCEL",
  id: string,
) {
  if (options.live !== true) return false;
  if (options.confirm !== action + "-" + id)
    throw new Error("Explicit confirmation required: " + action + "-" + id);
  return true;
}
function connect(venue: Venue) {
  try {
    return broker(venue);
  } catch (e) {
    if (e instanceof Error && /^Missing [A-Z_]+$/.test(e.message)) throw e;
    // eslint-disable-next-line preserve-caught-error -- SDK causes may include credentials
    throw new Error("Cannot initialize signed SDK client");
  }
}
export async function placeOrder(
  id: string,
  options: Confirmation = {},
): Promise<Plan> {
  const { plan, client } = transaction((db) => {
    const row = lookup(db, id);
    const now = enforce(db, row);
    const plan = describe(row);
    if (!confirmed(options, "PLACE", id)) return { plan };
    const client = connect(row.venue);
    db.prepare(
      "UPDATE orders SET status='reserved',submitted=?,account=? WHERE id=?",
    ).run(now, client.account, id);
    return { plan, client };
  });
  if (!client) return plan;
  try {
    const result = await client.submit(plan);
    return transaction((db) => {
      db.prepare("UPDATE orders SET status=?,orderId=? WHERE id=?").run(
        result.filled ? "closed" : "open",
        result.id,
        id,
      );
      return describe(lookup(db, id));
    });
  } catch {
    throw new Error(
      "Submission uncertain. Reservation held. Check the exchange before retrying.",
    );
  }
}

export async function cancelOwned(
  id: string,
  options: Confirmation = {},
): Promise<Plan> {
  const row = transaction((db) => lookup(db, id));
  const plan = describe(row);
  if (plan.status !== "open" || !plan.orderId || !row.account)
    throw new Error("No owned open order");
  if (!confirmed(options, "CANCEL", id)) return plan;
  const client = connect(row.venue);
  if (client.account !== row.account)
    throw new Error("Different account from journal");
  try {
    // An acknowledgement may only mean queued. A rejected cancellation can also
    // mean the order already filled. In either case verify the same order ID.
    const closed = await client.cancel(plan.orderId).catch(() => false);
    if (!closed && !(await client.isClosed(plan.orderId))) throw new Error();
  } catch {
    throw new Error("Cancellation unconfirmed. Order still counted as open.");
  }
  return transaction((db) => {
    db.prepare("UPDATE orders SET status='closed' WHERE id=?").run(id);
    return describe(lookup(db, id));
  });
}
