import { spawn, spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createConnection } from "node:net";
import { fileURLToPath } from "node:url";
import { createAuction } from "./new-auction.mjs";

// Run everything on this computer: two servers on ports 3001 and 3002, and
// Nginx in front of them on port 8080. The database comes from .env.
// With --demo it first adds a new auction, and a crashed server stays away for
// 15 seconds, so there is time to show that bidding continues.
const isDemo = process.argv.includes("--demo");
const RESTART_MS = isDemo ? 15_000 : 1_000;
const PORTS = ["3001", "3002"]; // the same as in nginx/bidhub.conf
const URL_OF_PAGE = "http://127.0.0.1:8080";

const folder = (path) => fileURLToPath(new URL(path, import.meta.url));
const server = folder("../");
const client = folder("../../client/");
const nginxFolder = folder("../../nginx/");

// Homebrew's folders are not always in the PATH.
const nginx = [
  process.env.NGINX_BIN || "nginx",
  "/opt/homebrew/bin/nginx",
  "/usr/local/bin/nginx",
].find((path) => !spawnSync(path, ["-v"]).error);

if (!nginx) {
  console.error("Nginx was not found. Install it, for example: brew install nginx");
  process.exit(1);
}

function isInUse(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.once("error", () => resolve(false));
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
  });
}

for (const port of [...PORTS, "8080"]) {
  if (await isInUse(port)) {
    console.error(`Port ${port} is in use. Stop the demo in the other terminal with Ctrl+C.`);
    process.exit(1);
  }
}

// Build the page for one shared address.
const build = spawnSync("npm", ["run", "build"], {
  cwd: client,
  env: { ...process.env, VITE_API_URL: "/api" },
  stdio: "inherit",
});
if (build.status !== 0) process.exit(1);

if (isDemo) {
  try {
    await createAuction();
    console.log("Created a new auction. It runs for one hour.");
  } catch (error) {
    console.error("Could not create an auction:", error.message);
    console.error("Check server/.env, and run `npm run db:setup` once on a new database.");
    process.exit(1);
  }
}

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
    () => setTimeout(() => !stopping && startServer(port), RESTART_MS).unref()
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
// The terminal was closed. Nginx would only reload on this signal and stay behind.
process.once("SIGHUP", () => stop());

PORTS.forEach(startServer);
start(
  "Nginx",
  nginx,
  ["-e", "stderr", "-p", nginxFolder, "-c", "bidhub.conf", "-g", "daemon off;"],
  {},
  () => stop(1)
);
console.log(`Open ${URL_OF_PAGE} once both servers are running. Stop with Ctrl+C.`);
