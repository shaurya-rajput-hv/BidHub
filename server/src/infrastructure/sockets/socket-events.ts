import type { Server } from "socket.io";
import type { ClosedAnnouncement } from "../../modules/auction/auction-state.js";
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
  status: string,
  endTime: Date
) {
  if (!socketServer) return;

  socketServer.to(`auction:${auctionId}`).emit("auction:status", {
    auctionId,
    status,
    endTime: endTime.toISOString(),
  });
}

export function broadcastAuctionClosed(
  auctionId: string,
  { status, winner, finalPrice }: Pick<ClosedAnnouncement, "status" | "winner" | "finalPrice">
) {
  socketServer?.to(`auction:${auctionId}`).emit("auction:closed", {
    auctionId,
    status,
    winner,
    finalPrice,
  });
}
