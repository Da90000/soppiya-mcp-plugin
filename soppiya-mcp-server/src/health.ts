import { request } from "node:http";
import { config } from "./config.js";
const cfg = config();
const ping = request(
  {
    hostname: "127.0.0.1",
    port: cfg.port,
    path: "/readyz",
    timeout: 3500,
    headers: { Host: new URL(cfg.origin).host },
  },
  (response) => {
    response.resume();
    if (response.statusCode !== 200) process.exitCode = 1;
  },
);
ping.on("error", () => {
  process.exitCode = 1;
});
ping.on("timeout", () => ping.destroy());
ping.end();
