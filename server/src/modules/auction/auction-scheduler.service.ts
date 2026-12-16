
import {
  activateAuctionIfDue,
  beginFinalizationIfDue,
  closeAuction,
} from "./auction.repository.js";

import {
  findAuctionForAdmission,
  countPendingRequests,
} from "../bids/bid.repository.js";

import {
  closeBidAdmissionAndFlush,
  updateBidAdmissionStatus,
} from "../bids/bid-admission.service.js";

import {
  broadcastAuctionStatus,
  broadcastAuctionClosed,
} from "../../infrastructure/sockets/socket-events.js";

const SCHEDULER_INTERVAL_MS = 1_000;
const FINALIZATION_CHECK_INTERVAL_MS = 500;

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let schedulerRunning = false;
let finalizationInProgress = false;

function wait(delay: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delay));
}

async function finalizeAuction(auctionId: string) {
  if (finalizationInProgress) return;

  finalizationInProgress = true;

  try {
    console.log("Starting auction finalization:", auctionId);

    // Stop new admissions and persist every already-admitted request.
    await closeBidAdmissionAndFlush();

    console.log("Bid admission closed. Waiting for pending bids...");

    // Wait until every pending request has been accepted or rejected.
    while (true) {
      const pendingCount = await countPendingRequests(auctionId);

      if (pendingCount === 0) {
        break;
      }

      await wait(FINALIZATION_CHECK_INTERVAL_MS);
    }

    console.log("All pending bids have been resolved.");

    // Persist the final auction result.
    const closedAuction = await closeAuction(auctionId);

    if (!closedAuction) {
      throw new Error(
        "Auction could not be closed. It may no longer be in FINALIZING status.",
      );
    }

    // Notify connected auction participants after successful closure.
    broadcastAuctionClosed(
      auctionId,
      closedAuction.winner_id,
      closedAuction.highest_bid,
    );

    if (closedAuction.winner_id) {
      console.log(
        "Auction CLOSED. Winner:",
        closedAuction.winner_id,
        "Final bid:",
        closedAuction.highest_bid,
      );
    } else {
      console.log("Auction CLOSED without a winner.");
    }
  } finally {
    finalizationInProgress = false;
  }
}

async function checkAuctionLifecycle(auctionId: string) {
  const activated = await activateAuctionIfDue(auctionId);

  if (activated) {
    updateBidAdmissionStatus("LIVE");
    broadcastAuctionStatus(auctionId, "LIVE");

    console.log("Auction is now LIVE:", activated.id);
  }

  const finalizing = await beginFinalizationIfDue(auctionId);

  if (finalizing) {
    updateBidAdmissionStatus("FINALIZING");
    broadcastAuctionStatus(auctionId, "FINALIZING");

    console.log("Auction is now FINALIZING:", finalizing.id);
  }

  // Also handles recovery when the server restarts during finalization.
  const auction = await findAuctionForAdmission(auctionId);

  if (auction?.status === "FINALIZING") {
    await finalizeAuction(auctionId);
  }
}

export function startAuctionScheduler(auctionId: string) {
  if (schedulerTimer !== null) return;

  const runCheck = async () => {
    if (schedulerRunning) return;

    schedulerRunning = true;

    try {
      await checkAuctionLifecycle(auctionId);
    } catch (error) {
      console.error("Auction scheduler check failed:", error);
    } finally {
      schedulerRunning = false;
    }
  };

  void runCheck();

  schedulerTimer = setInterval(() => {
    void runCheck();
  }, SCHEDULER_INTERVAL_MS);
}

export function stopAuctionScheduler() {
  if (schedulerTimer !== null) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
