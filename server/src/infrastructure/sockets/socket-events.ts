
import type { Server } from "socket.io";
import type { BidBatchOutcome } from "../../modules/bids/bid-batch.service.js";

let socketServer: Server | null = null;

export function initializeSocketEvents(io: Server) {
  socketServer = io;
}

export function broadcastBidOutcomes(
  auctionId: string,
  outcomes: BidBatchOutcome[]
) {
  if (!socketServer) return;

  const newlyProcessed = outcomes.filter(
    (outcome) => outcome.newlyProcessed
  );

  for (const outcome of newlyProcessed) {
    // Send the individual result only to the bidder.
    socketServer
      .to(`bidder:${outcome.userId}`)
      .emit("bid:result", {
        requestId: outcome.requestId,
        status: outcome.status,
        amount: outcome.amount,
        sequenceNumber: outcome.sequenceNumber,
        rejectionReason: outcome.rejectionReason,
      });

    if (outcome.status !== "ACCEPTED") continue;

    // Broadcast the accepted bid to everyone in the auction.
    socketServer
      .to(`auction:${auctionId}`)
      .emit("bid:accepted", {
        requestId: outcome.requestId,
        bidderId: outcome.userId,
        amount: outcome.amount,
        sequenceNumber: outcome.sequenceNumber,
      });

    // Broadcast the latest committed auction state.
    socketServer
      .to(`auction:${auctionId}`)
      .emit("auction:update", {
        highestBid: outcome.highestBid,
        leadingBidderId: outcome.leadingBidderId,
        minimumNextBid: outcome.minimumNextBid,
        version: outcome.auctionVersion,
      });

    // Notify the previous leader privately if they were outbid.
    if (
      outcome.previousLeadingBidderId &&
      outcome.previousLeadingBidderId !== outcome.userId
    ) {
      socketServer
        .to(`bidder:${outcome.previousLeadingBidderId}`)
        .emit("bid:outbid", {
          auctionId,
          newLeadingBidderId: outcome.userId,
          highestBid: outcome.highestBid,
          minimumNextBid: outcome.minimumNextBid,
          version: outcome.auctionVersion,
        });
    }
  }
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