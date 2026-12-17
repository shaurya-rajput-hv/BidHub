import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client, Pool } from "pg";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { judgeBid, type BidToJudge } from "../src/modules/bids/judge-bid.js";
import { createAuction, createBidders } from "./helpers/auctions.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";

let db: TestDatabase;
let alice: string;
let bob: string;

before(async () => {
  db = await startTestDatabase();
  await setupDatabase(db.pool);
  [alice, bob] = await createBidders(db.pool, 2);
});

after(async () => {
  await db?.stop();
});

function bid(
  auctionId: string,
  userId: string,
  amount: number,
  extra: Partial<BidToJudge> = {}
) {
  return judgeBid(db.pool, {
    auctionId,
    userId,
    amount,
    receivedAt: new Date(),
    confirmSelfOutbid: false,
    ...extra,
  });
}

function history(auctionId: string) {
  return db.pool
    .query(
      `SELECT bid_number::int AS number, user_id AS bidder, amount::int AS amount
       FROM bids WHERE auction_id = $1 ORDER BY bid_number`,
      [auctionId]
    )
    .then((result) => result.rows);
}

test("accepts a higher bid and rejects a lower one with the new minimum", async () => {
  const auction = await createAuction(db.pool);

  assert.deepEqual(await bid(auction.id, alice, 50_000), {
    status: "ACCEPTED",
    amount: 50_000,
    highestBid: 50_000,
    minimumNextBid: 50_100,
    leadingBidderId: alice,
    bidCount: 1,
  });
  assert.deepEqual(await bid(auction.id, bob, 50_099), {
    status: "REJECTED",
    reason: "BID_TOO_LOW",
    amount: 50_099,
    highestBid: 50_000,
    minimumNextBid: 50_100,
    leadingBidderId: alice,
    bidCount: 1,
  });
  assert.equal((await bid(auction.id, bob, 50_100)).status, "ACCEPTED");
  assert.deepEqual(await history(auction.id), [
    { number: 1, bidder: alice, amount: 50_000 },
    { number: 2, bidder: bob, amount: 50_100 },
  ]);
});

test("the first bid must reach the starting price", async () => {
  const auction = await createAuction(db.pool);
  const low = await bid(auction.id, alice, 9_999);

  assert.equal(low.status === "REJECTED" && low.reason, "BID_TOO_LOW");
  assert.equal(low.minimumNextBid, 10_000);
  assert.equal((await bid(auction.id, alice, 10_000)).status, "ACCEPTED");
});

test("the arrival time decides whether a bid is on time", async () => {
  // Still UPCOMING, as if the status change were late.
  const auction = await createAuction(db.pool, { status: "UPCOMING" });
  const at = (time: Date, offset: number) => ({
    receivedAt: new Date(time.getTime() + offset),
  });

  const early = await bid(auction.id, alice, 20_000, at(auction.startTime, -1));
  const atEnd = await bid(auction.id, alice, 20_000, at(auction.endTime, 0));

  assert.equal(early.status === "REJECTED" && early.reason, "TOO_EARLY");
  assert.equal(atEnd.status === "REJECTED" && atEnd.reason, "TOO_LATE");
  assert.equal(
    (await bid(auction.id, alice, 20_000, at(auction.startTime, 0))).status,
    "ACCEPTED"
  );
  assert.equal(
    (await bid(auction.id, bob, 30_000, at(auction.endTime, -1))).status,
    "ACCEPTED"
  );
});

test("a closed auction accepts nothing, even a bid that was on time", async () => {
  const auction = await createAuction(db.pool, { status: "CLOSED" });
  const result = await bid(auction.id, alice, 20_000);

  assert.equal(result.status === "REJECTED" && result.reason, "AUCTION_CLOSED");
});

test("raising your own bid needs confirmation", async () => {
  const auction = await createAuction(db.pool);
  await bid(auction.id, alice, 20_000);

  const unconfirmed = await bid(auction.id, alice, 30_000);
  assert.equal(
    unconfirmed.status === "REJECTED" && unconfirmed.reason,
    "SELF_OUTBID_CONFIRMATION_REQUIRED"
  );
  assert.equal(
    (await bid(auction.id, alice, 30_000, { confirmSelfOutbid: true })).status,
    "ACCEPTED"
  );
});

