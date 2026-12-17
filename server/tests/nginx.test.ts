import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { io } from "socket.io-client";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { findFreePort } from "./helpers/free-port.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";
import { startTestServer, type TestServer } from "./helpers/test-server.js";

// The real nginx/bidhub.conf, with free ports. Skipped without Nginx.
const nginx = process.env.NGINX_BIN || "nginx";
const skip = spawnSync(nginx, ["-v"]).error ? "Nginx is not installed" : false;

let db: TestDatabase;
let servers: TestServer[] = [];
let url: string;
let stopNginx = async () => {};

before(async () => {
  if (skip) return;

  db = await startTestDatabase();
  await setupDatabase(db.pool);
  servers = await Promise.all(
    [1, 2].map(() => startTestServer(db, { ARRIVAL_CLOCK: "nginx" }))
  );

  const folder = await mkdtemp(join(tmpdir(), "bidhub-nginx-"));
  const port = await findFreePort();
  const config = (await readFile("../nginx/bidhub.conf", "utf8"))
    .replaceAll("127.0.0.1:3001", new URL(servers[0].url).host)
    .replaceAll("127.0.0.1:3002", new URL(servers[1].url).host)
    .replace("127.0.0.1:8080", `127.0.0.1:${port}`);
  await mkdir(join(folder, "temp"));
  await writeFile(join(folder, "bidhub.conf"), config);

  url = `http://127.0.0.1:${port}`;
  const child = spawn(
    nginx,
    ["-e", "stderr", "-p", folder + "/", "-c", "bidhub.conf", "-g", "daemon off;"],
    { stdio: "inherit" }
  );
  stopNginx = async () => {
    child.kill();
    await once(child, "exit");
    await rm(folder, { recursive: true });
  };

  for (let i = 0; i < 100; i++) {
    if ((await fetch(`${url}/api/health`).catch(() => null))?.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Nginx did not start.");
});

after(async () => {
  await stopNginx();
  await Promise.all(servers.map((server) => server.stop()));
  await db?.stop();
});

async function placeBid(cookie: string, rupees: number, headers = {}) {
  const response = await fetch(`${url}/api/bids`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie, ...headers },
    body: JSON.stringify({ amount: rupees * 100, confirmSelfOutbid: true }),
  });

  return response.json() as Promise<{ status: string }>;
}

test("a fake arrival time is replaced by Nginx's own", { skip }, async () => {
  const cookie = await servers[0].login("bidder1@bidhub.test");
  const reply = await placeBid(cookie, 200, { "X-Received-At": "1000000000.000" });
  assert.equal(reply.status, "ACCEPTED");

  const { rows } = await db.pool.query(
    "SELECT abs(extract(epoch FROM now() - received_at))::float AS age FROM bids"
  );
  assert.ok(rows[0].age < 2, `arrived ${rows[0].age} s ago`);
});

test("a viewer gets live updates through Nginx", { skip }, async () => {
  const cookie = await servers[0].login("bidder2@bidhub.test");
  const socket = io(url, { transports: ["websocket"], extraHeaders: { cookie } });

  try {
    await once(socket as any, "connect");
    const update = once(socket as any, "auction:update");
    await placeBid(cookie, 300);
    assert.equal((await update)[0].currentPrice, 30_000);
  } finally {
    socket.disconnect();
  }
});

// Last, because it kills a server.
test("both servers get bids, and one can be killed", { skip }, async () => {
  const cookies = await Promise.all(
    [1, 2, 3, 4].map((n) => servers[0].login(`bidder${n}@bidhub.test`))
  );
  const rush = (from: number) =>
    Promise.all(
      Array.from({ length: 24 }, (_, i) => placeBid(cookies[i % 4], from + i))
    );
  await rush(1_000);

  for (const server of servers) assert.match(server.output(), /bid_/);

  await servers[1].kill();
  await new Promise((resolve) => setTimeout(resolve, 1_100)); // the bid limit
  const replies = await rush(2_000);

  assert.ok(replies.every(({ status }) => /ACCEPTED|REJECTED/.test(status)));
  const { rows } = await db.pool.query("SELECT highest_bid::int AS paise FROM auctions");
  assert.equal(rows[0].paise, 202_300);
});
