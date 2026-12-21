import type { Request, Response } from "express";
import { readPool } from "../../infrastructure/database/db.js";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

// A whole number from 1 up, or undefined when it is not one.
function readNumber(value: unknown) {
  return typeof value === "string" && /^[1-9]\d{0,14}$/.test(value)
    ? Number(value)
    : undefined;
}

// GET /auction/:id/bids?limit=10&before=31: accepted bids, newest first. Pages
// are cut by bid number, so new bids do not shift or repeat older ones.
export function createBidHistory(auctionId: string) {
  return async (req: Request, res: Response) => {
    if (req.params.id !== auctionId) {
      res.status(404).json({ message: "Auction not found." });
      return;
    }

    const { limit: limitText, before: beforeText } = req.query;
    const limit = limitText === undefined ? DEFAULT_LIMIT : readNumber(limitText);
    const before = beforeText === undefined ? null : readNumber(beforeText);

    if (limit === undefined || limit > MAX_LIMIT || before === undefined) {
      res.status(400).json({
        message: `limit must be 1 to ${MAX_LIMIT}, and before must be a bid number.`,
      });
      return;
    }

    const { rows } = await readPool.query(
      `SELECT b.bid_number, b.amount, b.received_at, u.id AS bidder_id,
         u.name AS bidder_name, p.bidder_number
       FROM bids b
       JOIN users u ON u.id = b.user_id
       JOIN participants p ON p.auction_id = b.auction_id AND p.user_id = b.user_id
       WHERE b.auction_id = $1 AND ($2::bigint IS NULL OR b.bid_number < $2)
       ORDER BY b.bid_number DESC
       LIMIT $3`,
      [auctionId, before, limit]
    );

    res.json({
      bids: rows.map((row) => ({
        bidNumber: Number(row.bid_number),
        amount: Number(row.amount),
        bidder: { id: row.bidder_id, name: row.bidder_name, number: row.bidder_number },
        receivedAt: row.received_at,
      })),
    });
  };
}