test("the same bid sent many times is accepted once", async () => {
  const auction = await createAuction(db.pool);
  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      bid(auction.id, alice, 20_000, { confirmSelfOutbid: true })
    )
  );

  assert.equal(results.filter((r) => r.status === "ACCEPTED").length, 1);
  assert.equal((await history(auction.id)).length, 1);
});

test("a bid is judged again if the auction changes before the reason is read", async () => {
  const auction = await createAuction(db.pool);
  await bid(auction.id, alice, 20_000);

  // Alice leads, so her unconfirmed bid is refused. Bob then outbids her just
  // before the reason is read, which makes her bid valid.
  const client = await db.pool.connect();
  const query = client.query.bind(client) as (config: unknown) => Promise<unknown>;
  let calls = 0;
  const changingDb = {
    async query(config: unknown) {
      calls += 1;
      if (calls === 2) await bid(auction.id, bob, 25_000);
      return query(config);
    },
  } as unknown as Pool;

  try {
    const result = await judgeBid(changingDb, {
      auctionId: auction.id,
      userId: alice,
      amount: 30_000,
      receivedAt: new Date(),
      confirmSelfOutbid: false,
    });

    assert.equal(result.status, "ACCEPTED");
    assert.equal(result.bidCount, 3);
  } finally {
    client.release();
  }
});

test("an unknown auction is an error, not a rejection", async () => {
  await assert.rejects(
    bid("00000000-0000-4000-8000-000000000000", alice, 20_000),
    /does not exist/
  );
});

test("500 bids at once from two servers leave one correct history", async () => {
  const auction = await createAuction(db.pool);
  const bidders = await createBidders(db.pool, 50);
  const servers = [
    new Pool({ ...db.config, max: 10 }),
    new Pool({ ...db.config, max: 10 }),
  ];
  const listener = new Client(db.config);
  const announced: number[] = [];

  try {
    await listener.connect();
    listener.on("notification", (message) => {
      const event = JSON.parse(message.payload ?? "{}");
      if (event.auctionId === auction.id) announced.push(event.bidNumber);
    });
    await listener.query("LISTEN auction_events");

    // Whole rupees from ₹100 to ₹1,099, in a scrambled but repeatable order.
    const amounts = Array.from(
      { length: 500 },
      (_, i) => 10_000 + ((i * 7919) % 1000) * 100
    );
    const results = await Promise.all(
      amounts.map((amount, i) =>
        judgeBid(servers[i % 2], {
          auctionId: auction.id,
          userId: bidders[i % bidders.length],
          amount,
          receivedAt: new Date(),
          confirmSelfOutbid: true,
        })
      )
    );

    const saved = await history(auction.id);
    const accepted = results.filter((r) => r.status === "ACCEPTED");
    const { rows } = await db.pool.query(
      `SELECT highest_bid::int AS price, leading_bidder_id AS leader, bid_count::int AS count
       FROM auctions WHERE id = $1`,
      [auction.id]
    );

    saved.forEach((row, i) => {
      assert.equal(row.number, i + 1, "bid numbers have no gaps");
      if (i > 0) {
        assert.ok(row.amount >= saved[i - 1].amount + 100, "each bid beats the last");
      }
    });
    assert.equal(saved.length, accepted.length);
    assert.equal(saved.at(-1)?.amount, Math.max(...amounts), "the highest bid wins");
    assert.deepEqual(rows[0], {
      price: saved.at(-1)?.amount,
      leader: saved.at(-1)?.bidder,
      count: saved.length,
    });

    // A query on the listener's own connection lets the last messages arrive.
    await listener.query("SELECT 1");
    assert.deepEqual(
      announced,
      saved.map((row) => row.number),
      "every accepted bid is announced once, in order"
    );
  } finally {
    await listener.end();
    await Promise.all(servers.map((server) => server.end()));
  }
});
