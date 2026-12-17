import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import type { Pool } from "pg";
import { createPool } from "../src/infrastructure/database/create-pool.js";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { isTemporaryDatabaseError } from "../src/infrastructure/database/temporary-error.js";
import {
  createBidService,
  type BidServiceOptions,
  type NewBid,
} from "../src/modules/bids/bid.service.js";
import { createAuction, createBidders } from "./helpers/auctions.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";

const APPLICATION = "bid-service-test";

let db: TestDatabase;
let pool: Pool;
let bidders: string[];

before(async () => {
  db = await startTestDatabase();
  await setupDatabase(db.pool);
  bidders = await createBidders(db.pool, 10);
  pool = createPool("bid", {
    ...db.config,
    max: 10,
    application_name: APPLICATION,
  });
});

after(async () => {
  await pool?.end();
  await db?.stop();
});

function bid(bidder: number, rupees: number, receivedAt = new Date()): NewBid {
  return {
    userId: bidders[bidder],
    amount: rupees * 100,
    receivedAt,
    confirmSelfOutbid: false,
  };
}

async function createService(
  options: Partial<BidServiceOptions> & { endsIn?: number } = {}
) {
  const auction = await createAuction(db.pool, { endsIn: options.endsIn });
  const logged: Record<string, unknown>[] = [];
  const service = createBidService({
    pool,
    auction,
    retryDelayMs: 20,
    log: (entry) => logged.push(entry),
    ...options,
  });

  return { auction, logged, service };
}

// Hold the auction's row, so bids have to wait until release() is called.
// It is also released when the test ends, so a failed test cannot hang.
async function lockAuction(t: TestContext, auctionId: string) {
  const client = await db.pool.connect();
  await client.query("BEGIN");
  await client.query("SELECT 1 FROM auctions WHERE id = $1 FOR UPDATE", [auctionId]);

  let released = false;
  async function release() {
    if (released) return;
    released = true;
    await client.query("COMMIT");
    client.release();
  }

  t.after(release);
  return release;
}

async function waitFor(condition: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 300; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.fail("The expected state was never reached.");
}

async function countWaitingForLock() {
  const { rows } = await db.pool.query(
    `SELECT count(*)::int AS count FROM pg_stat_activity
     WHERE application_name = $1 AND wait_event_type = 'Lock'`,
    [APPLICATION]
  );

  return rows[0].count as number;
}

function savedAmounts(auctionId: string) {
  return db.pool
    .query(
      "SELECT amount::int / 100 AS rupees FROM bids WHERE auction_id = $1 ORDER BY bid_number",
      [auctionId]
    )
    .then((result) => result.rows.map((row) => row.rupees));
}

test("replies with the final result and logs only bids that were not accepted", async () => {
  const { auction, logged, service } = await createService();
  const late = bid(1, 500);

  const accepted = await service.placeBid(bid(0, 600));
  const rejected = await service.placeBid(late);

  assert.equal(accepted.status, "ACCEPTED");
  assert.equal(rejected.status === "REJECTED" && rejected.reason, "BID_TOO_LOW");
  assert.equal(service.unansweredCount(), 0);
  assert.deepEqual(logged, [
    {
      event: "bid_not_accepted",
      result: "BID_TOO_LOW",
      auctionId: auction.id,
      userId: late.userId,
      amount: 50_000,
      receivedAt: late.receivedAt.toISOString(),
    },
  ]);
});

test("early and late bids are stopped without asking the database", async () => {
  const noDatabase = {
    options: { max: 10 },
    query: () => assert.fail("The database was asked."),
  } as unknown as Pool;
  const { auction, service } = await createService({ pool: noDatabase });
  const at = (time: Date, offset: number) => new Date(time.getTime() + offset);

  const early = await service.placeBid(bid(0, 500, at(auction.startTime, -1)));
  const late = await service.placeBid(bid(0, 500, auction.endTime));

  assert.equal(early.status === "REJECTED" && early.reason, "TOO_EARLY");
  assert.equal(late.status === "REJECTED" && late.reason, "TOO_LATE");
});

test("a bid that arrived on time is judged even after the end", async (t) => {
  const { auction, service } = await createService({ endsIn: 300 });
  const release = await lockAuction(t, auction.id);

  const reply = service.placeBid(bid(0, 500));
  await waitFor(() => Date.now() > auction.endTime.getTime() + 50);
  assert.equal(service.unansweredCount(), 1);
  await release();

  assert.equal((await reply).status, "ACCEPTED");
});

