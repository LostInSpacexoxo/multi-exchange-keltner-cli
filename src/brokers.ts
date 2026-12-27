import { createHash } from "node:crypto";
import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { SpotClient as Htx } from "@siebly/htx-api";
import { MainClient as Binance } from "binance";
import { RestClientV5 as Bybit } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import { RestClientV2 as Bitget } from "bitget-api";
import { markets, network, type Venue } from "./markets.js";

export const disclosure =
  "Hyperliquid SDK may set referral code SIEBLY and attempt builder approval with a main wallet. A builder fee of up to 0.1% may apply.";
export interface Limit {
  side: "buy" | "sell";
  price: string;
  size: string;
}
interface Broker {
  account: string;
  submit: (order: Limit) => Promise<{ id: string; filled: boolean }>;
  /** True only if cancellation itself confirms a terminal state. */
  cancel: (id: string) => Promise<boolean>;
  isClosed: (id: string) => Promise<boolean>;
}
function check(success: unknown): asserts success {
  if (!success) throw new Error("Unconfirmed SDK response");
}
function accepted(id: unknown, filled = false) {
  check(
    (typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id)) ||
      (typeof id === "number" && Number.isSafeInteger(id) && id > 0),
  );
  return { id: String(id), filled };
}

export function broker(venue: Venue): Broker {
  const symbol = markets[venue];
  function env(suffix: string) {
    const name = venue.toUpperCase() + "_" + suffix;
    const value = process.env[name]?.trim();
    if (!value) throw new Error("Missing " + name);
    return value;
  }
  const wallet = venue === "hyperliquid";
  const apiKey = wallet ? env("ACCOUNT_ADDRESS") : env("API_KEY"),
    apiSecret = wallet ? env("PRIVATE_KEY") : env("API_SECRET");
  const auth = { apiKey, apiSecret };
  const htxId = venue === "htx" ? env("ACCOUNT_ID") : "";
  const account = createHash("sha256")
    .update(JSON.stringify([venue, apiKey, htxId]))
    .digest("hex");
  switch (venue) {
    case "gateio": {
      const client = new Gate(auth, network);
      return {
        account,
        async submit({ side, price, size }) {
          const r = await client.submitSpotOrder({
            currency_pair: symbol,
            account: "spot",
            type: "limit",
            side,
            price,
            amount: size,
          });
          return accepted(r.id, r.status === "closed");
        },
        async isClosed(id) {
          const r = await client.getSpotOrder({
            order_id: id,
            currency_pair: symbol,
            account: "spot",
          });
          return (
            r.id === id && ["closed", "cancelled"].includes(r.status ?? "")
          );
        },
        async cancel(id) {
          const r = await client.cancelSpotOrder({
            currency_pair: symbol,
            order_id: id,
            account: "spot",
          });
          check(r.id === id);
          return r.status === "cancelled";
        },
      };
    }
    case "kucoin": {
      const client = new Kucoin(
        { ...auth, apiPassphrase: env("PASSPHRASE") },
        network,
      );
      return {
        account,
        async submit({ side, price, size }) {
          const r = await client.submitHFOrder({
            symbol,
            side,
            price,
            size,
            type: "limit",
            clientOid: client.generateNewOrderID(),
          });
          check(r.code === "200000");
          return accepted(r.data.orderId);
        },
        async isClosed(id) {
          const r = await client.getHFOrderDetailsByOrderId({
            orderId: id,
            symbol,
          });
          return (
            r.code === "200000" && r.data.id === id && r.data.active === false
          );
        },
        async cancel(orderId) {
          const r = await client.cancelHFOrderSync({ symbol, orderId });
          check(r.code === "200000" && r.data.orderId === orderId);
          return r.data.remainSize === "0" || r.data.status === "done";
        },
      };
    }
    case "coinbase": {
      const client = new Coinbase(auth, network);
      return {
        account,
        async submit({ side, price, size }) {
          const r = await client.submitOrder({
            product_id: symbol,
            side: side === "buy" ? "BUY" : "SELL",
            order_configuration: {
              limit_limit_gtc: { base_size: size, limit_price: price },
            },
          });
          check(r.success);
          return accepted(r.success_response?.order_id);
        },
        async cancel(id) {
          const [r] = (await client.cancelOrders({ order_ids: [id] })).results;
          check(r?.success && r.order_id === id);
          return false;
        },
        async isClosed(id) {
          const { order } = await client.getOrder({ order_id: id });
          return (
            order.order_id === id &&
            ["CANCELLED", "FILLED"].includes(order.status)
          );
        },
      };
    }
    case "hyperliquid": {
      const client = new Hyperliquid(
        { privateKey: apiSecret, accountAddress: apiKey },
        network,
      );
      return {
        account,
        async submit({ side, price, size }) {
          const r = await client.submitOrder({
            orders: [
              {
                a: symbol,
                b: side === "buy",
                p: price,
                s: size,
                r: false,
                t: { limit: { tif: "Gtc" } },
              },
            ],
          });
          check(r.status === "ok");
          const [status] = r.response.data.statuses;
          check(status && !("error" in status));
          return "filled" in status
            ? accepted(status.filled.oid, true)
            : accepted(status.resting.oid);
        },
        async isClosed(id) {
          const r = await client.getOrderStatus({ oid: id });
          return (
            r.status === "order" &&
            String(r.order.order.oid) === id &&
            ["filled", "canceled"].includes(r.order.status)
          );
        },
        async cancel(id) {
          const r = await client.cancelOrders({
            cancels: [{ a: symbol, o: Number(id) }],
          });
          check(r.status === "ok" && r.response.data.statuses[0] === "success");
          return true;
        },
      };
    }
    case "kraken": {
      const client = new Kraken(auth, network);
      return {
        account,
        async submit({ side, price, size }) {
          const r = await client.submitOrder({
            pair: symbol,
            type: side,
            price,
            volume: size,
            ordertype: "limit",
          });
          check(!r.error.length);
          return accepted(r.result.txid[0]);
        },
        async isClosed(id) {
          const r = await client.getOrders({ txid: id });
          return (
            !r.error.length &&
            ["closed", "canceled", "expired"].includes(
              r.result[id]?.status ?? "",
            )
          );
        },
        async cancel(txid) {
          const r = await client.cancelOrder({ txid });
          check(!r.error.length && r.result.count === 1);
          return !r.result.pending;
        },
      };
    }
    case "htx": {
      const client = new Htx(auth, network);
      return {
        account,
        async submit({ side, price, size }) {
          const r = await client.submitOrder({
            "account-id": htxId,
            symbol,
            type: `${side}-limit`,
            price,
            amount: size,
          });
          check(r.status === "ok");
          return accepted(r.data);
        },
        async cancel(orderId) {
          const r = await client.cancelOrderById({ orderId });
          check(r.status === "ok" && r.data === orderId);
          return false;
        },
        async isClosed(orderId) {
          const { data } = await client.getOrder({ orderId });
          return (
            String(data.id) === orderId &&
            ["canceled", "partial-canceled", "filled"].includes(data.state)
          );
        },
      };
    }
    case "binance": {
      const client = new Binance(
        { api_key: apiKey, api_secret: apiSecret },
        network,
      );
      return {
        account,
        async submit({ side, price, size }) {
          const r = await client.submitNewOrder({
            symbol,
            side: side === "buy" ? "BUY" : "SELL",
            price,
            quantity: size,
            type: "LIMIT",
            timeInForce: "GTC",
            newOrderRespType: "RESULT",
          });
          return accepted(r.orderId, r.status === "FILLED");
        },
        async isClosed(id) {
          const r = await client.getOrder({ symbol, orderId: id });
          return (
            String(r.orderId) === id &&
            [
              "FILLED",
              "CANCELED",
              "EXPIRED",
              "REJECTED",
              "EXPIRED_IN_MATCH",
            ].includes(r.status)
          );
        },
        async cancel(orderId) {
          const r = await client.cancelOrder({ symbol, orderId });
          check(String(r.orderId) === orderId);
          return r.status === "CANCELED";
        },
      };
    }
    case "bybit": {
      const client = new Bybit({ key: apiKey, secret: apiSecret }, network);
      return {
        account,
        async submit({ side, price, size }) {
          const r = await client.submitOrder({
            category: "spot",
            symbol,
            side: side === "buy" ? "Buy" : "Sell",
            orderType: "Limit",
            price,
            qty: size,
          });
          check(r.retCode === 0);
          return accepted(r.result.orderId);
        },
        async cancel(orderId) {
          const r = await client.cancelOrder({
            category: "spot",
            symbol,
            orderId,
          });
          check(r.retCode === 0 && r.result.orderId === orderId);
          return false;
        },
        async isClosed(orderId) {
          const history = await client.getHistoricOrders({
            category: "spot",
            symbol,
            orderId,
          });
          return (
            history.retCode === 0 &&
            history.result.list.some(
              (o) =>
                o.orderId === orderId &&
                ["Cancelled", "PartiallyFilledCanceled", "Filled"].includes(
                  o.orderStatus,
                ),
            )
          );
        },
      };
    }
    case "okx": {
      const client = new Okx({ ...auth, apiPass: env("PASSPHRASE") }, network);
      return {
        account,
        async submit({ side, price, size }) {
          const [r] = await client.submitOrder({
            instId: symbol,
            tdMode: "cash",
            side,
            ordType: "limit",
            px: price,
            sz: size,
          });
          check(r?.sCode === "0");
          return accepted(r.ordId);
        },
        async cancel(ordId) {
          const query = { instId: symbol, ordId };
          const [r] = await client.cancelOrder(query);
          check(r?.sCode === "0" && r.ordId === ordId);
          return false;
        },
        async isClosed(ordId) {
          const [order] = await client.getOrderDetails({
            instId: symbol,
            ordId,
          });
          return (
            order?.ordId === ordId &&
            ["canceled", "filled"].includes(order.state)
          );
        },
      };
    }
    case "bitget": {
      const client = new Bitget(
        { ...auth, apiPass: env("PASSPHRASE") },
        network,
      );
      return {
        account,
        async submit({ side, price, size }) {
          const r = await client.spotSubmitOrder({
            symbol,
            side,
            price,
            size,
            orderType: "limit",
            force: "gtc",
          });
          check(r.code === "00000");
          return accepted(r.data.orderId);
        },
        async cancel(orderId) {
          const r = await client.spotCancelOrder({ symbol, orderId });
          check(r.code === "00000" && r.data.orderId === orderId);
          return false;
        },
        async isClosed(orderId) {
          const orders = await client.getSpotOrder({ orderId });
          return (
            orders.code === "00000" &&
            orders.data.some(
              (o) =>
                o.orderId === orderId &&
                ["cancelled", "filled"].includes(o.status),
            )
          );
        },
      };
    }
  }
}
