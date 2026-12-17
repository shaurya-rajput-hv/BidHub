
import { readPool } from "../../infrastructure/database/db.js";

// Fetch the existing auction and its leading bidder.
export async function findAuction() {
  const result = await readPool.query(
    `SELECT
       a.id,
       a.title,
       a.description,
       a.image_url,
       a.starting_price,
       a.minimum_increment,
       a.start_time,
       a.end_time,
       a.highest_bid,
       a.leading_bidder_id,
       a.status,
       u.name AS leading_bidder_name
     FROM auctions a
     LEFT JOIN users u ON u.id = a.leading_bidder_id
     LIMIT 1`
  );

  return result.rows[0] ?? null;
}

// Fetch accepted bids, newest first.
export async function findBidHistory(auctionId: string) {
  const result = await readPool.query(
    `SELECT
       b.id,
       b.amount,
       b.admitted_at,
       b.sequence_number,
       u.id AS bidder_id,
       u.name AS bidder_name
     FROM bids b
     JOIN users u ON u.id = b.user_id
     WHERE b.auction_id = $1
     ORDER BY b.sequence_number DESC`,
    [auctionId]
  );

  return result.rows;
}

// Transition an auction from UPCOMING to LIVE when its start time arrives.
export async function activateAuctionIfDue(auctionId: string) {
  const result = await readPool.query(
    `UPDATE auctions
     SET status = 'LIVE'
     WHERE id = $1
       AND status = 'UPCOMING'
       AND start_time <= NOW()
     RETURNING id, status`,
    [auctionId]
  );

  return result.rows[0] ?? null;
}

// Stop new bid admissions when a LIVE auction reaches its deadline.
export async function beginFinalizationIfDue(auctionId: string) {
  const result = await readPool.query(
    `UPDATE auctions
     SET status = 'FINALIZING'
     WHERE id = $1
       AND status = 'LIVE'
       AND end_time <= NOW()
     RETURNING id, status`,
    [auctionId]
  );

  return result.rows[0] ?? null;
}

// Persist the final auction result after all pending requests are resolved.
export async function closeAuction(auctionId: string) {
  const result = await readPool.query(
    `UPDATE auctions
     SET
       status = 'CLOSED',
       winner_id = leading_bidder_id
     WHERE id = $1
       AND status = 'FINALIZING'
     RETURNING
       id,
       status,
       highest_bid,
       leading_bidder_id,
       winner_id`,
    [auctionId]
  );

  return result.rows[0] ?? null;
}
