
import { readPool } from "../../infrastructure/database/db.js";

// Fetch one auction and its leading bidder, or the newest when no ID is given.
export async function findAuction(auctionId: string | null = null) {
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
       a.leading_bidder_number,
       a.leading_received_at,
       a.version,
       a.bid_count,
       a.status,
       u.name AS leading_bidder_name
     FROM auctions a
     LEFT JOIN users u ON u.id = a.leading_bidder_id
     WHERE $1::uuid IS NULL OR a.id = $1
     ORDER BY a.start_time DESC, a.id
     LIMIT 1`,
    [auctionId]
  );

  return result.rows[0] ?? null;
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

// The auctioneer ends bidding in 10 seconds. Not at once: every server must hear
// the new end before it comes, to see Nginx working across it. Returns false if the
// auction is not live.
export async function endAuctionSoon(auctionId: string) {
  const { rowCount } = await readPool.query(
    `WITH ended AS (
       UPDATE auctions
       SET end_time = LEAST(end_time, clock_timestamp() + interval '10 seconds')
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

// Give the user a bidder number, or return the one they have. Null when it is too
// late to register.
export async function registerBidder(auctionId: string, userId: string) {
  const { rows } = await readPool.query(
    "SELECT register_bidder($1, $2) AS number",
    [auctionId, userId]
  );

  return rows[0].number as number | null;
}

export async function findBidderNumber(auctionId: string, userId: string) {
  const { rows } = await readPool.query(
    `SELECT bidder_number AS number FROM participants
     WHERE auction_id = $1 AND user_id = $2`,
    [auctionId, userId]
  );

  return (rows[0]?.number ?? null) as number | null;
}

// The first server to see Nginx during the auction writes down which one it is.
// Returns false when it is another one now.
export async function rememberNginx(auctionId: string, identity: string) {
  const { rows } = await readPool.query(
    "SELECT nginx_identity FROM auctions WHERE id = $1",
    [auctionId]
  );

  if (rows[0].nginx_identity) return rows[0].nginx_identity === identity;

  // Only while bidding is open. Afterwards nobody can say which one took the bids.
  await readPool.query(
    `UPDATE auctions SET nginx_identity = $2
     WHERE id = $1 AND nginx_identity IS NULL AND status = 'LIVE'`,
    [auctionId, identity]
  );
  return true;
}

// Save that this server saw Nginx work across the end, if it did. Returns whether
// any server has.
export async function saveEndProof(auctionId: string, seenEnd: Date | null) {
  if (seenEnd) {
    await readPool.query(
      "UPDATE auctions SET end_proven = true WHERE id = $1 AND end_time = $2 AND NOT end_proven",
      [auctionId, seenEnd]
    );
  }

  const { rows } = await readPool.query(
    "SELECT end_proven FROM auctions WHERE id = $1",
    [auctionId]
  );

  return rows[0].end_proven as boolean;
}

const ANNOUNCE_RESULT = `
  SELECT pg_notify('auction_events', json_build_object(
    'type', 'closed',
    'auctionId', id,
    'status', status,
    'finalPrice', CASE WHEN status = 'CLOSED' THEN highest_bid END,
    'winner', (
      SELECT json_build_object('id', u.id, 'name', u.name, 'number', leading_bidder_number)
      FROM users u WHERE u.id = winner_id
    )
  )::text)
  FROM finished`;

// Save the winner. Every server may try, and the status lets only one succeed.
// Behind Nginx, the caller must have judged all bids, and it must still be the Nginx
// that took them. Without Nginx, identity is null.
export async function closeAuction(auctionId: string, identity: string | null) {
  await readPool.query(
    `WITH finished AS (
       UPDATE auctions
       SET status = 'CLOSED', winner_id = leading_bidder_id
       WHERE id = $1 AND status = 'FINALIZING'
         AND clock_timestamp() >= end_time + interval '2.5 seconds'
         AND ($2::text IS NULL OR (end_proven AND nginx_identity = $2))
       RETURNING *
     )
     ${ANNOUNCE_RESULT}`,
    [auctionId, identity]
  );
}

// Nobody can prove who won, so nobody does. A final result stays as it is.
export async function voidAuction(auctionId: string, reason: string) {
  const { rowCount } = await readPool.query(
    `WITH finished AS (
       UPDATE auctions SET status = 'VOID', void_reason = $2
       WHERE id = $1 AND status IN ('LIVE', 'FINALIZING')
       RETURNING *
     )
     ${ANNOUNCE_RESULT}`,
    [auctionId, reason]
  );

  if (rowCount !== 0) console.error("The auction is void:", reason);
}
