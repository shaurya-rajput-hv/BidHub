import { Router, type Response } from "express";
import { authenticate, requireRole } from "../../middleware/auth.middleware.js";
import type { AuthenticatedRequest } from "../auth/auth.types.js";
import { createBidHistory } from "./bid-history.js";
import { endAuctionNow } from "./auction.repository.js";
import type { GetAuctionView } from "./auction.service.js";

export function createAuctionRoutes(
  auctionId: string,
  getAuctionView: GetAuctionView
) {
  const router = Router();

  // Anyone can see the auction and its history.
  router.get("/", async (req, res) => {
    const fresh = req.query.fresh === "1";
    res.json({ auction: await getAuctionView({ fresh }) });
  });
  router.get("/:id/bids", createBidHistory(auctionId));

  // End bidding early. The servers then close the auction just as they do at the
  // normal end.
  router.post(
    "/:id/end",
    authenticate,
    requireRole("AUCTIONEER", "Only the auctioneer can end the auction."),
    endAuctionEarly
  );

  return router;
}

async function endAuctionEarly(req: AuthenticatedRequest, res: Response) {
  if (!(await endAuctionNow(String(req.params.id)))) {
    res.status(409).json({ message: "Auction is not live." });
    return;
  }

  res.status(202).json({ message: "Bidding ended. Finalizing results." });
}
