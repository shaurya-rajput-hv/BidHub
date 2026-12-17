import type { BidService } from "../bids/bid.service.js";
import type { AuctionStateCopy } from "./auction-state.js";
import {
  closeAuctionIfDone,
  moveAuctionIfDue,
  reportDone,
} from "./auction.repository.js";

const CHECK_INTERVAL_MS = 200;

// After a database outage, the first server back must not close the auction
// before the others have returned. They may still hold bids.
const CONNECTED_BEFORE_CLOSING_MS = 5_000;

export interface AuctionSchedulerOptions {
  serverId: string;
  bids: BidService;
  state: AuctionStateCopy;
  connectedForMs: () => number;
}

// Move the auction along: UPCOMING, LIVE, FINALIZING, CLOSED. Every server does
// this, and hears about each change through its control connection. Whether a
// bid is on time depends only on when it arrived, not on the status.
export function startAuctionScheduler({
  serverId,
  bids,
  state,
  connectedForMs,
}: AuctionSchedulerOptions) {
  const auctionId = bids.auction.id;
  let reportedDone = false;
  let running = false;

  async function checkAuction() {
    const status = state.get()?.status;

    if (status === "UPCOMING" || status === "LIVE") {
      await moveAuctionIfDue(auctionId);
      return;
    }

    // Every bid this server has taken must get its answer first.
    if (status !== "FINALIZING" || bids.unansweredCount() > 0) return;

    reportedDone ||= await reportDone(serverId, auctionId);

    if (reportedDone && connectedForMs() >= CONNECTED_BEFORE_CLOSING_MS) {
      await closeAuctionIfDone(auctionId);
    }
  }

  async function runCheck() {
    if (running) return;
    running = true;

    try {
      await checkAuction();
    } catch (error) {
      console.error("Auction check failed:", error);
    } finally {
      running = false;
    }
  }

  void runCheck();
  const timer = setInterval(() => void runCheck(), CHECK_INTERVAL_MS);

  return function stop() {
    clearInterval(timer);
  };
}
