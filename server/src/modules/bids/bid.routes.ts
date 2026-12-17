import { Router } from "express";
import { authenticate } from "../../middleware/auth.middleware.js";
import { createSubmitBid } from "./bid.controller.js";
import type { BidService } from "./bid.service.js";

export function createBidRoutes(bids: BidService) {
  const router = Router();

  router.post("/", authenticate, createSubmitBid(bids));

  return router;
}
