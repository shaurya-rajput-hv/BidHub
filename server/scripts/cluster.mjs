import { spawn, spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Run everything on this computer: two servers on ports 3001 and 3002, and
// Nginx in front of them on port 8080. The database comes from .env.
const PORTS = ["3001", "3002"]; // the same as in nginx/bidhub.conf
const URL_OF_PAGE = "http://127.0.0.1:8080";

const folder = (path) => fileURLToPath(new URL(path, import.meta.url));
const server = folder("../");
const client = folder("../../client/");
const nginxFolder = folder("../../nginx/");
const nginx = process.env.NGINX_BIN || "nginx";

if (spawnSync(nginx, ["-v"]).error) {
  console.error("Nginx was not found. Install it, for example: brew install nginx");
  process.exit(1);
}

// Build the page for one shared address.
const build = spawnSync("npm", ["run", "build"], {
  cwd: client,
  env: { ...process.env, VITE_API_URL: "/api" },
  stdio: "inherit",
});
if (build.status !== 0) process.exit(1);

await mkdir(nginxFolder + "temp", { recursive: true });

const running = new Set();
let stopping = false;

function start(name, command, args, options, onExit) {
  const child = spawn(command, args, { stdio: "inherit", ...options });
  running.add(child);
  child.once("exit", (code, signal) => {
    running.delete(child);
    if (stopping) return;

    console.error(`${name} stopped (${signal ?? code}).`);
    onExit();
  });
}

function startServer(port) {
  start(
    `Server ${port}`,
    process.execPath,
    ["--import", "tsx", "src/server.ts"],
    {
      cwd: server,
      env: {
        ...process.env,
        PORT: port,
        HOST: "127.0.0.1",
        CLIENT_ORIGIN: URL_OF_PAGE,
        ARRIVAL_CLOCK: "nginx",
      },
    },
    () => setTimeout(() => !stopping && startServer(port), 1_000)
  );
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of running) child.kill();
}

process.once("SIGINT", () => stop());
process.once("SIGTERM", () => stop());

PORTS.forEach(startServer);
start(
  "Nginx",
  nginx,
  ["-e", "stderr", "-p", nginxFolder, "-c", "bidhub.conf", "-g", "daemon off;"],
  {},
  () => stop(1)
);
console.log(`Open ${URL_OF_PAGE} once both servers are running. Stop with Ctrl+C.`);
