import type { Pool, PoolClient } from "pg";
import type { BidAnnouncement } from "../auction/auction-state.js";

export interface BidToJudge {
  auctionId: string;
  userId: string;
  amount: number; // paise
  receivedAt: Date; // when the bid arrived, not when it is judged
  confirmSelfOutbid: boolean;
}

export type RejectionReason =
  | "TOO_EARLY"
  | "TOO_LATE"
  | "AUCTION_CLOSED"
  | "BID_TOO_LOW"
  | "SELF_OUTBID_CONFIRMATION_REQUIRED";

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

// Judge, save and announce in one statement.
//
// The UPDATE locks the auction's row. A bid that had to wait is checked again
// against the newest price, so two servers can never accept against the same
// one. If any part fails, nothing is saved and nothing is announced.
//
// It checks the times instead of LIVE, because the status can change a moment
// late. No row back means the bid was not accepted.
const JUDGE_BID = `
  WITH won AS (
    UPDATE auctions
    SET highest_bid = $3, leading_bidder_id = $2, bid_count = bid_count + 1
    WHERE id = $1
      AND status <> 'CLOSED'
      AND $4::timestamptz >= start_time
      AND $4::timestamptz <  end_time
      AND $3::bigint >= COALESCE(highest_bid + minimum_increment, starting_price)
      AND (leading_bidder_id IS DISTINCT FROM $2::uuid OR $5::boolean)
    RETURNING id, bid_count, highest_bid, minimum_increment
  ),
  saved AS (
    INSERT INTO bids (auction_id, bid_number, user_id, amount, received_at)
    SELECT id, bid_count, $2, $3, $4 FROM won
  ),
  news AS (
    SELECT json_build_object(
      'type', 'bid',
      'auctionId', id,
      'bidNumber', bid_count,
      'receivedAt', $4::timestamptz,
      'highestBid', highest_bid,
      'minimumNextBid', highest_bid + minimum_increment,
      'leadingBidder', json_build_object(
        'id', $2::uuid,
        'name', (SELECT name FROM users WHERE id = $2::uuid)
      )
    )::text AS announcement
    FROM won
  )
  SELECT announcement, pg_notify('auction_events', announcement) FROM news`;

// Explain a rejection. It uses the same rules as the statement above.
const FIND_REJECTION_REASON = `
  SELECT
    highest_bid,
    leading_bidder_id,
    bid_count,
    COALESCE(highest_bid + minimum_increment, starting_price) AS minimum_next_bid,
    CASE
      WHEN $4::timestamptz < start_time THEN 'TOO_EARLY'
      WHEN $4::timestamptz >= end_time THEN 'TOO_LATE'
      WHEN status = 'CLOSED' THEN 'AUCTION_CLOSED'
      WHEN $3::bigint < COALESCE(highest_bid + minimum_increment, starting_price)
        THEN 'BID_TOO_LOW'
      WHEN leading_bidder_id = $2::uuid AND NOT $5::boolean
        THEN 'SELF_OUTBID_CONFIRMATION_REQUIRED'
    END AS reason
  FROM auctions
  WHERE id = $1`;

const MAX_ATTEMPTS = 5;

// onAccepted gets the same news that PostgreSQL announces, without the wait.
export async function judgeBid(
  db: Pool | PoolClient,
  bid: BidToJudge,
  onAccepted?: (news: BidAnnouncement) => void
): Promise<BidOutcome> {
  const values = [
    bid.auctionId,
    bid.userId,
    bid.amount,
    bid.receivedAt,
    bid.confirmSelfOutbid,
  ];

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const judged = await db.query({ name: "judge-bid", text: JUDGE_BID, values });

    if (judged.rows[0]) {
      const news = JSON.parse(judged.rows[0].announcement) as BidAnnouncement;

      onAccepted?.(news);
      return {
        status: "ACCEPTED",
        amount: bid.amount,
        highestBid: bid.amount,
        minimumNextBid: news.minimumNextBid,
        leadingBidderId: bid.userId,
        bidCount: news.bidNumber,
      };
    }

    const found = await db.query({
      name: "find-rejection-reason",
      text: FIND_REJECTION_REASON,
      values,
    });
    const auction = found.rows[0];

    if (!auction) throw new Error(`Auction ${bid.auctionId} does not exist.`);

    if (auction.reason) {
      return {
        status: "REJECTED",
        reason: auction.reason,
        amount: bid.amount,
        highestBid:
          auction.highest_bid === null ? null : Number(auction.highest_bid),
        minimumNextBid: Number(auction.minimum_next_bid),
        leadingBidderId: auction.leading_bidder_id,
        bidCount: Number(auction.bid_count),
      };
    }

    // No reason left: the auction changed between the two queries. For example,
    // this bidder was leading and has just been outbid. The bid may be valid
    // now, so judge it again.
  }

  throw new Error("The auction kept changing while this bid was judged.");
}
