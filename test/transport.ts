import axios, {
  type AxiosAdapter,
  type InternalAxiosRequestConfig,
} from "axios";
import { createRequire } from "node:module";

// SDKs use both Axios module formats. Intercept below serialization and signing.
export function intercept(
  handler: (request: InternalAxiosRequestConfig) => unknown,
) {
  const adapter: AxiosAdapter = async (config) => ({
    data: handler(config),
    status: 200,
    statusText: "OK",
    headers: {},
    config,
  });
  axios.defaults.adapter = adapter;
  createRequire(import.meta.url)("axios").defaults.adapter = adapter;
}
export function metadata(type: string) {
  switch (type) {
    case "allPerpMetas":
      return [{ universe: [{ name: "BTC", szDecimals: 5 }] }];
    case "spotMeta":
      return { tokens: [], universe: [] };
    case "perpDexs":
      return [null];
  }
}
