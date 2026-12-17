import {
  broadcastAuctionClosed,
  broadcastAuctionStatus,
} from "../../infrastructure/sockets/socket-events.js";
import type { BidService } from "../bids/bid.service.js";
import {
  activateAuctionIfDue,
  beginFinalizationIfDue,
  closeAuction,
} from "./auction.repository.js";

const CHECK_INTERVAL_MS = 1_000;

// Move the auction along: UPCOMING, LIVE, FINALIZING, CLOSED. The status is for
// display. Whether a bid is on time depends only on when it arrived.
async function checkAuction(bids: BidService) {
  const auctionId = bids.auction.id;

  if (await activateAuctionIfDue(auctionId)) {
    broadcastAuctionStatus(auctionId, "LIVE");
    console.log("Auction is now LIVE:", auctionId);
  }

  if (await beginFinalizationIfDue(auctionId)) {
    broadcastAuctionStatus(auctionId, "FINALIZING");
    console.log("Auction is now FINALIZING:", auctionId);
  }

  // Every bid this server has taken must get its answer before the winner is
  // saved. This works for one server only.
  if (bids.unansweredCount() > 0) return;

  const closed = await closeAuction(auctionId);

  if (closed) {
    broadcastAuctionClosed(auctionId, closed.winner_id, closed.highest_bid);
    console.log(
      "Auction CLOSED. Winner:",
      closed.winner_id ?? "none",
      "Final bid:",
      closed.highest_bid ?? "none"
    );
  }
}

export function startAuctionScheduler(bids: BidService) {
  let running = false;

  async function runCheck() {
    if (running) return;
    running = true;

    try {
      await checkAuction(bids);
    } catch (error) {
      console.error("Auction check failed:", error);
    } finally {
      running = false;
    }
  }

  void runCheck();
  setInterval(() => void runCheck(), CHECK_INTERVAL_MS);
}
