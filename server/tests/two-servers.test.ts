import assert from "node:assert/strict";
import { after, before, beforeEach, test, type TestContext } from "node:test";
import { io } from "socket.io-client";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";
import { startTestServer, type TestServer } from "./helpers/test-server.js";

const AUCTIONEER = "auctioneer@bidhub.test";
const BIDDERS = [1, 2, 3, 4].map((n) => `bidder${n}@bidhub.test`);

let db: TestDatabase;

before(async () => {
  db = await startTestDatabase();
  await setupDatabase(db.pool);
});

after(async () => {
  await db?.stop();
});

beforeEach(async () => {
  await db.pool.query("DELETE FROM bids");
  await db.pool.query("DELETE FROM servers");
});

async function startTwoServers(
  t: TestContext,
  { startsIn = -60_000, endsIn = 600_000 } = {}
) {
  // The servers read these times once, when they start.
  await db.pool.query(
    `UPDATE auctions SET status = 'UPCOMING', highest_bid = NULL, bid_count = 0,
       leading_bidder_id = NULL, winner_id = NULL,
       start_time = now() + $1 * interval '1 millisecond',
       end_time = now() + $2 * interval '1 millisecond'`,
    [startsIn, endsIn]
  );
  const servers = await Promise.all([startTestServer(db), startTestServer(db)]);

  t.after(() =>
    Promise.all(
      servers.map(async (server) => {
        server.resume();
        await server.stop();
      })
    )
  );

  return servers;
}

async function placeBid(server: TestServer, cookie: string, rupees: number) {
  const response = await fetch(`${server.url}/bids`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify({ amount: rupees * 100, confirmSelfOutbid: true }),
  });

  return response.json() as Promise<{ status: string; reason?: string }>;
}

async function watch(t: TestContext, server: TestServer, cookie: string) {
  const heard: string[] = [];
  const closed: { winner: { name: string } | null; finalPrice: number }[] = [];
  const socket = io(server.url, {
    transports: ["websocket"],
    extraHeaders: { cookie },
    reconnection: false,
  });

  t.after(() => void socket.disconnect());
  socket.on("auction:status", (news) => heard.push(news.status));
  socket.on("auction:closed", (news) => {
    heard.push("CLOSED");
    closed.push(news);
  });
  await new Promise<void>((resolve) => socket.on("connect", () => resolve()));

  return { heard, closed };
}

async function readAuction() {
  const { rows } = await db.pool.query(
    `SELECT a.status, a.highest_bid::int / 100 AS rupees, u.email AS winner,
       extract(epoch FROM clock_timestamp() - a.end_time)::float AS since_end
     FROM auctions a LEFT JOIN users u ON u.id = a.winner_id`
  );

  return rows[0];
}

async function waitUntil(
  condition: () => boolean | Promise<boolean>,
  seconds = 20
) {
  for (let i = 0; i < seconds * 40; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  assert.fail("The expected state was never reached.");
}

const waitUntilClosed = () =>
  waitUntil(async () => (await readAuction()).status === "CLOSED");

const loginAll = (server: TestServer) =>
  Promise.all(BIDDERS.map((email) => server.login(email)));

test("a whole auction on two servers: both tell their viewers everything once", async (t) => {
  const [a, b] = await startTwoServers(t, { startsIn: 4_000, endsIn: 8_000 });
  const cookies = await loginAll(a);
  const viewers = [await watch(t, a, cookies[0]), await watch(t, b, cookies[1])];

  await waitUntil(() => viewers.every(({ heard }) => heard.includes("LIVE")));

  // Forty bids, alternating between the servers.
  const replies = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      placeBid(i % 2 ? b : a, cookies[i % 4], 100 + ((i * 7) % 40))
    )
  );

  await waitUntil(() => viewers.every(({ closed }) => closed.length > 0));
  await new Promise((resolve) => setTimeout(resolve, 2_500)); // any repeats?

  const { rows: bids } = await db.pool.query(
    "SELECT bid_number::int AS number, amount::int AS amount FROM bids ORDER BY 1"
  );
  bids.forEach((bid, i) => {
    assert.equal(bid.number, i + 1);
    if (i > 0) assert.ok(bid.amount > bids[i - 1].amount);
  });
  assert.equal(replies.filter((r) => r.status === "ACCEPTED").length, bids.length);

  // ₹139 was bid 17 of 40: 17 * 7 % 40 = 39, by the second bidder.
  const auction = await readAuction();
  assert.equal(auction.rupees, 139);
  assert.equal(auction.winner, BIDDERS[1]);

  for (const { heard, closed } of viewers) {
    assert.deepEqual(heard, ["LIVE", "FINALIZING", "CLOSED"]);
    assert.deepEqual(closed[0].winner?.name, "Bidder Two");
    assert.equal(closed[0].finalPrice, 13_900);
  }
});

