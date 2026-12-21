import { config } from "./config.js";
import { openDb } from "./db.js";
import { createApp } from "./http.js";
async function main() {
  const cfg = config(),
    db = await openDb(cfg);
  const server = createApp(cfg, db).listen(cfg.port, cfg.host, () =>
    console.log("Soppiya MCP (" + cfg.mode + ") at " + cfg.origin),
  );
  server.once("error", () => {
    console.error("Could not bind HTTP listener.");
    process.exitCode = 1;
    void db.close();
  });
  const stop = () => server.close(() => void db.close());
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
main().catch(() => {
  console.error(
    "Startup failed. Check the mode, database and identity provider settings.",
  );
  process.exitCode = 1;
});
