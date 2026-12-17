import express from "express";
import cors from "cors";
import { env } from "./config/env.js";
import { readPool } from "./infrastructure/database/db.js";
import { errorHandler } from "./middleware/error-handler.js";
import cookieParser from "cookie-parser";
import authRoutes from "./modules/auth/auth.routes.js";
import { createAuctionRoutes } from "./modules/auction/auction.routes.js";
import type { GetAuctionView } from "./modules/auction/auction.service.js";
import { createBidDoor } from "./modules/bids/bid.controller.js";
import { createBidRoutes } from "./modules/bids/bid.routes.js";
import type { BidService } from "./modules/bids/bid.service.js";

export function createApp(bids: BidService, getAuctionView: GetAuctionView) {
  const app = express();

  app.use(
    cors({
      origin: env.CLIENT_ORIGIN,
      credentials: true,
    })
  );
  app.use("/bids", createBidDoor(bids));
  app.use(express.json());
  app.use(cookieParser());

  // Check both API availability and database connectivity.
  app.get("/health", async (_req, res) => {
    try {
      await readPool.query("SELECT 1");

      res.json({
        status: "OK",
        database: "connected",
      });
    } catch {
      res.status(503).json({
        status: "ERROR",
        database: "disconnected",
      });
    }
  });

  app.use("/auth", authRoutes);
  app.use("/auction", createAuctionRoutes(bids.auction.id, getAuctionView));
  app.use("/bids", createBidRoutes(bids));

  app.use(errorHandler);

  return app;
}
