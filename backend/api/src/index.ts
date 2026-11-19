import {createServer} from "node:http";
import {config} from "./config.js";

const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/api/health") {
    res.writeHead(200, {
      "content-type": "application/json",
      "access-control-allow-origin": config.corsOrigin,
      "cache-control": "no-store",
    });
    res.end(
      JSON.stringify({
        status: "ok",
        chainId: config.chainId,
        poolManager: config.poolManager,
        coordinator: config.coordinator,
      }),
    );
    return;
  }

  res.writeHead(404, {"content-type": "application/json"});
  res.end(JSON.stringify({error: "not_found"}));
});

server.listen(config.port, () => {
  console.log(`[api] listening on http://localhost:${config.port} (chain ${config.chainId})`);
});
