import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import type { Pool } from "pg";
import { createPool } from "../src/infrastructure/database/create-pool.js";
import { createControlConnection } from "../src/infrastructure/database/control-connection.js";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { isTemporaryDatabaseError } from "../src/infrastructure/database/temporary-error.js";
import { createAuctionState } from "../src/modules/auction/auction-state.js";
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
    state: createAuctionState(), // empty, so every bid goes to PostgreSQL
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

// A pool that counts the bids sent to PostgreSQL.
function countJudged() {
  const counter = { judged: 0 };
  const counting = {
    options: pool.options,
    query(config: { name?: string }, ...rest: never[]) {
      if (config.name === "judge-bid") counter.judged += 1;
      return pool.query(config as never, ...rest);
    },
  } as unknown as Pool;

  return { counter, counting };
}

// A copy that knows a price. Its bid count matches a new auction, so the first
// accepted bid counts as news.
function knownPrice(rupees: number) {
  const state = createAuctionState();

  state.replace({
    status: "LIVE",
    endTime: new Date(),
    bidCount: 0,
    highestBid: rupees * 100,
    minimumNextBid: rupees * 100 + 100,
    leadingBidder: { id: bidders[9], name: "Bidder 10" },
  });

  return state;
}

test("check 1: a losing bid is answered at once, even while every connection is busy", async (t) => {
  const { counter, counting } = countJudged();
  const { auction, logged, service } = await createService({
    pool: counting,
    state: knownPrice(500),
    maxJudging: 1,
  });
  const release = await lockAuction(t, auction.id);
  const busy = service.placeBid(bid(1, 900));

  const reply = await Promise.race([
    service.placeBid(bid(0, 500)),
    new Promise((resolve) => setTimeout(resolve, 1_000, "still waiting")),
  ]);

  assert.deepEqual(reply, {
    status: "REJECTED",
    reason: "BID_TOO_LOW",
    amount: 50_000,
    highestBid: 50_000,
    minimumNextBid: 50_100,
    leadingBidderId: bidders[9],
    bidCount: 0,
  });
  assert.equal(service.unansweredCount(), 1, "it took no place in the list");
  assert.equal(logged[0].result, "BID_TOO_LOW");

  await release();
  assert.equal((await busy).status, "ACCEPTED");
  assert.equal(counter.judged, 1);
});

test("check 2: a bid that lost while it was waiting is not sent to the database", async (t) => {
  const { counter, counting } = countJudged();
  const { auction, service } = await createService({
    pool: counting,
    state: knownPrice(100),
    maxJudging: 1,
  });
  const release = await lockAuction(t, auction.id);

  const high = service.placeBid(bid(0, 900)); // being judged
  const low = service.placeBid(bid(1, 600)); // fine when it arrived
  const higher = service.placeBid(bid(2, 950));
  await release();

  const lost = await low;
  assert.equal((await high).status, "ACCEPTED");
  assert.equal(lost.status === "REJECTED" && lost.reason, "BID_TOO_LOW");
  assert.equal((await higher).status, "ACCEPTED");
  assert.equal(counter.judged, 2);
});

test("a copy that is behind never accepts a bid", async () => {
  const { auction, service } = await createService({ state: knownPrice(100) });

  // Another server accepts ₹800, and the news has not arrived here.
  await db.pool.query(
    "UPDATE auctions SET highest_bid = 80000, bid_count = bid_count + 1 WHERE id = $1",
    [auction.id]
  );

  const reply = await service.placeBid(bid(1, 600));
  assert.equal(reply.status === "REJECTED" && reply.reason, "BID_TOO_LOW");
  assert.equal(reply.status === "REJECTED" && "highestBid" in reply && reply.highestBid, 80_000);
});

test("in a rush on two servers few bids reach the database and the highest wins", async (t) => {
  const auction = await createAuction(db.pool);
  const servers = await Promise.all(
    [0, 1].map(async () => {
      const state = createAuctionState();
      const control = createControlConnection({
        config: db.config,
        auctionId: auction.id,
        state,
      });
      const { counter, counting } = countJudged();

      await control.start();
      t.after(() => control.stop());

      return {
        counter,
        service: createBidService({ pool: counting, auction, state, log: () => {} }),
      };
    })
  );
  const amounts = Array.from({ length: 2_000 }, (_, i) => 100 + ((i * 7919) % 2_000));

  const replies = await Promise.all(
    amounts.map((rupees, i) =>
      servers[i % 2].service.placeBid({ ...bid(i % 10, rupees), confirmSelfOutbid: true })
    )
  );

  const judged = servers[0].counter.judged + servers[1].counter.judged;
  const saved = await savedAmounts(auction.id);
  const accepted = replies.filter((reply) => reply.status === "ACCEPTED");

  t.diagnostic(`${judged} of 2000 bids reached PostgreSQL`);
  assert.ok(judged < 400, `${judged} bids reached PostgreSQL`);
  assert.equal(saved.at(-1), Math.max(...amounts));
  assert.equal(saved.length, accepted.length);
  assert.ok(replies.every((reply) => reply.status !== "NOT_CONFIRMED"));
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