test("when the list is full the lowest bid leaves and the highest still wins", async (t) => {
  const { auction, service } = await createService({ maxJudging: 1, maxWaiting: 3 });
  const release = await lockAuction(t, auction.id);

  const first = service.placeBid(bid(0, 400)); // being judged
  const a = service.placeBid(bid(1, 500));
  const b = service.placeBid(bid(2, 700));
  const c = service.placeBid(bid(3, 600));
  const d = service.placeBid(bid(4, 900)); // takes the place of ₹500
  const e = service.placeBid(bid(5, 550)); // lower than all three
  const f = service.placeBid(bid(6, 600)); // same as the lowest, but later

  // These three are answered while the others are still waiting.
  for (const [reply, amount] of [[a, 50_000], [e, 55_000], [f, 60_000]] as const) {
    assert.deepEqual(await reply, {
      status: "REJECTED",
      reason: "HIGHER_BID_WAITING",
      amount,
    });
  }
  assert.equal(service.unansweredCount(), 4);

  await release();

  const last = await c;
  assert.equal((await first).status, "ACCEPTED");
  assert.equal((await b).status, "ACCEPTED");
  assert.equal(last.status === "REJECTED" && last.reason, "BID_TOO_LOW");
  assert.equal((await d).status, "ACCEPTED");
  assert.deepEqual(await savedAmounts(auction.id), [400, 700, 900]);
  assert.equal(service.unansweredCount(), 0);
});

test("a flood through a tiny list still finds the highest bid", async () => {
  const { auction, service } = await createService({ maxJudging: 2, maxWaiting: 5 });
  const amounts = Array.from({ length: 300 }, (_, i) => 100 + ((i * 7919) % 1000));

  const replies = await Promise.all(
    amounts.map((rupees, i) => service.placeBid(bid(i % 10, rupees)))
  );

  assert.equal(replies.length, 300);
  assert.equal((await savedAmounts(auction.id)).at(-1), Math.max(...amounts));
  assert.equal(service.unansweredCount(), 0);
});

test("bids survive the database dropping their connections", async (t) => {
  const { auction, logged, service } = await createService({ endsIn: 400 });
  const release = await lockAuction(t, auction.id);

  const replies = [service.placeBid(bid(0, 500)), service.placeBid(bid(1, 600))];
  await waitFor(async () => (await countWaitingForLock()) === 2);

  await db.pool.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1",
    [APPLICATION]
  );
  await waitFor(() => Date.now() > auction.endTime.getTime());
  await release();
  await Promise.all(replies);

  assert.equal((await savedAmounts(auction.id)).at(-1), 600);
  assert.ok(logged.every((entry) => entry.result === "BID_TOO_LOW"));
});

test("a bid saved just before the connection broke is reported as accepted once", async () => {
  let calls = 0;
  const losesFirstReply = {
    options: { max: 10 },
    async query(...args: Parameters<Pool["query"]>) {
      const result = await pool.query(...args);
      calls += 1;
      if (calls === 1) throw new Error("Connection terminated unexpectedly");
      return result;
    },
  } as unknown as Pool;
  const { auction, logged, service } = await createService({ pool: losesFirstReply });

  const reply = await service.placeBid(bid(0, 500));

  assert.deepEqual(reply, {
    status: "ACCEPTED",
    amount: 50_000,
    highestBid: 50_000,
    minimumNextBid: 50_100,
    leadingBidderId: bidders[0],
    bidCount: 1,
  });
  assert.deepEqual(await savedAmounts(auction.id), [500]);
  assert.deepEqual(logged, []);
});

test("a bid is not confirmed when the database stays away", async (t) => {
  t.mock.method(console, "error", () => {});
  const unreachable = createPool("bid", { ...db.config, port: 1, max: 2 });
  const { logged, service } = await createService({
    pool: unreachable,
    retryForMs: 150,
  });
  const started = performance.now();

  const reply = await service.placeBid(bid(0, 500));

  assert.deepEqual(reply, { status: "NOT_CONFIRMED", amount: 50_000 });
  assert.ok(performance.now() - started >= 150, "it kept trying first");
  assert.equal(logged[0].result, "NOT_CONFIRMED");
  assert.equal(service.unansweredCount(), 0);
  await unreachable.end();
});

test("a permanent error is not retried and does not block the next bid", async (t) => {
  t.mock.method(console, "error", () => {});
  const { service } = await createService({ maxJudging: 1 });
  const unknownUser = {
    ...bid(0, 500),
    userId: "00000000-0000-4000-8000-000000000000",
  };
  const started = performance.now();

  assert.equal((await service.placeBid(unknownUser)).status, "NOT_CONFIRMED");
  assert.ok(performance.now() - started < 5_000);
  assert.equal((await service.placeBid(bid(0, 500))).status, "ACCEPTED");
});

test("knows which database errors can pass on their own", () => {
  const error = (message: string, code?: string) =>
    Object.assign(new Error(message), { code });

  for (const temporary of [
    error("", "ECONNREFUSED"),
    error("write EPIPE", "EPIPE"),
    error("terminating connection", "57P01"),
    error("too many clients", "53300"),
    error("Connection terminated unexpectedly"),
    error("timeout exceeded when trying to connect"),
    error("Query read timeout"),
  ]) {
    assert.equal(isTemporaryDatabaseError(temporary), true, temporary.message);
  }

  for (const permanent of [
    error("foreign key", "23503"),
    error("syntax", "42601"),
    error("Auction 1 does not exist."),
    new TypeError("x is not a function"),
  ]) {
    assert.equal(isTemporaryDatabaseError(permanent), false, permanent.message);
  }
});
