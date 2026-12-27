import "./offline.mjs";
import { createRequire } from "node:module";
const hour = 3600000;
const end = Math.floor(Date.now() / hour) * hour;
createRequire(import.meta.url)("axios").defaults.adapter = async (config) => {
  if (config.method !== "get") throw new Error("Unexpected signed request");
  const data = Array.from({ length: 100 }, (_, i) => {
    const price = i === 99 ? 50000 : 48000;
    return [end - (100 - i) * hour, price, price + 1, price - 1, price, 1];
  });
  return { status: 200, statusText: "OK", headers: {}, data, config };
};
