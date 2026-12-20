import { createApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";

function main(): void {
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    process.stderr.write(`azhar-api refused to start: ${e instanceof ConfigError ? e.message : String(e)}\n`);
    process.exit(1);
  }

  const server = createApp(config);
  server.listen(config.port, config.host, () => {
    const origins = config.allowedOrigins.size ? [...config.allowedOrigins].join(", ") : "none (browsers refused)";
    process.stdout.write(
      `azhar-api listening on ${config.host}:${config.port} | cors: ${origins} | mcp auth: ` +
        `${config.mcpAuthToken ? "token" : "open"} | signing: ${config.remoteSigning ? "REMOTE (enabled)" : "disabled"}\n`,
    );
  });

  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main();
