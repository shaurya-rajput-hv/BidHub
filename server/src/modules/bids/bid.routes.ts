import { Router } from "express";
import { authenticate, requireRole } from "../../middleware/auth.middleware.js";
import { limitBids } from "./bid-rate-limit.js";
import { createSubmitBid } from "./bid.controller.js";
import type { BidService } from "./bid.service.js";

export function createBidRoutes(bids: BidService) {
  const router = Router();

  router.post(
    "/",
    authenticate,
    requireRole("BIDDER", "Only bidders can place bids."),
    limitBids(),
    createSubmitBid(bids)
  );

  return router;
}