test("the auction waits for a server that still holds on-time bids", async (t) => {
  const [a, b] = await startTwoServers(t, { endsIn: 7_000 });
  const cookies = await loginAll(a);

  // The row is locked until after the end. B sends 10 bids to PostgreSQL, and
  // the highest bid waits in B's own list, where PostgreSQL cannot see it.
  const lock = await db.pool.connect();
  await lock.query("BEGIN");
  await lock.query("SELECT 1 FROM auctions FOR UPDATE");
  const waiting = Array.from({ length: 10 }, (_, i) =>
    placeBid(b, cookies[i % 2], 500 + i)
  );
  await waitUntil(async () => {
    const { rows } = await db.pool.query(
      `SELECT count(*)::int AS count FROM pg_stat_activity
       WHERE wait_event_type = 'Lock' AND query LIKE '%INSERT INTO bids%'`
    );
    return rows[0].count === 10;
  });
  const highest = placeBid(b, cookies[2], 900);
  await waitUntil(async () => (await readAuction()).since_end > 4.5);
  await lock.query("COMMIT");
  lock.release();

  assert.equal((await highest).status, "ACCEPTED");
  await Promise.all(waiting);
  await waitUntilClosed();
  const auction = await readAuction();
  assert.equal(auction.rupees, 900);
  assert.equal(auction.winner, BIDDERS[2]);
});

test("a server that does not answer is waited for, and not forever", async (t) => {
  const [a, b] = await startTwoServers(t, { endsIn: 7_000 });
  const [alice] = await loginAll(a);
  await placeBid(a, alice, 500);
  await waitUntil(async () => (await readAuction()).since_end > 0);

  b.freeze();
  await waitUntilClosed();

  // 3 seconds would mean that nobody waited for B.
  const { since_end } = await readAuction();
  assert.ok(since_end > 4 && since_end < 8, `closed after ${since_end} s`);
});

test("after a crash the other server takes over and closes the auction", async (t) => {
  const [a, b] = await startTwoServers(t, { endsIn: 8_000 });
  const cookies = await loginAll(a);
  const rush = Array.from({ length: 30 }, (_, i) =>
    placeBid(i % 2 ? b : a, cookies[i % 4], 200 + i).catch(() => null)
  );
  await b.kill();
  const replies = await Promise.all(rush);

  assert.equal((await placeBid(a, cookies[2], 900)).status, "ACCEPTED");
  await waitUntilClosed();

  const { rows } = await db.pool.query("SELECT count(*)::int AS count FROM bids");
  const told = replies.filter((reply) => reply?.status === "ACCEPTED").length + 1;
  assert.ok(rows[0].count >= told, "every accepted bid is saved");
  assert.equal((await readAuction()).winner, BIDDERS[2]);
});

test("a database outage at the end does not lose bids or close too early", async (t) => {
  const [a, b] = await startTwoServers(t, { endsIn: 7_000 });
  const cookies = await loginAll(a);
  const viewer = await watch(t, b, cookies[3]);
  await placeBid(a, cookies[0], 500);
  await waitUntil(async () => (await readAuction()).since_end > -1);

  const outage = db.restart(3_000);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const replies = Promise.all([
    placeBid(a, cookies[1], 800),
    placeBid(b, cookies[2], 900),
  ]);
  await outage;

  assert.equal((await replies)[1].status, "ACCEPTED");
  await waitUntilClosed();
  const auction = await readAuction();
  assert.equal(auction.rupees, 900);
  assert.equal(auction.winner, BIDDERS[2]);
  await waitUntil(() => viewer.closed.length === 1);
  assert.equal(viewer.closed[0].finalPrice, 90_000);
});

test("the first server back after an outage waits for the other one", async (t) => {
  const [a, b] = await startTwoServers(t, { endsIn: 7_000 });
  const cookies = await loginAll(a);
  await placeBid(a, cookies[0], 500);
  await waitUntil(async () => (await readAuction()).since_end > -1);

  // The outage is long enough for B to look dead. B holds the highest bid and
  // comes back 2 seconds later than A.
  const outage = db.restart(5_500);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const highest = placeBid(b, cookies[1], 900);
  await new Promise((resolve) => setTimeout(resolve, 4_500));
  b.freeze();
  await outage;
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  b.resume();

  assert.equal((await highest).status, "ACCEPTED");
  await waitUntilClosed();
  assert.equal((await readAuction()).winner, BIDDERS[1]);
});

test("ending early on one server is heard on the other", async (t) => {
  const [a, b] = await startTwoServers(t);
  const [alice, bob] = await loginAll(a);
  const viewer = await watch(t, b, bob);
  await placeBid(b, alice, 500);
  const { rows } = await db.pool.query("SELECT id FROM auctions");
  const end = () =>
    a.login(AUCTIONEER).then((cookie) =>
      fetch(`${a.url}/auction/${rows[0].id}/end`, {
        method: "POST",
        headers: { cookie },
      })
    );
  await waitUntil(async () => (await readAuction()).status === "LIVE");

  assert.equal((await end()).status, 202);
  assert.equal((await end()).status, 409);
  await waitUntil(() => viewer.heard.includes("FINALIZING"));
  assert.equal((await placeBid(b, bob, 900)).reason, "TOO_LATE");
  await waitUntil(() => viewer.closed.length === 1);
  assert.equal(viewer.closed[0].winner?.name, "Bidder One");
});
