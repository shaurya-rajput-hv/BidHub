import assert from "node:assert/strict";
import { test } from "node:test";
import { applyNews, mergeBids, type LiveAuction } from "../src/lib/live-auction.ts";

const alice = { id: "a", name: "Alice" };
const bob = { id: "b", name: "Bob" };
const bid = (bidNumber: number) => ({
  bidNumber,
  amount: bidNumber * 100,
  bidder: alice,
  receivedAt: "",
});
const range = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, i) => bid(from - i));
const numbers = (state: { bidNumber: number }[]) => state.map((b) => b.bidNumber);

const auction = (bidCount: number, status: "LIVE" | "FINALIZING" = "LIVE") => ({
  id: "x",
  title: "Watch",
  description: null,
  imageUrl: null,
  status,
  startTime: "",
  endTime: "10:30",
  serverTime: "",
  currentPrice: bidCount * 100,
  minimumNextBid: bidCount * 100 + 1,
  leadingBidder: alice,
  bidCount,
});
const update = (bidCount: number, newBids = [bid(bidCount)]) => ({
  type: "update" as const,
  update: {
    currentPrice: bidCount * 100,
    minimumNextBid: bidCount * 100 + 1,
    leadingBidder: bob,
    bidCount,
    newBids,
  },
});
const start: LiveAuction = { auction: auction(12), bids: range(12, 3), shown: 10 };

test("a new bid goes on top once, even if it arrives twice", () => {
  const once = applyNews(start, update(13));
  const twice = applyNews(once, update(13));

  assert.equal(once.auction?.currentPrice, 1300);
  assert.equal(once.auction?.leadingBidder?.name, "Bob");
  assert.deepEqual(numbers(once.bids), numbers(range(13, 4)));
  assert.deepEqual(twice, once);
});

test("old news never lowers the price or moves the status back", () => {
  const ended = applyNews(applyNews(start, update(13)), {
    type: "status",
    status: "FINALIZING",
    endTime: "10:29",
  });
  const after = applyNews(applyNews(ended, update(11)), {
    type: "loaded",
    auction: auction(10),
    bids: range(10, 1),
  });

  assert.equal(after.auction?.currentPrice, 1300);
  assert.equal(after.auction?.status, "FINALIZING");
  assert.equal(after.auction?.endTime, "10:29");
});

test("missed bids leave no hidden gap, and loading fills it", () => {
  const gap = applyNews(start, update(20));
  assert.deepEqual(numbers(gap.bids), [20]);

  const filled = applyNews(gap, { type: "loaded", auction: auction(20), bids: range(20, 11) });
  assert.deepEqual(numbers(filled.bids), numbers(range(20, 11)));
});

test("older pages are added below", () => {
  const more = applyNews(start, { type: "older", bids: range(2, 1) });
  assert.deepEqual(numbers(more.bids), numbers(range(12, 1)));
  assert.deepEqual(numbers(mergeBids([], [])), []);
});

test("closing shows the winner and the final price", () => {
  const closed = applyNews(start, { type: "closed", result: { winner: bob, finalPrice: 5000 } });

  assert.equal(closed.auction?.status, "CLOSED");
  assert.equal(closed.auction?.leadingBidder?.name, "Bob");
  assert.equal(closed.auction?.currentPrice, 5000);
});
