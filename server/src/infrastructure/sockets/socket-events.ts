
import type { Server } from "socket.io";

let socketServer: Server | null = null;

export function initializeSocketEvents(io: Server) {
  socketServer = io;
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