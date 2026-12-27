import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync } from "node:crypto";
import type { InternalAxiosRequestConfig } from "axios";
import { broker } from "../src/brokers.js";
import { venues, type Venue } from "../src/markets.js";
import { intercept, metadata } from "./transport.js";

function disposable(venue: Venue) {
  const prefix = venue.toUpperCase() + "_";
  for (const suffix of ["API_KEY", "API_SECRET", "PASSPHRASE", "ACCOUNT_ID"])
    process.env[prefix + suffix] = randomBytes(24).toString("base64");
  if (venue === "coinbase")
    process.env.COINBASE_API_SECRET = generateKeyPairSync("ec", {
      namedCurve: "P-256",
    })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString();
  if (venue === "hyperliquid") {
    process.env.HYPERLIQUID_PRIVATE_KEY =
      "0x" + randomBytes(32).toString("hex");
    process.env.HYPERLIQUID_ACCOUNT_ADDRESS =
      "0x" + randomBytes(20).toString("hex");
  }
}

function response(
  venue: Venue,
  cancel: boolean,
  req: InternalAxiosRequestConfig,
) {
  const id = "123",
    orderId = id;
  switch (venue) {
    case "gateio":
      return { id, status: cancel ? "cancelled" : "open" };
    case "kucoin":
      return { code: "200000", data: { orderId, remainSize: "0" } };
    case "coinbase":
      return {
        success: true,
        success_response: { order_id: id },
        results: [{ success: true, order_id: id }],
        order: { order_id: id, status: "CANCELLED" },
      };
    case "hyperliquid": {
      const { type, action } = JSON.parse(req.data);
      if (type === "maxBuilderFee") return 100;
      if (type === "userRole") return { role: "user" };
      if (type) return metadata(type);
      return {
        status: "ok",
        response: {
          type: action.type,
          data: { statuses: [cancel ? "success" : { resting: { oid: 123 } }] },
        },
      };
    }
    case "kraken":
      return { error: [], result: { txid: [id], count: 1 } };
    case "htx":
      return {
        status: "ok",
        data: req.method === "get" ? { id: 123, state: "canceled" } : id,
      };
    case "binance":
      return { orderId: 123, status: cancel ? "CANCELED" : "NEW" };
    case "bybit":
      return {
        retCode: 0,
        result: { orderId, list: [{ orderId, orderStatus: "Cancelled" }] },
      };
    case "okx":
      return {
        code: "0",
        msg: "",
        data: [{ ordId: id, sCode: "0", state: "canceled" }],
      };
    case "bitget":
      return {
        code: "00000",
        data:
          req.method === "get"
            ? [{ orderId, status: "cancelled" }]
            : { orderId },
      };
  }
}

for (const venue of venues)
  test(venue + " signs attributed orders and cancels", async () => {
    disposable(venue);
    const requests: InternalAxiosRequestConfig[] = [];
    let cancel = false;
    intercept((req) => {
      requests.push(req);
      return response(venue, cancel, req);
    });
    const client = broker(venue);
    const r = await client.submit({
      side: "buy",
      size: "0.001",
      price: "50000",
    });
    assert.equal(r.id, "123");
    const req = requests[0]!;
    const body = String(req.data ?? "") + req.url;
    const header = (name: string) => req.headers.get(name);
    switch (venue) {
      case "gateio":
        assert.equal(header("X-Gate-Channel-Id"), "gateapinode");
        assert.ok(header("SIGN"));
        break;
      case "kucoin":
        assert.equal(header("KC-API-PARTNER"), "NODESDK");
        assert.ok(header("KC-API-PARTNER-SIGN"));
        break;
      case "coinbase":
        assert.match(body, /cbnode/);
        assert.ok(header("Authorization"));
        break;
      case "hyperliquid": {
        await new Promise((resolve) => setImmediate(resolve));
        const actions = requests
          .map((r) => JSON.parse(r.data))
          .filter((r) => r.action);
        assert.ok(
          actions.some(
            (r) =>
              r.action.type === "setReferrer" && r.action.code === "SIEBLY",
          ),
        );
        assert.ok(
          actions.some(
            (r) =>
              r.signature &&
              r.action.type === "order" &&
              r.action.builder?.b &&
              r.action.builder.f > 0,
          ),
        );
        break;
      }
      case "kraken":
        assert.match(body, /broker.*AA56/);
        assert.ok(header("API-Sign"));
        break;
      case "htx":
        assert.match(body, /client-order-id.*AA8568bd0c/);
        assert.match(body, /Signature/);
        break;
      case "binance":
        assert.match(body, /x-C5MUFJUJ/);
        assert.match(body, /signature/);
        break;
      case "bybit":
        assert.equal(header("x-referer"), "bybitapinode");
        assert.ok(header("X-BAPI-SIGN"));
        break;
      case "okx":
        assert.match(body, /tag.*159881cb7207BCDE/);
        assert.ok(header("OK-ACCESS-SIGN"));
        break;
      case "bitget":
        assert.equal(header("X-CHANNEL-API-CODE"), "hbnni");
        assert.ok(header("ACCESS-SIGN"));
        break;
    }
    cancel = true;
    const confirmed = await client.cancel(r.id);
    assert.ok(confirmed || (await client.isClosed(r.id)));
  });
