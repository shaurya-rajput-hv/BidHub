import type { Pool } from "pg";
import { isTemporaryDatabaseError } from "../../infrastructure/database/temporary-error.js";
import type { AuctionStateCopy } from "../auction/auction-state.js";
import { judgeBid, type BidOutcome, type BidToJudge } from "./judge-bid.js";

// The times never change, so they are read once when the server starts.
export interface BiddingWindow {
  id: string;
  startTime: Date;
  endTime: Date;
}

export type NewBid = Omit<BidToJudge, "auctionId">;

export type BidReply =
  | BidOutcome
  // Refused by this server without asking PostgreSQL.
  | {
      status: "REJECTED";
      reason: "TOO_EARLY" | "TOO_LATE" | "HIGHER_BID_WAITING";
      amount: number;
    }
  // The database did not answer. The bid may or may not have been saved.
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

// The door: was the bid made while the auction was open? PostgreSQL checks this
// again, because the auctioneer can end the auction early.
export function checkArrival(
  auction: BiddingWindow,
  receivedAt: Date
): "TOO_EARLY" | "TOO_LATE" | null {
  if (receivedAt < auction.startTime) return "TOO_EARLY";
  if (receivedAt >= auction.endTime) return "TOO_LATE";
  return null;
}

export function createBidService({
  pool,
  auction,
  state,
  maxJudging = pool.options.max,
  maxWaiting = 10_000,
  retryForMs = 15_000,
  retryDelayMs = 250,
  log = (entry) => console.log(JSON.stringify(entry)),
}: BidServiceOptions) {
  // Both hold bids that have no reply yet. A Set keeps the order of arrival.
  const waiting = new Set<WaitingBid>();
  const judging = new Set<WaitingBid>();

  function placeBid(bid: NewBid): Promise<BidReply> {
    const refusal = checkArrival(auction, bid.receivedAt);
    const refused: BidReply | null = refusal
      ? { status: "REJECTED", reason: refusal, amount: bid.amount }
      : rejectIfTooLow(bid); // check 1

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

      if (judging.size >= maxJudging && waiting.size >= maxWaiting) {
        // Full: the lowest bid leaves, so a possible winner is never refused.
        const lowest = findLowestWaiting();

        if (!lowest || bid.amount <= lowest.bid.amount) {
          refuseForHigherBid(entry);
          return;
        }

        waiting.delete(lowest);
        refuseForHigherBid(lowest);
      }

      waiting.add(entry);
      judgeNext();
    });
  }

  // Uses this server's copy of the price, which can be a moment old. The price
  // only rises, so a bid that is too low for an old price is too low for the
  // real one. A bid that looks high enough still has to be judged.
  function rejectIfTooLow(bid: NewBid): BidReply | null {
    const known = state.get();

    if (!known || bid.amount >= known.minimumNextBid) return null;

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

  function judgeNext() {
    for (const entry of waiting) {
      if (judging.size >= maxJudging) return;

      waiting.delete(entry);

      // Check 2: the price may have risen while this bid was waiting.
      const tooLow = rejectIfTooLow(entry.bid);

      if (tooLow) {
        entry.reply(tooLow);
        continue;
      }

      judging.add(entry);

      void judgeUntilAnswered(entry).then((reply) => {
        judging.delete(entry);
        entry.reply(reply);
        judgeNext();
      });
    }
  }

  // Keeps trying while the database is away, so the bidder does not have to.
  // The bid keeps its arrival time, so it stays on time.
  async function judgeUntilAnswered({
    bid,
    retryUntil,
  }: WaitingBid): Promise<BidReply> {
    for (let attempt = 1; ; attempt++) {
      try {
        // Update the copy at once, so the next waiting bid sees the new price.
        const outcome = await judgeBid(
          pool,
          { ...bid, auctionId: auction.id },
          state.applyBid
        );

        // An earlier attempt may have been saved just before the connection
        // broke. Then this attempt is refused, but the bid was accepted.
        if (attempt > 1 && outcome.status === "REJECTED" && (await isSaved(bid))) {
          const { reason: _reason, ...state } = outcome;
          return { ...state, status: "ACCEPTED" };
        }

        return outcome;
      } catch (error) {
        if (!isTemporaryDatabaseError(error) || performance.now() >= retryUntil) {
          console.error("Could not confirm a bid:", error);
          return { status: "NOT_CONFIRMED", amount: bid.amount };
        }

        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  async function isSaved(bid: NewBid) {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM bids
       WHERE auction_id = $1 AND user_id = $2 AND amount = $3 AND received_at = $4`,
      [auction.id, bid.userId, bid.amount, bid.receivedAt]
    );

    return rowCount !== 0;
  }

  function findLowestWaiting() {
    let lowest: WaitingBid | undefined;

    for (const entry of waiting) {
      // For equal amounts the later bid counts as lower.
      if (!lowest || entry.bid.amount <= lowest.bid.amount) lowest = entry;
    }

    return lowest;
  }

  function refuseForHigherBid(entry: WaitingBid) {
    entry.reply({
      status: "REJECTED",
      reason: "HIGHER_BID_WAITING",
      amount: entry.bid.amount,
    });
  }

  // Accepted bids are in the database. This log is the only record of the rest.
  function logUnlessAccepted(bid: NewBid, reply: BidReply) {
    if (reply.status === "ACCEPTED") return;

    log({
      event: "bid_not_accepted",
      result: reply.status === "REJECTED" ? reply.reason : reply.status,
      auctionId: auction.id,
      userId: bid.userId,
      amount: bid.amount,
      receivedAt: bid.receivedAt.toISOString(),
    });
  }

  return {
    auction,
    placeBid,
    // Bids taken but not answered yet. The auction must not close before zero.
    unansweredCount: () => waiting.size + judging.size,
  };
}

export type BidService = ReturnType<typeof createBidService>;
