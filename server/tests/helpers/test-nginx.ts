import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFreePort } from "./free-port.js";
import type { TestServer } from "./test-server.js";

const nginx = process.env.NGINX_BIN || "nginx";

export const hasNginx = !spawnSync(nginx, ["-v"]).error;

// Start Nginx with the real nginx/bidhub.conf, but on free ports.
export async function startTestNginx([first, second]: TestServer[]) {
  const folder = await mkdtemp(join(tmpdir(), "bidhub-nginx-"));
  const port = await findFreePort();
  const url = `http://127.0.0.1:${port}`;
  const config = (await readFile("../nginx/bidhub.conf", "utf8"))
    .replaceAll("127.0.0.1:3001", new URL(first.url).host)
    .replaceAll("127.0.0.1:3002", new URL(second.url).host)
    .replace("127.0.0.1:8080", `127.0.0.1:${port}`);
  await mkdir(join(folder, "temp"));
  await writeFile(join(folder, "bidhub.conf"), config);

  let output = "";
  const child = spawn(nginx, [
    ...["-e", "stderr"],
    ...["-p", folder + "/"],
    ...["-c", "bidhub.conf"],
    ...["-g", "daemon off;"],
  ]);
  const exited = once(child, "exit");
  child.stderr.on("data", (data) => (output += data));

  async function stop() {
    child.kill();
    await exited;
    await rm(folder, { recursive: true });
  }

  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    if ((await fetch(`${url}/api/health`).catch(() => null))?.ok) {
      return { url, stop, output: () => output };
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  await stop();
  throw new Error(`Nginx did not start:\n${output}`);
}
