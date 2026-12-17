import type { RequestHandler, Response } from "express";
import { env } from "../../config/env.js";
import type { AuthenticatedRequest } from "../auth/auth.types.js";
import { readArrivalTime } from "./arrival-time.js";
import { validateBidRequest } from "./bid-request.validator.js";
import { checkArrival, type BidService } from "./bid.service.js";

// The first thing that happens to a bid: note when it arrived, and stop it here
// if bidding was not open. This runs before the body is read and the login is
// checked, so late bids cost almost nothing.
export function createBidDoor(bids: BidService): RequestHandler {
  return (req, res, next) => {
    if (req.method !== "POST") {
      next();
      return;
    }

    const receivedAt = readArrivalTime(req.headers, env.ARRIVAL_CLOCK);
    const reason = checkArrival(bids.auction, receivedAt);

    if (reason) {
      console.log(
        JSON.stringify({
          event: "bid_stopped_at_door",
          result: reason,
          receivedAt: receivedAt.toISOString(),
        })
      );
      res.json({ status: "REJECTED", reason });
      return;
    }

    res.locals.receivedAt = receivedAt;
    next();
  };
}

// POST /bids: the reply is the final result.
export function createSubmitBid(bids: BidService) {
  return async (req: AuthenticatedRequest, res: Response) => {
    const validation = validateBidRequest(req.body);

    if (!validation.valid) {
      res.status(400).json({ message: validation.message });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ message: "Authentication required." });
      return;
    }

    const reply = await bids.placeBid({
      ...validation.data,
      userId: req.userId,
      receivedAt: res.locals.receivedAt as Date,
    });

    if (reply.status === "NOT_CONFIRMED") {
      res.status(503).json({
        ...reply,
        message:
          "We could not confirm your bid. Check the current price before you try again.",
      });
      return;
    }

    res.json(reply);
  };
}
