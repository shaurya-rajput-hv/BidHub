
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
       a.bid_count,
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
       b.bid_number,
       b.amount,
       b.received_at,
       u.id AS bidder_id,
       u.name AS bidder_name
     FROM bids b
     JOIN users u ON u.id = b.user_id
     WHERE b.auction_id = $1
     ORDER BY b.bid_number DESC`,
    [auctionId]
  );

  return result.rows;
}

// Start bidding at the start time and finish it at the end time. Every server
// may try. The row lock lets one succeed, and the announcement tells the rest.
// Bids that arrived on time are still judged after bidding has finished.
export async function moveAuctionIfDue(auctionId: string) {
  const { rowCount } = await readPool.query(
    `WITH moved AS (
       UPDATE auctions
       SET status = CASE
         WHEN end_time <= clock_timestamp() THEN 'FINALIZING' ELSE 'LIVE'
       END
       WHERE id = $1
         AND ((status = 'UPCOMING' AND start_time <= clock_timestamp())
           OR (status = 'LIVE' AND end_time <= clock_timestamp()))
       RETURNING id, status, end_time
     )
     SELECT pg_notify('auction_events', json_build_object(
       'type', 'status', 'auctionId', id, 'status', status, 'endTime', end_time
     )::text)
     FROM moved`,
    [auctionId]
  );

  return rowCount !== 0;
}

// The auctioneer ends bidding now. Returns false if the auction is not live.
export async function endAuctionNow(auctionId: string) {
  const { rowCount } = await readPool.query(
    `WITH ended AS (
       UPDATE auctions
       SET status = 'FINALIZING', end_time = LEAST(end_time, clock_timestamp())
       WHERE id::text = $1 AND status = 'LIVE'
       RETURNING id, status, end_time
     )
     SELECT pg_notify('auction_events', json_build_object(
       'type', 'status', 'auctionId', id, 'status', status, 'endTime', end_time
     )::text)
     FROM ended`,
    [auctionId]
  );

  return rowCount !== 0;
}

// This server holds no more bids for the auction. Wait 3 seconds after the end,
// because a bid that arrived on time may still be on its way to the server.
export async function reportDone(serverId: string, auctionId: string) {
  const { rowCount } = await readPool.query(
    `UPDATE servers SET drained_auction_id = $2
     WHERE id = $1 AND EXISTS (
       SELECT 1 FROM auctions
       WHERE id = $2 AND status = 'FINALIZING'
         AND clock_timestamp() >= end_time + interval '3 seconds'
     )`,
    [serverId, auctionId]
  );

  return rowCount !== 0;
}

// Save the winner once every running server is done. A server that has been
// silent for 5 seconds is dead and is not waited for. Every server may try, and
// the status lets only one succeed.
export async function closeAuctionIfDone(auctionId: string) {
  await readPool.query(
    `WITH closed AS (
       UPDATE auctions a
       SET status = 'CLOSED', winner_id = leading_bidder_id
       WHERE a.id = $1 AND a.status = 'FINALIZING'
         AND clock_timestamp() >= a.end_time + interval '3 seconds'
         AND NOT EXISTS (
           SELECT 1 FROM servers s
           WHERE s.last_seen > clock_timestamp() - interval '5 seconds'
             AND s.drained_auction_id IS DISTINCT FROM a.id
         )
       RETURNING id, bid_count, winner_id, highest_bid
     )
     SELECT pg_notify('auction_events', json_build_object(
       'type', 'closed',
       'auctionId', id,
       'bidCount', bid_count,
       'finalPrice', highest_bid,
       'winner', (
         SELECT json_build_object('id', u.id, 'name', u.name)
         FROM users u WHERE u.id = winner_id
       )
     )::text)
     FROM closed`,
    [auctionId]
  );
}
