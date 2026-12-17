
import { bidPool } from "../../infrastructure/database/db.js";
import type { QueuedBid } from "../../infrastructure/queue/bid.queue.js";
import {
  validateAndApplyBid,
  type WorkingAuctionState,
} from "./bid-validator.js";

export interface BidBatchOutcome {
  requestId: string;
  userId: string;
  amount: string;
  sequenceNumber: string;
  status: "ACCEPTED" | "REJECTED";
  rejectionReason: string | null;
  highestBid: string | null;
  leadingBidderId: string | null;
  newlyProcessed: boolean;
  previousLeadingBidderId: string | null;
  auctionVersion: number;
  minimumNextBid: string;
}

export async function processBidBatch(
  batch: QueuedBid[]
): Promise<BidBatchOutcome[]> {
  if (batch.length === 0) return [];

  const auctionId = batch[0].auction_id;

  // V1 processes one pre-seeded auction.
  if (batch.some((bid) => bid.auction_id !== auctionId)) {
    throw new Error("A batch cannot contain multiple auctions.");
  }

  const client = await bidPool.connect();

  try {
    await client.query("BEGIN");

    // Load the latest committed auction state.
    const auctionResult = await client.query(
      `SELECT
         id,
         starting_price,
         minimum_increment,
         highest_bid,
         leading_bidder_id,
         version,
         last_processed_sequence
       FROM auctions
       WHERE id = $1`,
      [auctionId]
    );

    const auction = auctionResult.rows[0];

    if (!auction) {
      throw new Error("Auction not found during bid processing.");
    }

    const requestIds = batch.map((bid) => bid.id);

    // Read durable requests in their original admission order.
    const requestResult = await client.query(
      `SELECT
         id,
         auction_id,
         user_id,
         amount,
         sequence_number,
         admitted_at,
         confirm_self_outbid,
         status,
         rejection_reason
       FROM bid_requests
       WHERE id = ANY($1::uuid[])
       ORDER BY sequence_number ASC`,
      [requestIds]
    );

    if (requestResult.rows.length !== batch.length) {
      throw new Error(
        "One or more queued requests are missing from the database."
      );
    }

    const state: WorkingAuctionState = {
      startingPrice: BigInt(auction.starting_price),
      minimumIncrement: BigInt(auction.minimum_increment),
      highestBid:
        auction.highest_bid === null
          ? null
          : BigInt(auction.highest_bid),
      leadingBidderId: auction.leading_bidder_id,
    };

    const outcomes: BidBatchOutcome[] = [];

    let lastProcessedSequence = BigInt(
      auction.last_processed_sequence
    );

    let auctionVersion = Number(auction.version);

    if (!Number.isSafeInteger(auctionVersion)) {
      throw new Error("Invalid auction version in database.");
    }

    // Calculate the minimum amount required for the next bid.
    const getMinimumNextBid = () =>
      (
        state.highestBid === null
          ? state.startingPrice
          : state.highestBid + state.minimumIncrement
      ).toString();

    for (const request of requestResult.rows) {
      const sequence = BigInt(request.sequence_number);

      // Handle requests committed before an ambiguous retry.
      if (sequence <= lastProcessedSequence) {
        if (request.status === "PENDING") {
          throw new Error(
            "Database inconsistency: an already-processed sequence is still pending."
          );
        }

        outcomes.push({
          requestId: request.id,
          userId: request.user_id,
          amount: String(request.amount),
          sequenceNumber: String(request.sequence_number),
          status: request.status,
          rejectionReason: request.rejection_reason,
          highestBid: state.highestBid?.toString() ?? null,
          leadingBidderId: state.leadingBidderId,
          newlyProcessed: false,
          previousLeadingBidderId: null,
          auctionVersion,
          minimumNextBid: getMinimumNextBid(),
        });

        continue;
      }

      // Never skip an unprocessed sequence.
      if (sequence !== lastProcessedSequence + 1n) {
        throw new Error(
          `Sequence gap detected. Expected ${
            lastProcessedSequence + 1n
          }, received ${sequence}.`
        );
      }

      if (request.status !== "PENDING") {
        throw new Error(
          "Database inconsistency: a sequence beyond the committed position is already processed."
        );
      }

      const bid: QueuedBid = {
        id: request.id,
        auction_id: request.auction_id,
        user_id: request.user_id,
        amount: Number(request.amount),
        sequence_number: String(request.sequence_number),
        admitted_at: request.admitted_at,
        confirm_self_outbid: request.confirm_self_outbid,
      };

      // Capture the previous leader before applying this bid.
      const previousLeadingBidderId = state.leadingBidderId;

      const result = validateAndApplyBid(bid, state);

      // Only accepted requests create bid records.
      if (result.accepted) {
        await client.query(
          `INSERT INTO bids (
             request_id,
             auction_id,
             user_id,
             amount,
             sequence_number,
             admitted_at
           )
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            request.id,
            request.auction_id,
            request.user_id,
            request.amount,
            request.sequence_number,
            request.admitted_at,
          ]
        );

        // Each accepted bid increments the auction version.
        auctionVersion++;
      }

      // Persist the outcome of this request.
      const updateResult = await client.query(
        `UPDATE bid_requests
         SET status = $1,
             rejection_reason = $2,
             processed_at = NOW()
         WHERE id = $3 AND status = 'PENDING'`,
        [
          result.accepted ? "ACCEPTED" : "REJECTED",
          result.rejectionReason,
          request.id,
        ]
      );

      if (updateResult.rowCount !== 1) {
        throw new Error(
          `Failed to update bid request ${request.id}.`
        );
      }

      outcomes.push({
        requestId: request.id,
        userId: request.user_id,
        amount: String(request.amount),
        sequenceNumber: String(request.sequence_number),
        status: result.accepted ? "ACCEPTED" : "REJECTED",
        rejectionReason: result.rejectionReason,
        highestBid: state.highestBid?.toString() ?? null,
        leadingBidderId: state.leadingBidderId,
        newlyProcessed: true,
        previousLeadingBidderId: result.accepted
          ? previousLeadingBidderId
          : null,
        auctionVersion,
        minimumNextBid: getMinimumNextBid(),
      });

      lastProcessedSequence = sequence;
    }

    // Persist auction state and processing position in the same transaction.
    const auctionUpdateResult = await client.query(
      `UPDATE auctions
       SET highest_bid = $1,
           leading_bidder_id = $2,
           version = $3,
           last_processed_sequence = $4
       WHERE id = $5`,
      [
        state.highestBid?.toString() ?? null,
        state.leadingBidderId,
        auctionVersion,
        lastProcessedSequence.toString(),
        auctionId,
      ]
    );

    if (auctionUpdateResult.rowCount !== 1) {
      throw new Error("Failed to update auction processing state.");
    }

    await client.query("COMMIT");

    return outcomes;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Transaction rollback failed:", rollbackError);
    }

    throw error;
  } finally {
    client.release();
  }
}
