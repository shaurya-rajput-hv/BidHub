import { broadcastAuctionClosed } from "../../infrastructure/sockets/socket-events.js";
import type { BidService } from "../bids/bid.service.js";
import type { AuctionStateCopy } from "./auction-state.js";
import { closeAuction, moveAuctionIfDue } from "./auction.repository.js";

const CHECK_INTERVAL_MS = 200;

// Move the auction along: UPCOMING, LIVE, FINALIZING, CLOSED. The status is for
// display. Whether a bid is on time depends only on when it arrived.
async function checkAuction(bids: BidService, state: AuctionStateCopy) {
  const auctionId = bids.auction.id;
  const status = state.get()?.status;

  // Every server hears about the change through the control connection.
  if (status === "UPCOMING" || status === "LIVE") {
    await moveAuctionIfDue(auctionId);
    return;
  }

  if (status !== "FINALIZING") return;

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

export function startAuctionScheduler(
  bids: BidService,
  state: AuctionStateCopy
) {
  let running = false;

  async function runCheck() {
    if (running) return;
    running = true;

    try {
      await checkAuction(bids, state);
    } catch (error) {
      console.error("Auction check failed:", error);
    } finally {
      running = false;
    }
  }

  void runCheck();
  setInterval(() => void runCheck(), CHECK_INTERVAL_MS);
}
