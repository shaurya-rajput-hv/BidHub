
import { Router } from "express";
import { getAuctionController } from "./auction.controller.js";
import { authenticate } from "../../middleware/auth.middleware.js";
import type { AuthenticatedRequest } from "../auth/auth.types.js";
import { readPool } from "../../infrastructure/database/db.js";
import { broadcastAuctionStatus } from "../../infrastructure/sockets/socket-events.js";

const router = Router();

// Public route to fetch the existing auction.
router.get("/", getAuctionController);

// Only the seeded auctioneer can shorten the active round. The scheduler
// then closes the auction just as it does at the normal end.
router.post("/:id/end", authenticate, async (req: AuthenticatedRequest, res) => {
  const admin = await readPool.query(
    "SELECT 1 FROM users WHERE id = $1 AND role = 'AUCTIONEER'",
    [req.userId],
  );
  if (!admin.rowCount) {
    res.status(403).json({ message: "Auctioneer access required." });
    return;
  }
  const result = await readPool.query(
    `UPDATE auctions SET status = 'FINALIZING', end_time = LEAST(end_time, clock_timestamp())
     WHERE id::text = $1 AND status = 'LIVE' RETURNING id`,
    [req.params.id],
  );
  if (!result.rowCount) {
    res.status(409).json({ message: "Auction is not live." });
    return;
  }
  broadcastAuctionStatus(result.rows[0].id, "FINALIZING");
  res.status(202).json({ message: "Bidding ended. Finalizing results." });
});

export default router;
