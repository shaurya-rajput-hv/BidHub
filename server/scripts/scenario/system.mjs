import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";
import pg from "pg";

// A complete BidHub that is thrown away afterwards: a temporary PostgreSQL, two real
// servers and Nginx with the real configuration. Nothing of the demo is touched.
const SERVER = fileURLToPath(new URL("../../", import.meta.url));
const NGINX_CONF = fileURLToPath(new URL("../../../nginx/bidhub.conf", import.meta.url));
const SECRET = "only-for-scenarios";

const postgresFolders = () => {
  const root = "/Library/PostgreSQL";
  const installed = existsSync(root) ? readdirSync(root).map((v) => `${root}/${v}/bin`) : [];
  return [process.env.PG_BIN, ...installed, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].filter(Boolean);
};
const pgBin = postgresFolders().find((folder) => existsSync(join(folder, "initdb")));
const nginxBin = [process.env.NGINX_BIN, "/opt/homebrew/bin/nginx", "/usr/local/bin/nginx", "/usr/sbin/nginx"]
  .find((path) => path && existsSync(path));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

export async function startPostgres() {
  if (!pgBin) throw new Error("PostgreSQL's initdb was not found. Set PG_BIN to its bin folder.");

  const folder = mkdtempSync(join(tmpdir(), "bidhub-pg-"));
  const port = await freePort();
  const run = (program, args) => execFileSync(join(pgBin, program), args, { stdio: "ignore" });
  const start = () => run("pg_ctl", ["-D", folder + "/data", "-w", "-l", folder + "/log", "-o",
    `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`, "start"]);

  run("initdb", ["-D", folder + "/data", "-U", "postgres", "-A", "trust", "-E", "UTF8"]);
  start();

  const config = { host: "127.0.0.1", port, user: "postgres", password: "x", database: "postgres" };
  const pool = new pg.Pool({ ...config, max: 4, connectionTimeoutMillis: 1_000 });
  pool.on("error", () => {}); // some scenarios stop PostgreSQL
  await pool.query(readFileSync(join(SERVER, "src/infrastructure/database/migrations/001_initial_schema.sql"), "utf8"));

  return {
    config,
    pool,
    crash: () => run("pg_ctl", ["-D", folder + "/data", "-m", "immediate", "stop"]),
    start,
    async stop() {
      await pool.end().catch(() => {});
      try {
        run("pg_ctl", ["-D", folder + "/data", "-m", "immediate", "stop"]);
      } catch {
        // It was already stopped.
      }
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

// One auction with `count` registered bidders: number n is "Bidder n".
export async function createAuction(pool, count) {
  const { rows } = await pool.query(
    `INSERT INTO auctions (title, starting_price, minimum_increment, start_time, end_time)
     VALUES ('Scenario', 10000, 100, now(), now() + interval '1 hour') RETURNING id`
  );
  const auctionId = rows[0].id;
  const users = await pool.query(
    `INSERT INTO users (name, email, password_hash)
     SELECT 'Bidder ' || n, 'b' || n || '-' || $2 || '@scenario.test', 'x' FROM generate_series(1, $1::int) n
     RETURNING id, name`,
    [count, auctionId]
  );
  const bidders = users.rows
    .map(({ id, name }) => ({ id, number: Number(name.slice(7)) }))
    .sort((a, b) => a.number - b.number);
  await pool.query(
    `INSERT INTO participants (auction_id, user_id, bidder_number)
     SELECT $1, id, number FROM json_to_recordset($2) AS b(id uuid, number int)`,
    [auctionId, JSON.stringify(bidders)]
  );
  return { auctionId, bidders };
}

// Change the real configuration. Fails when the text is not there any more.
function replace(text, from, to) {
  if (!text.includes(from)) throw new Error(`nginx/bidhub.conf has changed: "${from}" was not found.`);
  return text.replaceAll(from, to);
}

export async function startSystem({ bidders: count, nginxConnections, serverMemoryMb, smallLogDisk }) {
  if (!nginxBin) throw new Error("Nginx was not found. Set NGINX_BIN to its path.");

  const cleanups = [];
  async function stop() {
    // One that fails must not leave the others running.
    for (const cleanup of cleanups.splice(0).reverse()) {
      try { await cleanup(); } catch (error) { console.error("  Could not clean up:", error.message); }
    }
  }

  try {
    const postgres = await startPostgres();
    cleanups.push(postgres.stop);
    const { auctionId, bidders } = await createAuction(postgres.pool, count);

    const folder = mkdtempSync(join(tmpdir(), "bidhub-nginx-"));
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
    for (const name of ["temp", "run", "logs", "record"]) mkdirSync(join(folder, name));
    if (smallLogDisk) cleanups.push(mountSmallDisk(join(folder, "logs")));

    const [front, ...ports] = await Promise.all([freePort(), freePort(), freePort()]);
    let conf = readFileSync(NGINX_CONF, "utf8");
    conf = replace(conf, "127.0.0.1:3001", `127.0.0.1:${ports[0]}`);
    conf = replace(conf, "127.0.0.1:3002", `127.0.0.1:${ports[1]}`);
    conf = replace(conf, "127.0.0.1:8080", `127.0.0.1:${front}`);
    if (nginxConnections) conf = replace(conf, "worker_connections 20480;", `worker_connections ${nginxConnections};`);
    // The referee's record: every bid that Nginx received, and how it went.
    conf = replace(conf, "  log_format check escape=json",
      `  log_format referee escape=json '{"at":"$arrived_at","status":"$status","tries":"$upstream_status","token":"$cookie_token","body":"$request_body"}';
  log_format check escape=json`);
    conf = replace(conf, "      access_log logs/unanswered.log unanswered if=$unanswered;",
      `      access_log logs/unanswered.log unanswered if=$unanswered;
      access_log record/all.log referee buffer=64k flush=200ms;`);
    writeFileSync(join(folder, "bidhub.conf"), conf);
    writeFileSync(join(folder, "run/start-id.conf"), `map "" $start_id { default "${randomUUID()}"; }\n`);

    const start = (command, args, options = {}) => {
      const child = spawn(command, args, { stdio: "ignore", ...options });
      cleanups.push(async () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill("SIGCONT"); // a frozen process cannot stop
        child.kill("SIGTERM");
        await Promise.race([exited, sleep(2_000).then(() => child.kill("SIGKILL"))]);
      });
      return child;
    };

    const url = `http://127.0.0.1:${front}`;
    const nginx = start(nginxBin, ["-e", "stderr", "-p", folder + "/", "-c", "bidhub.conf", "-g", "daemon off;"]);
    const { config } = postgres;
    const startServer = (port) =>
      start(process.execPath, [
        ...(serverMemoryMb ? [`--max-old-space-size=${serverMemoryMb}`] : []),
        "--import", "tsx", "src/server.ts",
      ], {
        cwd: SERVER,
        env: {
          ...process.env, PORT: port, HOST: "127.0.0.1", CLIENT_ORIGIN: url, JWT_SECRET: SECRET,
          DB_HOST: config.host, DB_PORT: config.port, DB_NAME: config.database, DB_USER: config.user, DB_PASSWORD: "x",
          ARRIVAL_CLOCK: "nginx", NGINX_URL: url, UNANSWERED_LOG: join(folder, "logs/unanswered.log"),
        },
      });
    const servers = ports.map(startServer);

    for (const port of ports) {
      let ready = false;
      for (let i = 0; i < 150 && !ready; i++) {
        ready = (await fetch(`http://127.0.0.1:${port}/health`).catch(() => null))?.ok ?? false;
        if (!ready) await sleep(100);
      }
      if (!ready) throw new Error(`The server on port ${port} did not start.`);
    }

    const nginxWorkers = () =>
      execFileSync("pgrep", ["-P", String(nginx.pid)], { encoding: "utf8" }).trim().split("\n").map(Number);

    return {
      url, ports, postgres, auctionId, bidders, servers, folder, stop, nginxWorkers,
      token: (bidder) => jwt.sign({ userId: bidder.id, role: "BIDDER" }, SECRET),
      restartServer: (i) => { servers[i] = startServer(ports[i]); },
      // Both servers read the new end within a second.
      async endIn(ms) {
        const { rows } = await postgres.pool.query(
          "UPDATE auctions SET end_time = clock_timestamp() + $1 * interval '1 ms' RETURNING end_time", [ms]);
        return rows[0].end_time.getTime();
      },
      // Every bid that Nginx received, and who sent it.
      record() {
        const byId = new Map(bidders.map((b) => [b.id, b]));
        return readFileSync(join(folder, "record/all.log"), "utf8").split("\n").filter(Boolean).map((text) => {
          const line = JSON.parse(text);
          const { bidId, amount } = JSON.parse(line.body);
          return {
            bidId, amount, at: Number(line.at.replace(".", "")), status: Number(line.status),
            tries: line.tries, bidder: byId.get(jwt.decode(line.token).userId),
          };
        });
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

// A 4 MB disk in memory, so that "the disk is full" never means the real one.
function mountSmallDisk(folder) {
  if (process.platform !== "darwin") throw new Error("This scenario only works on a Mac.");
  const run = (program, args) => execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const disk = run("hdiutil", ["attach", "-nomount", "ram://8192"]).trim();
  const detach = () => {
    try { run("umount", ["-f", folder]); } catch { /* not mounted */ }
    run("hdiutil", ["detach", disk]);
  };
  try {
    run("newfs_hfs", [disk]);
    run("mount", ["-t", "hfs", disk, folder]);
  } catch (error) {
    detach();
    throw error;
  }
  return detach;
}

// The rule once more, without any code of the servers: highest amount, then the
// earliest arrival, then the lowest bidder number.
export function findWinner(bids, startTime, endTime) {
  return bids
    .filter((bid) => bid.at >= startTime && bid.at < endTime)
    // Refused for a reason of the bidder's own. After a failed try it still counts.
    .filter((bid) => bid.status < 400 || bid.status >= 500 || bid.tries?.includes(","))
    .sort((a, b) => b.amount - a.amount || a.at - b.at || a.bidder.number - b.bidder.number)[0] ?? null;
}
