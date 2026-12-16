
import type { Request, Response, NextFunction } from "express";
import { getAuctionDetails } from "./auction.service.js";

// GET /auction — fetch auction details and bid history.
export async function getAuctionController(
  _req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const auction = await getAuctionDetails();

    if (!auction) {
      res.status(404).json({
        message: "Auction not found.",
      });
      return;
    }

    res.status(200).json({
      auction,
    });
  } catch (error) {
    next(error);
  }
}
