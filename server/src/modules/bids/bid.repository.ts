
import { bidPool } from "../../infrastructure/database/db.js";

export interface PendingBidInput {
  auctionId: string;
  userId: string;
  idempotencyKey: string;
  sequenceNumber: string;
  amount: number;
  admittedAt: Date;
  confirmSelfOutbid: boolean;
}

// Find an existing request for the same user and idempotency key.
export async function findRequestByIdempotencyKey(
  userId: string,
  idempotencyKey: string
) {
  const result = await bidPool.query(
    `SELECT
       id,
       amount,
       confirm_self_outbid,
       status,
       rejection_reason,
       sequence_number
     FROM bid_requests
     WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, idempotencyKey]
  );

  return result.rows[0] ?? null;
}

// Persist multiple admitted requests in one database statement.
export async function createPendingRequests(inputs: PendingBidInput[]) {
  if (inputs.length === 0) return [];

  const values: unknown[] = [];

  const placeholders = inputs.map((input, index) => {
    const offset = index * 7;

    values.push(
      input.auctionId,
      input.userId,
      input.idempotencyKey,
      input.sequenceNumber,
      input.amount,
      input.admittedAt,
      input.confirmSelfOutbid
    );

    return `(
      $${offset + 1},
      $${offset + 2},
      $${offset + 3},
      $${offset + 4},
      $${offset + 5},
      $${offset + 6},
      $${offset + 7},
      'PENDING'
    )`;
  });

  const result = await bidPool.query(
    `INSERT INTO bid_requests (
       auction_id,
       user_id,
       idempotency_key,
       sequence_number,
       amount,
       admitted_at,
       confirm_self_outbid,
       status
     )
     VALUES ${placeholders.join(",")}
     RETURNING *`,
    values
  );

  // Preserve admission order regardless of returned row order.
  return result.rows.sort((a, b) => {
    const sequenceA = BigInt(a.sequence_number);
    const sequenceB = BigInt(b.sequence_number);

    if (sequenceA < sequenceB) return -1;
    if (sequenceA > sequenceB) return 1;
    return 0;
  });
}

// Fetch the auction fields needed for admission eligibility.
export async function findAuctionForAdmission(auctionId: string) {
  const result = await bidPool.query(
    `SELECT id, status, start_time, end_time
     FROM auctions
     WHERE id = $1`,
    [auctionId]
  );

  return result.rows[0] ?? null;
}

// Restore the sequence counter after a server restart.
export async function findLatestSequenceNumber(auctionId: string) {
  const result = await bidPool.query(
    `SELECT COALESCE(MAX(sequence_number), 0)::text AS last_sequence
     FROM bid_requests
     WHERE auction_id = $1`,
    [auctionId]
  );

  return result.rows[0].last_sequence as string;
}

// Restore pending requests in their original admission order.
export async function findPendingRequests(auctionId: string) {
  const result = await bidPool.query(
    `SELECT
       id,
       auction_id,
       user_id,
       amount,
       sequence_number,
       admitted_at,
       confirm_self_outbid
     FROM bid_requests
     WHERE auction_id = $1
       AND status = 'PENDING'
     ORDER BY sequence_number ASC`,
    [auctionId]
  );

  return result.rows;
}

// Count all unresolved bid requests for the auction.
export async function countPendingRequests(auctionId: string) {
  const result = await bidPool.query(
    `SELECT COUNT(*)::int AS count
     FROM bid_requests
     WHERE auction_id = $1
       AND status = 'PENDING'`,
    [auctionId]
  );

  return result.rows[0].count as number;
}
