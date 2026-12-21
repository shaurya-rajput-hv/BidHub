import type { BidService } from "../bids/bid.service.js";
import type { UnansweredLog } from "../bids/unanswered-log.js";
import type { AuctionStateCopy } from "./auction-state.js";
import {
  closeAuction,
  moveAuctionIfDue,
  rememberNginx,
  saveEndProof,
  voidAuction,
} from "./auction.repository.js";
import type { NginxWatch } from "./nginx-watch.js";

const CHECK_INTERVAL_MS = 200;

// Another server may have seen Nginx work across the end, and still has to save
// that. Give it this long, counted while PostgreSQL works.
const WAIT_FOR_PROOF_MS = 5_000;

// A result that cannot be proven by then never will be.
const GIVE_UP_MS = 60_000;

export interface AuctionSchedulerOptions {
  bids: BidService;
  state: AuctionStateCopy;
  connectedForMs: () => number;
  // Only behind Nginx. Without it there is one server, whose own clock counts.
  nginx?: { watch: NginxWatch; log: UnansweredLog };
}

// Move the auction along: UPCOMING, LIVE, FINALIZING, and then CLOSED or VOID.
// Every server does this, PostgreSQL lets one succeed, and all hear about it.
export function startAuctionScheduler({
  bids,
  state,
  connectedForMs,
  nginx,
}: AuctionSchedulerOptions) {
  const auctionId = bids.auction.id;
  let finalizingSince: number | null = null;
  let confirmedIdentity: string | null = null;
  let running = false;

  async function checkAuction() {
    const known = state.get();
    if (!known) return;

    if (known.status === "UPCOMING" || known.status === "LIVE") {
      if (known.status === "LIVE") await checkNginx();
      else nginx?.watch.forgetClockJump(); // harmless before the start
      await moveAuctionIfDue(auctionId);
      return;
    }

    if (known.status !== "FINALIZING") {
      nginx?.watch.stop();
      nginx?.log.stop();
      return;
    }

    if (!nginx) {
      if (bids.unansweredCount() === 0) await closeAuction(auctionId, null);
      return;
    }

    await finishWithProof(nginx, known.endTime);
  }

  // A restarted Nginx has lost the bids it held, and nobody knows which. After a
  // clock jump, nobody knows which arrival times are right.
  async function checkNginx() {
    if (!nginx) return;

    const jump = nginx.watch.clockJump();
    if (jump > 0) {
      await voidAuction(auctionId, `Nginx's clock jumped by ${jump} ms.`);
      return;
    }

    const identity = nginx.watch.identity();
    if (!identity || identity === confirmedIdentity) return;

    if (await rememberNginx(auctionId, identity)) confirmedIdentity = identity;
    else await voidAuction(auctionId, "Nginx restarted during the auction.");
  }

  async function finishWithProof(
    { watch, log }: NonNullable<AuctionSchedulerOptions["nginx"]>,
    endTime: Date
  ) {
    finalizingSince ??= performance.now();
    await checkNginx();

    const proven = await saveEndProof(auctionId, watch.sawEnd(endTime) ? endTime : null);
    const waited = Math.min(performance.now() - finalizingSince, connectedForMs());

    if (!proven && waited >= WAIT_FOR_PROOF_MS) {
      await voidAuction(auctionId, "Nginx was not seen working across the end.");
      return;
    }

    if (waited >= GIVE_UP_MS) {
      await voidAuction(auctionId, "The result could not be proven in time.");
      return;
    }

    // In this order: first nothing is left inside Nginx, then its log is complete.
    if (proven && watch.isDrained() && (await log.isFullyJudged())) {
      await closeAuction(auctionId, watch.identity());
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
