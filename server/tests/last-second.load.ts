// The busiest moment: 500 users send 2,000 bids in the last second, through
// Nginx to two servers. Run it with `npm run test:load`. It uses its own
// database, and needs Nginx. It is not part of `npm test`.
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import jwt from "jsonwebtoken";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";
import { hasNginx, startTestNginx } from "./helpers/test-nginx.js";
import { JWT_SECRET, startTestServer } from "./helpers/test-server.js";

const USERS = 500;
const BIDS = 2_000;
const BEFORE_END_MS = 1_000;
const AFTER_END_MS = 100; // a few bids come too late on purpose

interface Reply {
  paise: number;
  code: number; // 0 when no reply came
  status?: string;
  reason?: string;
  ms: number;
}

let db: TestDatabase;

before(async () => {
  if (!hasNginx) throw new Error("The load test needs Nginx. See the README.");

  db = await startTestDatabase();
  await setupDatabase(db.pool);
  await db.pool.query(
    `INSERT INTO users (name, email, password_hash)
     SELECT 'Load ' || n, 'load' || n || '@bidhub.test', 'no login'
     FROM generate_series(1, $1) AS n`,
    [USERS]
  );
});

after(async () => {
  await db?.stop();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function lastSecond({ killOne = false } = {}) {
  await db.pool.query("DELETE FROM bids");
  await db.pool.query("DELETE FROM servers");
  const { rows: auctions } = await db.pool.query(
    `UPDATE auctions SET status = 'UPCOMING', highest_bid = NULL, bid_count = 0,
       leading_bidder_id = NULL, winner_id = NULL, start_time = now(),
       end_time = now() + interval '12 seconds'
     RETURNING end_time`
  );
  const endTime = auctions[0].end_time.getTime();
  const { rows: users } = await db.pool.query(
    "SELECT id FROM users WHERE email LIKE 'load%' ORDER BY email"
  );
  const cookies = users.map(
    ({ id }) => `token=${jwt.sign({ userId: id, role: "BIDDER" }, JWT_SECRET)}`
  );
  const servers = await Promise.all(
    [1, 2].map(() => startTestServer(db, { ARRIVAL_CLOCK: "nginx" }))
  );
  const nginx = await startTestNginx(servers);
  // Every user already has a connection open, as a browser would.
  const agent = new http.Agent({ keepAlive: true, maxSockets: USERS });

  function send(path: string, cookie: string, body?: object) {
    return new Promise<{ code: number; data?: any }>((resolve) => {
      const request = http.request(
        nginx.url + path,
        {
          agent,
          method: body ? "POST" : "GET",
          headers: { "Content-Type": "application/json", cookie },
        },
        (response) => {
          let text = "";
          response.on("data", (data) => (text += data));
          response.on("error", () => resolve({ code: 0 }));
          response.on("end", () => {
            const isJson = response.headers["content-type"]?.includes("json");
            resolve({
              code: response.statusCode!,
              data: isJson ? JSON.parse(text) : undefined,
            });
          });
        }
      );
      request.on("error", () => resolve({ code: 0 }));
      request.end(body && JSON.stringify(body));
    });
  }

  try {
    await Promise.all(cookies.map((cookie) => send("/api/auction", cookie)));
    await wait(endTime - BEFORE_END_MS - Date.now());

    // Prices rise towards the end, with some luck, as in a real auction.
    const replies = Promise.all(
      Array.from({ length: BIDS }, async (_, i): Promise<Reply> => {
        const moment = (i / BIDS) * (BEFORE_END_MS + AFTER_END_MS);
        const paise = 20_000 + i * 100 + Math.floor(Math.random() * 40_000);
        await wait(moment);
        const sentAt = performance.now();
        const { code, data } = await send("/api/bids", cookies[i % USERS], {
          amount: paise,
          confirmSelfOutbid: true,
        });

        return {
          paise,
          code,
          status: data?.status,
          reason: data?.reason,
          ms: performance.now() - sentAt,
        };
      })
    );

    if (killOne) {
      await wait(BEFORE_END_MS / 2);
      await servers[1].kill();
    }

    const result = await replies;
    const closing = () =>
      db.pool.query(
        `SELECT status, highest_bid::int AS paise, winner_id, leading_bidder_id,
           bid_count::int AS bids
         FROM auctions`
      );
    let auction = (await closing()).rows[0];
    for (let i = 0; i < 400 && auction.status !== "CLOSED"; i++) {
      await wait(50);
      auction = (await closing()).rows[0];
    }

    const { rows: history } = await db.pool.query(
      `SELECT bid_number::int AS number, amount::int AS paise, user_id,
         received_at < $1 AS on_time
       FROM bids ORDER BY bid_number`,
      [new Date(endTime)]
    );
    const serverErrors = servers.flatMap((server) =>
      server.output().split("\n").filter((line) => /error/i.test(line))
    );

    return { result, auction, history, serverErrors };
  } finally {
    agent.destroy();
    await nginx.stop();
    await Promise.all(servers.map((server) => server.stop()));
  }
}

type Run = Awaited<ReturnType<typeof lastSecond>>;

function report(name: string, { result, auction, serverErrors }: Run) {
  const counts: Record<string, number> = {};
  for (const { code, status, reason } of result) {
    const key = code === 200 ? (reason ?? status!) : `HTTP ${code || "none"}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const times = result.map(({ ms }) => ms).sort((a, b) => a - b);
  const at = (part: number) => Math.round(times[Math.ceil(times.length * part) - 1]);

  console.log(name, counts);
  console.log(
    `  winner ₹${auction.paise / 100}, half answered within ${at(0.5)} ms, ` +
      `99% within ${at(0.99)} ms, all within ${at(1)} ms`
  );
  if (serverErrors.length > 0) {
    console.log("  server errors:", serverErrors.length, serverErrors.slice(0, 3));
  }
}

function check({ result, auction, history }: Run) {
  assert.equal(auction.status, "CLOSED");
  assert.equal(auction.winner_id, history.at(-1).user_id);
  assert.equal(auction.paise, history.at(-1).paise);
  assert.equal(auction.bids, history.length);

  history.forEach((bid, i) => {
    assert.equal(bid.number, i + 1, "no gap in the history");
    assert.ok(bid.on_time, "only on-time bids are saved");
    if (i > 0) assert.ok(bid.paise > history[i - 1].paise, "every bid is higher");
  });

  // "Accepted" always means saved.
  const saved = new Set(history.map(({ paise }) => paise));
  const accepted = result.filter(({ status }) => status === "ACCEPTED");
  assert.ok(accepted.every(({ paise }) => saved.has(paise)));

  // No bid that got an answer and was on time is higher than the winner.
  const onTime = result.filter(
    ({ code, reason }) => code === 200 && reason !== "TOO_LATE"
  );
  assert.ok(onTime.length > BIDS / 4);
  assert.equal(Math.max(auction.paise, ...onTime.map(({ paise }) => paise)), auction.paise);
  assert.ok(!result.some(({ reason }) => reason === "AUCTION_CLOSED"));

  return accepted.length;
}

test("2,000 bids in the last second", async () => {
  const run = await lastSecond();
  report("Two servers:", run);

  assert.equal(check(run), run.history.length);
  assert.ok(run.result.every(({ code }) => code === 200), "every bid is answered");
  assert.equal(run.serverErrors.length, 0);
});

test("2,000 bids while one server is killed", async () => {
  const run = await lastSecond({ killOne: true });
  report("One server killed:", run);

  check(run);
  const lost = run.result.filter(({ code }) => code !== 200).length;
  assert.ok(lost < BIDS / 10, `${lost} bids got no answer`);
});
