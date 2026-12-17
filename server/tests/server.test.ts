import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";
import { startTestServer, type TestServer } from "./helpers/test-server.js";

const ALICE = "bidder1@bidhub.test";
const BOB = "bidder2@bidhub.test";
const AUCTIONEER = "auctioneer@bidhub.test";

let db: TestDatabase;

before(async () => {
  db = await startTestDatabase();
  await setupDatabase(db.pool);
});

after(async () => {
  await db?.stop();
});

// Put the one auction back to its start. It ends after the given time.
async function resetAuction(endsInMs: number) {
  await db.pool.query("DELETE FROM bids");
  await db.pool.query(
    `UPDATE auctions SET status = 'UPCOMING', start_time = now() - interval '1 minute',
       end_time = now() + $1 * interval '1 millisecond', highest_bid = NULL,
       leading_bidder_id = NULL, winner_id = NULL, bid_count = 0`,
    [endsInMs]
  );
}

beforeEach(() => resetAuction(600_000));

async function post(
  server: TestServer,
  path: string,
  cookie: string | null,
  body: unknown = {},
  headers: Record<string, string> = {}
) {
  const response = await fetch(server.url + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });

  return { code: response.status, body: await response.json() };
}

async function getAuction(server: TestServer) {
  const response = await fetch(`${server.url}/auction`);
  return (await response.json()).auction;
}

async function waitForStatus(server: TestServer, status: string) {
  for (let i = 0; i < 150; i++) {
    const auction = await getAuction(server);
    if (auction.status === status) return auction;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  assert.fail(`The auction never became ${status}.`);
}

test("two people bid, and each reply is the final result", async () => {
  const server = await startTestServer(db);

  try {
    const alice = await server.login(ALICE);
    const bob = await server.login(BOB);

    const first = await post(server, "/bids", alice, { amount: 50_000 });
    const low = await post(server, "/bids", bob, { amount: 50_000 });
    const higher = await post(server, "/bids", bob, { amount: 60_000 });

    assert.equal(first.code, 200);
    assert.equal(first.body.status, "ACCEPTED");
    assert.equal(low.code, 200);
    assert.equal(low.body.reason, "BID_TOO_LOW");
    assert.equal(low.body.minimumNextBid, 50_100);
    assert.equal(higher.body.status, "ACCEPTED");

    const auction = await getAuction(server);
    assert.equal(auction.currentPrice, 60_000);
    assert.equal(auction.minimumNextBid, 60_100);
    assert.equal(auction.leadingBidder.name, "Bidder Two");
    assert.deepEqual(
      auction.bidHistory.map((bid: Record<string, any>) => [
        bid.bidNumber,
        bid.bidder.name,
        bid.amount,
      ]),
      [
        [2, "Bidder Two", 60_000],
        [1, "Bidder One", 50_000],
      ]
    );

    assert.equal((await post(server, "/bids", null, { amount: 70_000 })).code, 401);
    assert.equal((await post(server, "/bids", alice, { amount: "700" })).code, 400);
    assert.equal((await post(server, "/bids", alice, { amount: -1 })).code, 400);
  } finally {
    await server.stop();
  }
});

test("a late bid is stopped before the login, and the winner is saved", async () => {
  await resetAuction(2_500);
  const server = await startTestServer(db);

  try {
    const alice = await server.login(ALICE);
    const bid = await post(server, "/bids", alice, { amount: 50_000 });
    assert.equal(bid.body.status, "ACCEPTED");

    await waitForStatus(server, "FINALIZING");
    const late = await post(server, "/bids", null, { amount: 90_000 });
    assert.deepEqual(late, {
      code: 200,
      body: { status: "REJECTED", reason: "TOO_LATE" },
    });

    await waitForStatus(server, "CLOSED");
    const { rows } = await db.pool.query(
      `SELECT highest_bid::int AS price, winner_id = leading_bidder_id AS leader_won,
         now() - end_time >= interval '3 seconds' AS waited
       FROM auctions`
    );
    assert.deepEqual(rows, [{ price: 50_000, leader_won: true, waited: true }]);
  } finally {
    await server.stop();
  }
});

test("with the Nginx clock, a bid stamped before the end still counts after it", async () => {
  await resetAuction(1_500);
  const server = await startTestServer(db, { ARRIVAL_CLOCK: "nginx" });

  try {
    const alice = await server.login(ALICE);
    const { rows } = await db.pool.query("SELECT end_time FROM auctions");
    const end = rows[0].end_time.getTime();
    const stamp = (time: number) => ({ "X-Received-At": (time / 1000).toFixed(3) });

    await waitForStatus(server, "FINALIZING");
    const onTime = await post(server, "/bids", alice, { amount: 50_000 }, stamp(end - 1));
    const late = await post(server, "/bids", alice, { amount: 60_000 }, stamp(end + 1));
    const noStamp = await post(server, "/bids", alice, { amount: 70_000 });

    assert.equal(onTime.body.status, "ACCEPTED");
    assert.equal(late.body.reason, "TOO_LATE");
    assert.equal(noStamp.code, 500);

    const auction = await waitForStatus(server, "CLOSED");
    assert.equal(auction.currentPrice, 50_000);
  } finally {
    await server.stop();
  }
});

test("only the auctioneer can end the auction early, and then bids are refused", async () => {
  const server = await startTestServer(db);

  try {
    const alice = await server.login(ALICE);
    const auctioneer = await server.login(AUCTIONEER);
    const { id } = await waitForStatus(server, "LIVE");
    await post(server, "/bids", alice, { amount: 50_000 });

    assert.equal((await post(server, `/auction/${id}/end`, alice)).code, 403);
    assert.equal((await post(server, `/auction/${id}/end`, auctioneer)).code, 202);

    // The door still knows the original end, so PostgreSQL refuses this one.
    const late = await post(server, "/bids", await server.login(BOB), { amount: 60_000 });
    assert.equal(late.body.reason, "TOO_LATE");

    const auction = await waitForStatus(server, "CLOSED");
    assert.equal(auction.currentPrice, 50_000);
    assert.equal(auction.leadingBidder.name, "Bidder One");
  } finally {
    await server.stop();
  }
});

test("an empty database or one with the old tables gives a clear message", async () => {
  const old = await startTestDatabase();

  try {
    await assert.rejects(startTestServer(old), /npm run db:setup/);

    // The part of the version 1 table that the server reads first.
    await old.pool.query(
      `CREATE TABLE users (id UUID PRIMARY KEY, name TEXT);
       CREATE TABLE auctions (
         id UUID PRIMARY KEY, title TEXT, description TEXT, image_url TEXT,
         starting_price BIGINT, minimum_increment BIGINT, start_time TIMESTAMPTZ,
         end_time TIMESTAMPTZ, highest_bid BIGINT, leading_bidder_id UUID,
         status TEXT, version BIGINT
       )`
    );
    await assert.rejects(startTestServer(old), /npm run db:setup/);
  } finally {
    await old.stop();
  }
});
