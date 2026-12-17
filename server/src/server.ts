
import { createServer } from "node:http";
import { Server } from "socket.io";

import app from "./app.js";
import { env } from "./config/env.js";
import { openAllConnections } from "./infrastructure/database/create-pool.js";
import { bidPool, readPool } from "./infrastructure/database/db.js";
import { findAuction } from "./modules/auction/auction.repository.js";
import { initializeBidAdmission } from "./modules/bids/bid-admission.service.js";
import { startBidProcessor } from "./modules/bids/bid-processor.js";
import { startAuctionScheduler } from "./modules/auction/auction-scheduler.service.js";

import { authenticateSocket } from "./infrastructure/sockets/socket-auth.middleware.js";
import { joinAuctionRoom } from "./infrastructure/sockets/auction-room.js";
import { initializeSocketEvents } from "./infrastructure/sockets/socket-events.js";
import { joinBidderRoom } from "./infrastructure/sockets/auction-room.js";  

const httpServer = createServer(app);
const io = new Server(httpServer);

// Initialize the shared Socket.IO event service.
initializeSocketEvents(io);

// Authenticate every incoming socket connection.
io.use(authenticateSocket);

// Handle incoming socket connections.
io.on("connection", (socket) => {
  joinAuctionRoom(socket, activeAuctionId);
  joinBidderRoom(socket);

  console.log(
    "Socket connected:",
    socket.id,
    "User:",
    socket.data.userId
  );

  socket.on("disconnect", () => {
    console.log("Socket disconnected:", socket.id);
  });
});

let activeAuctionId = "";

async function startServer() {
  try {
    await Promise.all([bidPool, readPool].map(openAllConnections));

    // Find the existing V1 auction.
    const auction = await findAuction();

    if (!auction) {
      throw new Error("No auction found. Seed the auction before starting BidHub.");
    }

    activeAuctionId = auction.id;

    // Restore persisted pending bids before accepting new requests.
    await initializeBidAdmission(auction.id);

    // Start the single bid consumer.
    void startBidProcessor();

    // Start the auction lifecycle scheduler.
    startAuctionScheduler(auction.id);

    // Start Express and Socket.IO on the same HTTP server.
    httpServer.listen(env.PORT, () => {
      console.log(`BidHub server running on port ${env.PORT}`);
    });
  } catch (error) {
    console.error("Failed to start BidHub:", error);
    process.exit(1);
  }
}

void startServer();
