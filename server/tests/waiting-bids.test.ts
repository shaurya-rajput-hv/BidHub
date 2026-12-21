import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createAuctionState } from "../src/modules/auction/auction-state.js";
import { createBidService } from "../src/modules/bids/bid.service.js";

// A PostgreSQL that answers when the test says so, for one bid at a time.
function setup(options = {}) {
  const state = createAuctionState();
  const endTime = new Date(Date.now() + 60_000);
  const startTime = new Date(0);
  state.replace({ status: "LIVE", endTime, version: 0, bidCount: 0, highestBid: null, minimumNextBid: 100, leadingBidder: null, leadingReceivedAt: null }, []);
  const asked: { amount: number; accept: () => void; refuse: (reason: string) => void; fail: () => void }[] = [];
  let version = 0;
  const pool = {
    options: { max: 1 },
    query: ({ values }: { values: [string, string, string, number, Date] }) => new Promise((resolve, reject) => {
      const [auctionId, id, bidId, amount, receivedAt] = values;
      const answer = (result: object) => resolve({ rows: [{ result }] });
      asked.push({
        amount,
        accept: () => answer({ status: "ACCEPTED", news: { type: "bid", auctionId, bidId, isNew: true, version: ++version, bidCount: version,
          receivedAt: receivedAt.toISOString(), highestBid: amount, minimumNextBid: amount + 100, leadingBidder: { id, name: "", number: 1 } } }),
        refuse: (reason) => answer({ status: "REJECTED", reason }),
        fail: () => reject(new Error("connection lost")),
      });
    }),
  };
  const service = createBidService({ pool: pool as any, auction: { id: "a", startTime, endTime }, state, log: () => {}, retryForMs: 0, ...options });
  const bid = (amount: number, at = 1_000) =>
    service.placeBid({ userId: randomUUID(), bidId: randomUUID(), amount, receivedAt: new Date(at) });
  return { asked, bid };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("Q1 the highest waiting bid goes first, and the lower ones never reach PostgreSQL", async () => {
  const { asked, bid } = setup();
  const first = bid(100);
  const low = bid(500), high = bid(900), middle = bid(700);
  asked[0].accept();
  await first; await settle();
  assert.equal(asked[1].amount, 900);
  asked[1].accept();
  assert.equal((await high).status, "ACCEPTED");
  assert.deepEqual([(await low).status, (await middle).status], ["REJECTED", "REJECTED"]);
  assert.equal(asked.length, 2);
});

test("Q2 of equal waiting bids, the earliest wins", async () => {
  const { asked, bid } = setup();
  const first = bid(100);
  const later = bid(600, 2_000), earlier = bid(600, 1_000);
  asked[0].accept();
  await first; await settle();
  asked[1].accept();
  assert.equal((await earlier).status, "ACCEPTED");
  assert.equal((await later).status, "REJECTED");
});

test("Q3 an equal bid in the same millisecond is left to PostgreSQL", async () => {
  const { asked, bid } = setup();
  const first = bid(600);
  void bid(600);
  asked[0].accept();
  await first; await settle();
  assert.equal(asked.length, 2);
});

test("Q4, Q5 when the highest bid is refused or gets no answer, the next one has its turn", async () => {
  const { asked, bid } = setup();
  const first = bid(100);
  const low = bid(500), failing = bid(900), refused = bid(1_000);
  asked[0].accept();
  await first; await settle();
  asked[1].refuse("NOT_REGISTERED");
  assert.equal((await refused).status, "REJECTED");
  await settle();
  asked[2].fail();
  assert.equal((await failing).status, "NOT_CONFIRMED");
  await settle();
  asked[3].accept();
  assert.equal((await low).status, "ACCEPTED");
});

test("Q7 a full list is never a refusal", async () => {
  const { bid } = setup({ maxWaiting: 1 });
  void bid(100);
  void bid(200);
  assert.equal((await bid(900)).status, "NOT_CONFIRMED");
});
