import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
// @ts-expect-error plain JavaScript, shared with the scenarios
import { createAuction, findWinner, startPostgres } from "../scripts/scenario/system.mjs";

// The database decides who leads. The codes are those of TEST_SUITE.md.
let postgres: any;
before(async () => { postgres = await startPostgres(); });
after(() => postgres?.stop());

async function auctionWithEnd() {
  const { auctionId, bidders } = await createAuction(postgres.pool, 10);
  const { rows } = await postgres.pool.query(
    `UPDATE auctions SET start_time = now() - interval '1 hour', end_time = now() + interval '1 minute', status = 'LIVE'
     WHERE id = $1 RETURNING start_time, end_time`, [auctionId]);
  const [start, end] = [rows[0].start_time.getTime(), rows[0].end_time.getTime()];

  return {
    start, end,
    // `at` is in ms from the end.
    async bid(number: number, rupees: number, at: number, bidId: string = randomUUID()) {
      const { rows } = await postgres.pool.query("SELECT judge_bid($1, $2, $3, $4, $5) AS r",
        [auctionId, bidders[number - 1].id, bidId, rupees * 100, new Date(end + at)]);
      return rows[0].r.status === "ACCEPTED" ? "ACCEPTED" : rows[0].r.reason;
    },
    async leader() {
      const { rows } = await postgres.pool.query("SELECT leading_bidder_number AS n FROM auctions WHERE id = $1", [auctionId]);
      return rows[0].n;
    },
    status: (status: string) => postgres.pool.query("UPDATE auctions SET status = $2 WHERE id = $1", [auctionId, status]),
    saved: async () => (await postgres.pool.query("SELECT count(*)::int AS n FROM bids WHERE auction_id = $1", [auctionId])).rows[0].n,
    bidder: (number: number) => bidders[number - 1],
  };
}

type Bid = [number: number, rupees: number, at: number];
const CASES: [string, Bid[], number][] = [
  ["P1 equal amount: the stuck earlier bid takes the lead", [[2, 600, -500], [5, 600, -900]], 5],
  ["P3 a stuck higher bid takes the lead", [[2, 600, -500], [5, 700, -900]], 5],
  ["P4 being earlier does not beat a higher amount", [[2, 600, -500], [5, 500, -900]], 2],
  ["P5 same millisecond: the lower number takes the lead", [[7, 600, -500], [3, 600, -500]], 3],
  ["P6 same millisecond: the higher number does not", [[3, 600, -500], [7, 600, -500]], 3],
  ["P8 a bid exactly at the end is late", [[2, 500, -1000], [5, 600, 0]], 2],
  ["P9 a third, higher bid beats both", [[2, 600, -500], [3, 700, -100], [5, 600, -900]], 3],
  ["P10 five equal bids, judged in reverse", [[1, 600, -1], [2, 600, -2], [3, 600, -3], [4, 600, -4], [5, 600, -5]], 5],
  ["J15 an earlier bid beats a lower number", [[9, 600, -501], [1, 600, -500]], 9],
];

for (const [name, bids, winner] of CASES) {
  test(name, async () => {
    const auction = await auctionWithEnd();
    for (const bid of bids) await auction.bid(...bid);
    assert.equal(await auction.leader(), winner);
  });
}

test("P2, J9 an on-time bid still takes the lead after the end, but not after closing", async () => {
  const auction = await auctionWithEnd();
  await auction.bid(2, 600, -500);
  await auction.status("FINALIZING");
  assert.equal(await auction.bid(5, 600, -900), "ACCEPTED");
  assert.equal(await auction.leader(), 5);
  await auction.status("CLOSED");
  assert.equal(await auction.bid(6, 900, -900), "AUCTION_CLOSED");
  assert.equal(await auction.leader(), 5);
});

test("P13 an earlier copy of a saved bid counts, and is saved once", async () => {
  const auction = await auctionWithEnd();
  const bidId = randomUUID();
  await auction.bid(5, 600, -300, bidId);
  await auction.bid(2, 600, -500);
  assert.equal(await auction.leader(), 2);
  assert.equal(await auction.bid(5, 600, -900, bidId), "ACCEPTED");
  assert.equal(await auction.leader(), 5);
  assert.equal(await auction.saved(), 2);
});

test("J1, J2, J3, J8, J14, I3 bids that must be refused", async () => {
  const auction = await auctionWithEnd();
  assert.equal(await auction.bid(1, 99, -500), "BID_TOO_LOW");
  assert.equal(await auction.bid(1, 100, auction.start - auction.end - 1), "TOO_EARLY");
  assert.equal(await auction.bid(1, 100.5, -500), "NOT_ON_STEP");
  const bidId = randomUUID();
  assert.equal(await auction.bid(1, 100, -500, bidId), "ACCEPTED");
  assert.equal(await auction.bid(1, 200, -500, bidId), "BID_ID_REUSED");
  assert.equal(await auction.bid(2, 100, -400), "BID_TOO_LOW");
  await postgres.pool.query("DELETE FROM participants WHERE user_id = $1", [auction.bidder(3).id]);
  assert.equal(await auction.bid(3, 900, -500), "NOT_REGISTERED");
  assert.equal(await auction.leader(), 1);
});

test("J6 the order of judging never changes the winner: 100 random rounds", async () => {
  for (let round = 0; round < 100; round++) {
    const auction = await auctionWithEnd();
    const bids = Array.from({ length: 20 }, () => ({
      bidder: auction.bidder(1 + Math.floor(Math.random() * 10)),
      amount: 100 * (600 + Math.floor(Math.random() * 3)),
      at: auction.end - 1 - Math.floor(Math.random() * 3),
      status: 200,
    }));
    for (const bid of bids) await auction.bid(bid.bidder.number, bid.amount / 100, bid.at - auction.end);
    assert.equal(await auction.leader(), findWinner(bids, auction.start, auction.end).bidder.number, JSON.stringify(bids));
  }
});
