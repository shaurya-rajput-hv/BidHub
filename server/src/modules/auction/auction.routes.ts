
import { Router, type Response } from "express";
import { getAuctionController } from "./auction.controller.js";
import { authenticate, requireRole } from "../../middleware/auth.middleware.js";
import type { AuthenticatedRequest } from "../auth/auth.types.js";
import { endAuctionNow } from "./auction.repository.js";

const router = Router();

// Public route to fetch the existing auction.
router.get("/", getAuctionController);

// End bidding early. The scheduler then closes the auction just as it does at
// the normal end.
router.post(
  "/:id/end",
  authenticate,
  requireRole("AUCTIONEER", "Only the auctioneer can end the auction."),
  endAuctionEarly
);

async function endAuctionEarly(req: AuthenticatedRequest, res: Response) {
  if (!(await endAuctionNow(String(req.params.id)))) {
    res.status(409).json({ message: "Auction is not live." });
    return;
  }

  res.status(202).json({ message: "Bidding ended. Finalizing results." });
}

export default router;
