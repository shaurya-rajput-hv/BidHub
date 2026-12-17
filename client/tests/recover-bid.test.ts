import assert from "node:assert/strict";
import { test } from "node:test";
import { recoverBid } from "../src/lib/recover-bid.ts";
import type { Auction, BidReply } from "../src/types/auction.types.ts";

const me = { id: "me", name: "Me" };
const bob = { id: "bob", name: "Bob" };

function auction(rupees: number, leadingBidder: typeof me | null, status = "LIVE") {
  return {
    status,
    leadingBidder,
    currentPrice: rupees * 100,
    minimumNextBid: leadingBidder ? rupees * 100 + 100 : rupees * 100,
  } as Auction;
}

// Each read and each reply is the next one in its list. An Error is a lost one.
async function recover(
  reads: (Auction | Error)[],
  replies: (BidReply | Error)[] = [],
  isLostReply: (error: unknown) => boolean = () => true,
) {
  let sent = 0;
  const next = <T>(list: (T | Error)[]) => {
    const item = list.shift();
    if (item === undefined || item instanceof Error) throw item ?? new Error("lost");
    return item;
  };
  const outcome = await recoverBid({
    amount: 60_000,
    userId: "me",
    readAuction: async () => next(reads),
    sendAgain: async () => {
      sent++;
      return next(replies);
    },
    isLostReply,
    wait: async () => {},
  });

  return { outcome, sent };
}

const accepted: BidReply = { status: "ACCEPTED", amount: 60_000 };

test("the bid was saved: nothing is sent again", async () => {
  assert.deepEqual(await recover([auction(600, me)]), { outcome: accepted, sent: 0 });
});

test("someone else is ahead", async () => {
  for (const price of [600, 700]) {
    const { outcome, sent } = await recover([auction(price, bob)]);
    assert.deepEqual(outcome, { status: "OUTBID", currentPrice: price * 100 });
    assert.equal(sent, 0);
  }
});

test("the bid never arrived and can still win: it is sent again", async () => {
  for (const before of [auction(500, bob), auction(600, null)]) {
    assert.deepEqual(await recover([before], [accepted]), { outcome: accepted, sent: 1 });
  }
});

test("the first copy is saved while the second is on its way", async () => {
  const tooLow: BidReply = { status: "REJECTED", reason: "BID_TOO_LOW" };
  const { outcome } = await recover([auction(500, bob), auction(600, me)], [tooLow]);
  assert.deepEqual(outcome, accepted);
});

test("after the end it waits for the result instead of calling the bid late", async () => {
  const tooLate: BidReply = { status: "REJECTED", reason: "TOO_LATE" };
  const reads = [auction(500, bob), auction(500, bob, "FINALIZING"), auction(600, me, "CLOSED")];
  assert.deepEqual(await recover(reads, [tooLate]), { outcome: accepted, sent: 1 });
});

test("it keeps trying through an outage, and gives up honestly", async () => {
  const lost = new Error("lost");
  assert.deepEqual((await recover([lost, lost, auction(600, me)])).outcome, accepted);
  assert.deepEqual((await recover([])).outcome, { status: "UNKNOWN" });
});

test("a clear refusal such as a login error is passed on", async () => {
  await assert.rejects(
    recover([auction(500, bob)], [new Error("Log in first")], () => false),
    /Log in first/,
  );
});
