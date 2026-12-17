import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createAuctionUpdates,
  type AuctionUpdate,
} from "../src/infrastructure/sockets/auction-updates.js";

const alice = { id: "a", name: "Alice" };

const announcement = (bidNumber: number) => ({
  type: "bid" as const,
  auctionId: "x",
  bidNumber,
  receivedAt: "2026-12-18T10:00:00.000Z",
  highestBid: bidNumber * 10_000,
  minimumNextBid: bidNumber * 10_000 + 100,
  leadingBidder: alice,
});

const row = (bidCount: number) => ({
  status: "LIVE",
  endTime: new Date(),
  bidCount,
  highestBid: bidCount ? bidCount * 10_000 : null,
  minimumNextBid: bidCount * 10_000 + 100,
  leadingBidder: bidCount ? alice : null,
});

test("bids of one moment are sent as one update with every bid", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: AuctionUpdate[] = [];
  const updates = createAuctionUpdates((update) => sent.push(update));

  updates.catchUp(row(6));
  updates.addBid(announcement(7));
  t.mock.timers.tick(60);
  updates.addBid(announcement(8));
  t.mock.timers.tick(39);
  assert.equal(sent.length, 0);
  t.mock.timers.tick(1); // 100 ms after the first bid
  assert.equal(sent.length, 1);
  assert.deepEqual(
    { ...sent[0], newBids: sent[0].newBids.map((bid) => bid.bidNumber) },
    {
      currentPrice: 80_000,
      minimumNextBid: 80_100,
      leadingBidder: alice,
      bidCount: 8,
      newBids: [7, 8],
    }
  );

  updates.addBid(announcement(9));
  t.mock.timers.tick(100);
  assert.deepEqual(sent[1].newBids.map((bid) => bid.bidNumber), [9]);

  t.mock.timers.tick(5_000);
  assert.equal(sent.length, 2, "nothing is sent when nothing happens");
});

test("a missed announcement still gives viewers the new price", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: AuctionUpdate[] = [];
  const updates = createAuctionUpdates((update) => sent.push(update));

  updates.catchUp(row(0));
  updates.catchUp(row(0));
  t.mock.timers.tick(100);
  assert.equal(sent.length, 0, "the same row is not news");

  updates.catchUp(row(3));
  t.mock.timers.tick(100);
  assert.equal(sent[0].currentPrice, 30_000);
  assert.equal(sent[0].bidCount, 3);
  assert.deepEqual(sent[0].newBids, []);

  // Its announcement was only late. The bid is still listed, once.
  updates.addBid(announcement(3));
  updates.addBid(announcement(3));
  t.mock.timers.tick(100);
  assert.equal(sent[1].bidCount, 3);
  assert.deepEqual(sent[1].newBids.map((bid) => bid.bidNumber), [3]);
});
