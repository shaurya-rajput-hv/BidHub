import { createServer } from "node:http";
import { Server } from "socket.io";

import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { createControlConnection } from "./infrastructure/database/control-connection.js";
import { openAllConnections } from "./infrastructure/database/create-pool.js";
import { bidPool, connection, readPool } from "./infrastructure/database/db.js";
import {
  joinAuctionRoom,
  joinBidderRoom,
} from "./infrastructure/sockets/auction-room.js";
import { createAuctionUpdates } from "./infrastructure/sockets/auction-updates.js";
import { authenticateSocket } from "./infrastructure/sockets/socket-auth.middleware.js";
import {
  broadcastAuctionUpdate,
  initializeSocketEvents,
} from "./infrastructure/sockets/socket-events.js";
import { startAuctionScheduler } from "./modules/auction/auction-scheduler.service.js";
import { createAuctionState } from "./modules/auction/auction-state.js";
import { findAuction } from "./modules/auction/auction.repository.js";
import { createBidService } from "./modules/bids/bid.service.js";

// PostgreSQL's codes for a missing table and a missing column.
const WRONG_TABLES = new Set(["42P01", "42703"]);

async function startServer() {
  await Promise.all([bidPool, readPool].map(openAllConnections));

  const auction = await findAuction();

  if (!auction) {
    throw new Error("No auction found. Run `npm run db:setup` on a new database.");
  }

  const state = createAuctionState();
  const updates = createAuctionUpdates((update) =>
    broadcastAuctionUpdate(auction.id, update)
  );

  // Hear about every accepted bid, whichever server it was sent to, and pass it
  // on to the viewers of this server.
  const control = createControlConnection({
    config: connection,
    auctionId: auction.id,
    state,
    onBid: updates.addBid,
    onRead: updates.catchUp,
  });
  await control.start();

  const bids = createBidService({
    pool: bidPool,
    auction: {
      id: auction.id,
      startTime: auction.start_time,
      endTime: auction.end_time,
    },
    state,
  });

  // Express and Socket.IO share one HTTP server.
  const httpServer = createServer(createApp(bids));
  // Without Socket.IO's HTTP fallback, whose requests could each reach another
  // server behind Nginx.
  const io = new Server(httpServer, { transports: ["websocket"] });

  initializeSocketEvents(io);
  io.use(authenticateSocket);
  io.on("connection", (socket) => {
    joinAuctionRoom(socket, auction.id);
    joinBidderRoom(socket);

    console.log("Socket connected:", socket.id, "User:", socket.data.userId);
    socket.on("disconnect", () => {
      console.log("Socket disconnected:", socket.id);
    });
  });

  startAuctionScheduler(bids);

  httpServer.listen(env.PORT, () => {
    console.log(`BidHub server running on port ${env.PORT}`);
  });
}

startServer().catch((error) => {
  console.error("Failed to start BidHub:", error);

  if (WRONG_TABLES.has(error?.code)) {
    console.error(
      "This database does not have the new tables. Create a new, empty " +
        "database, set DB_NAME to it in .env and run `npm run db:setup`."
    );
  }

  process.exit(1);
});
