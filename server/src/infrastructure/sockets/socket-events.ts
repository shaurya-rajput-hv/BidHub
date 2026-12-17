import type { Server } from "socket.io";
import type { AuctionUpdate } from "./auction-updates.js";

let socketServer: Server | null = null;

export function initializeSocketEvents(io: Server) {
  socketServer = io;
}

// Send the new price and bids to everyone connected to this server.
export function broadcastAuctionUpdate(
  auctionId: string,
  update: AuctionUpdate
) {
  socketServer?.to(`auction:${auctionId}`).emit("auction:update", update);
}

export function broadcastAuctionStatus(
  auctionId: string,
  status: "LIVE" | "FINALIZING"
) {
  if (!socketServer) return;

  socketServer.to(`auction:${auctionId}`).emit("auction:status", {
    auctionId,
    status,
  });
}

export function broadcastAuctionClosed(
  auctionId: string,
  winnerId: string | null,
  finalPrice: string | number | null
) {
  if (!socketServer) return;

  socketServer.to(`auction:${auctionId}`).emit("auction:closed", {
    auctionId,
    status: "CLOSED",
    winnerId,
    finalPrice,
  });
}
