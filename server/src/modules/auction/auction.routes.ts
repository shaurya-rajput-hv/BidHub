import { Router, type Response } from "express";
import { authenticate, requireRole } from "../../middleware/auth.middleware.js";
import type { AuthenticatedRequest } from "../auth/auth.types.js";
import { createBidHistory } from "./bid-history.js";
import {
  endAuctionSoon,
  findBidderNumber,
  registerBidder,
} from "./auction.repository.js";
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

  const onlyBidders = [
    authenticate,
    requireRole("BIDDER", "Only bidders can register."),
  ];

  // Registering gives a bidder number. Doing it again returns the same one.
  router
    .route("/:id/registration")
    .all(...onlyBidders, (req, res, next) => {
      if (req.params.id === auctionId) next();
      else res.status(404).json({ message: "Auction not found." });
    })
    .get(async (req: AuthenticatedRequest, res) => {
      res.json({ bidderNumber: await findBidderNumber(auctionId, req.userId!) });
    })
    .post(async (req: AuthenticatedRequest, res) => {
      const bidderNumber = await registerBidder(auctionId, req.userId!);

      if (bidderNumber === null) {
        res.status(409).json({ message: "It is too late to register." });
        return;
      }
      res.json({ bidderNumber });
    });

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
  if (!(await endAuctionSoon(String(req.params.id)))) {
    res.status(409).json({ message: "Auction is not live." });
    return;
  }

  res.status(202).json({ message: "Bidding ends in 10 seconds." });
}
