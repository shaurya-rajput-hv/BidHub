import type { Pool, PoolClient } from "pg";
import type { BidAnnouncement } from "../auction/auction-state.js";

export interface BidToJudge {
  auctionId: string;
  userId: string;
  bidId: string; // the same on every copy of one bid
  amount: number; // paise
  receivedAt: Date; // when the bid arrived, not when it is judged
}

export type RejectionReason =
  | "TOO_EARLY"
  | "TOO_LATE"
  | "AUCTION_CLOSED"
  | "NOT_REGISTERED"
  | "NOT_ON_STEP"
  | "BID_TOO_LOW"
  | "BID_ID_REUSED";

interface AuctionAfterBid {
  amount: number;
  highestBid: number | null;
  minimumNextBid: number;
  leadingBidderId: string | null;
  bidCount: number;
}

export type BidOutcome =
  | ({ status: "ACCEPTED" } & AuctionAfterBid)
  | ({ status: "REJECTED"; reason: RejectionReason } & AuctionAfterBid);

// The rules are in the function judge_bid, in the database's schema. It is one
// transaction: if any part fails, nothing is saved and nothing is announced.
//
// onAccepted gets the same news that PostgreSQL announces, without the wait.
export async function judgeBid(
  db: Pool | PoolClient,
  bid: BidToJudge,
  onAccepted?: (news: BidAnnouncement) => void
): Promise<BidOutcome> {
  const { rows } = await db.query({
    name: "judge-bid",
    text: "SELECT judge_bid($1, $2, $3, $4, $5) AS result",
    values: [bid.auctionId, bid.userId, bid.bidId, bid.amount, bid.receivedAt],
  });
  const { news, reason, ...auction } = rows[0].result;

  if (news) onAccepted?.(news);

  return auction.status === "ACCEPTED"
    ? { ...auction, amount: bid.amount }
    : { ...auction, reason, amount: bid.amount };
}
