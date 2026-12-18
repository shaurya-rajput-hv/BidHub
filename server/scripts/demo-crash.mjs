import { spawnSync } from "node:child_process";

// Crash one of the demo's servers: `npm run demo:crash` or `npm run demo:crash 3001`.
const port = process.argv[2] ?? "3002";

if (!["3001", "3002"].includes(port)) {
  console.error("Choose server 3001 or 3002.");
  process.exit(1);
}

const run = (command, args) => spawnSync(command, args, { encoding: "utf8" }).stdout.trim();
const pid = run("lsof", ["-t", `-iTCP:${port}`, "-sTCP:LISTEN"]);

// Never stop another program that happens to use this port.
if (!pid || !run("ps", ["-o", "command=", "-p", pid]).includes("src/server.ts")) {
  console.error(`Server ${port} is not running.`);
  process.exit(1);
}

process.kill(Number(pid), "SIGKILL");
console.log(`Server ${port} crashed. It starts again in 15 seconds.`);
