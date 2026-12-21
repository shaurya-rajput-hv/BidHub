import express, { Router } from "express";
import cookieParser from "cookie-parser";
import { authenticate, requireRole } from "../../middleware/auth.middleware.js";
import { limitBids } from "./bid-rate-limit.js";
import { createBidDoor, createSubmitBid } from "./bid.controller.js";
import type { BidService } from "./bid.service.js";

export function createBidRoutes(bids: BidService) {
  const router = Router();

  router.post(
    "/:id/bids",
    createBidDoor(bids),
    express.json(),
    cookieParser(),
    authenticate,
    requireRole("BIDDER", "Only bidders can place bids."),
    limitBids(),
    createSubmitBid(bids)
  );

  return router;
}
