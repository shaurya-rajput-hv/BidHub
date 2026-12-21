import { createServer } from "node:http";
import { Server } from "socket.io";

import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { createControlConnection } from "./infrastructure/database/control-connection.js";
import { openAllConnections } from "./infrastructure/database/create-pool.js";
import { bidPool, connection, readPool } from "./infrastructure/database/db.js";
import { joinAuctionRoom } from "./infrastructure/sockets/auction-room.js";
import { createAuctionUpdates } from "./infrastructure/sockets/auction-updates.js";
import { authenticateSocket } from "./infrastructure/sockets/socket-auth.middleware.js";
import {
  broadcastAuctionClosed,
  broadcastAuctionStatus,
  broadcastAuctionUpdate,
  initializeSocketEvents,
} from "./infrastructure/sockets/socket-events.js";
import { startAuctionScheduler } from "./modules/auction/auction-scheduler.service.js";
import {
  createAuctionState,
  type ClosedAnnouncement,
} from "./modules/auction/auction-state.js";
import { findAuction } from "./modules/auction/auction.repository.js";
import { createAuctionView } from "./modules/auction/auction.service.js";
import { createNginxWatch } from "./modules/auction/nginx-watch.js";
import { createBidService } from "./modules/bids/bid.service.js";
import { createUnansweredLog } from "./modules/bids/unanswered-log.js";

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

  let shown = { status: auction.status, endTime: auction.end_time.getTime() };

  // Tell viewers once per change, also when its announcement was missed.
  function showStatus(status: string, endTime: Date) {
    watch?.setEnd(endTime);
    if (status === shown.status && endTime.getTime() === shown.endTime) return;

    shown = { status, endTime: endTime.getTime() };
    broadcastAuctionStatus(auction.id, status, endTime);
    console.log("Auction is now", status, "and ends at", endTime.toISOString());
  }

  function showClosed(result: Pick<ClosedAnnouncement, "status" | "winner" | "finalPrice">) {
    if (shown.status === result.status) return;

    shown.status = result.status;
    broadcastAuctionClosed(auction.id, result);
    console.log(`Auction ${result.status}. Winner:`, result.winner?.id ?? "none");
  }

  const behindNginx = env.ARRIVAL_CLOCK === "nginx";
  const watch = behindNginx
    ? createNginxWatch({ url: env.NGINX_URL, endTime: auction.end_time })
    : null;

  // Hear about every change, whichever server made it, and pass it on to the
  // viewers of this server.
  const control = createControlConnection({
    config: connection,
    auctionId: auction.id,
    state,
    onBid: updates.addBid,
    onStatus: (news) => showStatus(news.status, new Date(news.endTime)),
    onClosed: showClosed,
    onRead: (fresh) => {
      updates.catchUp(fresh);

      if (fresh.status === "CLOSED") {
        showClosed({
          status: "CLOSED",
          winner: fresh.leadingBidder,
          finalPrice: fresh.highestBid,
        });
      } else if (fresh.status === "VOID") {
        showClosed({ status: "VOID", winner: null, finalPrice: null });
      } else {
        showStatus(fresh.status, fresh.endTime);
      }
    },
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
  const httpServer = createServer(
    createApp(bids, createAuctionView(auction, state))
  );
  // Nginx may reuse a connection for up to 60 seconds. Closing it earlier could
  // lose a bid that is just being sent.
  httpServer.keepAliveTimeout = 65_000;

  // Without Socket.IO's HTTP fallback, whose requests could each reach another
  // server behind Nginx.
  const io = new Server(httpServer, { transports: ["websocket"] });

  initializeSocketEvents(io);
  io.use(authenticateSocket);
  io.on("connection", (socket) => {
    joinAuctionRoom(socket, auction.id);

    console.log("Socket connected:", socket.id, "User:", socket.data.userId);
    socket.on("disconnect", () => {
      console.log("Socket disconnected:", socket.id);
    });
  });

  startAuctionScheduler({
    bids,
    state,
    connectedForMs: control.connectedForMs,
    nginx: watch
      ? {
          watch,
          log: createUnansweredLog({
            path: env.UNANSWERED_LOG,
            url: env.NGINX_URL,
            bids,
          }),
        }
      : undefined,
  });

  // A burst of bids waits in this queue until Node takes the connections. The
  // default of 511 is too short for it. The system's own limit (somaxconn) applies too.
  httpServer.listen({ port: env.PORT, host: env.HOST, backlog: 4_096 }, () => {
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
