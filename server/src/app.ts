
import express from "express";
import cors from "cors";
import { readPool } from "./infrastructure/database/db.js";
import { errorHandler } from "./middleware/error-handler.js";
import cookieParser from "cookie-parser";
import authRoutes from "./modules/auth/auth.routes.js";
import auctionRoutes from "./modules/auction/auction.routes.js";
import bidRoutes from "./modules/bids/bid.routes.js";

const app = express();

app.use(
  cors({
    origin: "http://localhost:5173",
    credentials: true,
  })
);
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
app.use("/auction", auctionRoutes);
app.use("/bids", bidRoutes);

app.use(errorHandler);

export default app;
