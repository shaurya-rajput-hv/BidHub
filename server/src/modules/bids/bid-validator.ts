
import type { QueuedBid } from "../../infrastructure/queue/bid.queue.js";

// Temporary auction state used while validating a batch.
export interface WorkingAuctionState {
  startingPrice: bigint;
  minimumIncrement: bigint;
  highestBid: bigint | null;
  leadingBidderId: string | null;
}

export interface BidValidationResult {
  accepted: boolean;
  rejectionReason: string | null;
}

// Validate one bid and update working state only when accepted.
export function validateAndApplyBid(
  bid: QueuedBid,
  state: WorkingAuctionState
): BidValidationResult {
  const amount = BigInt(bid.amount);

  const minimumNextBid =
    state.highestBid === null
      ? state.startingPrice
      : state.highestBid + state.minimumIncrement;

  if (amount < minimumNextBid) {
    return {
      accepted: false,
      rejectionReason: "BID_TOO_LOW",
    };
  }

  if (
    state.leadingBidderId === bid.user_id &&
    !bid.confirm_self_outbid
  ) {
    return {
      accepted: false,
      rejectionReason: "SELF_OUTBID_CONFIRMATION_REQUIRED",
    };
  }

  // Update temporary state so the next bid sees this accepted bid.
  state.highestBid = amount;
  state.leadingBidderId = bid.user_id;

  return {
    accepted: true,
    rejectionReason: null,
  };
}
