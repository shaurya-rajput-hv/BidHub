import type { Pool } from "pg";
import { isTemporaryDatabaseError } from "../../infrastructure/database/temporary-error.js";
import type { AuctionStateCopy } from "../auction/auction-state.js";
import { judgeBid, type BidOutcome, type BidToJudge } from "./judge-bid.js";

// As they were when the server started. The end can only move earlier.
export interface BiddingWindow {
  id: string;
  startTime: Date;
  endTime: Date;
}

export type NewBid = Omit<BidToJudge, "auctionId">;

export type BidReply =
  | BidOutcome
  // No answer from the database, or too busy. The bid may or may not be saved.
  // Nginx tries the other server, and writes the bid down if that fails too.
  | { status: "NOT_CONFIRMED"; amount: number };

interface WaitingBid {
  bid: NewBid;
  retryUntil: number;
  reply: (reply: BidReply) => void;
}

export interface BidServiceOptions {
  pool: Pool;
  auction: BiddingWindow;
  state: AuctionStateCopy; // this server's copy of the price
  maxJudging?: number;
  maxWaiting?: number;
  retryForMs?: number;
  retryDelayMs?: number;
  log?: (entry: Record<string, unknown>) => void;
}

// Only the order of judging. PostgreSQL decides who leads, also between equal bids.
const isBetter = (a: NewBid, b: NewBid) =>
  a.amount > b.amount || (a.amount === b.amount && a.receivedAt < b.receivedAt);

export function createBidService({
  pool,
  auction,
  state,
  maxJudging = pool.options.max,
  maxWaiting = 10_000,
  retryForMs = 500, // Nginx stops waiting soon after this
  retryDelayMs = 100,
  log = (entry) => console.log(JSON.stringify(entry)),
}: BidServiceOptions) {
  // Both hold bids that have no reply yet.
  const waiting = new Set<WaitingBid>();
  const judging = new Set<WaitingBid>();

  // The door: was the bid made while the auction was open? PostgreSQL checks
  // this again.
  function checkArrival(receivedAt: Date): "TOO_EARLY" | "TOO_LATE" | null {
    if (receivedAt < auction.startTime) return "TOO_EARLY";
    if (receivedAt >= (state.get()?.endTime ?? auction.endTime)) return "TOO_LATE";
    return null;
  }

  function placeBid(bid: NewBid): Promise<BidReply> {
    const refused = rejectIfTooLow(bid); // check 1

    if (refused) {
      logUnlessAccepted(bid, refused);
      return Promise.resolve(refused);
    }

    return new Promise((resolve) => {
      const entry: WaitingBid = {
        bid,
        retryUntil: performance.now() + retryForMs,
        reply: (reply) => {
          logUnlessAccepted(bid, reply);
          resolve(reply);
        },
      };

      // Full is not a refusal: any of these bids may be the highest.
      if (judging.size >= maxJudging && waiting.size >= maxWaiting) {
        entry.reply({ status: "NOT_CONFIRMED", amount: bid.amount });
        return;
      }

      waiting.add(entry);
      judgeNext();
    });
  }

  // Uses this server's copy of the price, which can be a moment old. The price
  // only rises, so a bid that is too low for an old price is too low for the
  // real one. Anything that could still lead goes to PostgreSQL, and so does a
  // copy of a saved bid, because that one is accepted whatever the price is now.
  function rejectIfTooLow(bid: NewBid): BidOutcome | null {
    const known = state.get();

    if (!known || known.status === "CLOSED" || known.status === "VOID") return null;
    if (bid.amount >= known.minimumNextBid) return null;
    if (
      bid.amount === known.highestBid &&
      known.leadingReceivedAt &&
      bid.receivedAt <= known.leadingReceivedAt
    ) {
      return null;
    }
    if (state.isSaved(bid.bidId)) return null;

    return {
      status: "REJECTED",
      reason: "BID_TOO_LOW",
      amount: bid.amount,
      highestBid: known.highestBid,
      minimumNextBid: known.minimumNextBid,
      leadingBidderId: known.leadingBidder?.id ?? null,
      bidCount: known.bidCount,
    };
  }

  // Update the copy at once, so the next waiting bid sees the new price.
  const judge = (bid: NewBid) =>
    judgeBid(pool, { ...bid, auctionId: auction.id }, state.applyBid);

  // The best waiting bid goes first. Once it is saved, check 2 refuses the lower
  // ones without asking PostgreSQL, so a rush needs only a few saves.
  function judgeNext() {
    while (judging.size < maxJudging) {
      let best: WaitingBid | null = null;

      for (const entry of waiting) {
        // Check 2: the price may have risen while this bid was waiting.
        const tooLow = rejectIfTooLow(entry.bid);

        if (tooLow) {
          waiting.delete(entry);
          entry.reply(tooLow);
        } else if (!best || isBetter(entry.bid, best.bid)) {
          best = entry;
        }
      }

      if (!best) return;

      const entry = best;
      waiting.delete(entry);
      judging.add(entry);

      void judgeUntilAnswered(entry).then((reply) => {
        judging.delete(entry);
        entry.reply(reply);
        judgeNext();
      });
    }
  }

  // Tries again for a moment. Judging a bid twice is safe because of its ID.
  async function judgeUntilAnswered({
    bid,
    retryUntil,
  }: WaitingBid): Promise<BidReply> {
    for (;;) {
      try {
        return await judge(bid);
      } catch (error) {
        if (!isTemporaryDatabaseError(error) || performance.now() >= retryUntil) {
          console.error("Could not confirm a bid:", error);
          return { status: "NOT_CONFIRMED", amount: bid.amount };
        }

        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  // Accepted bids are in the database. This log is the only record of the rest.
  function logUnlessAccepted(bid: NewBid, reply: BidReply) {
    if (reply.status === "ACCEPTED") return;

    log({
      event: "bid_not_accepted",
      result: reply.status === "REJECTED" ? reply.reason : reply.status,
      auctionId: auction.id,
      userId: bid.userId,
      bidId: bid.bidId,
      amount: bid.amount,
      receivedAt: bid.receivedAt.toISOString(),
    });
  }

  return {
    auction,
    checkArrival,
    placeBid,
    // For a bid from Nginx's log. Throws when there is no answer, so that the
    // caller tries again and never skips it.
    async judgeLogged(bid: NewBid) {
      if (!rejectIfTooLow(bid)) await judge(bid);
    },
    // Bids taken but not answered yet.
    unansweredCount: () => waiting.size + judging.size,
  };
}

export type BidService = ReturnType<typeof createBidService>;
