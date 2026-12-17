export type AuctionStatus = "UPCOMING" | "LIVE" | "FINALIZING" | "CLOSED";

export interface AuctionBidder {
  id: string;
  name: string;
}

export interface AuctionBid {
  bidNumber: number;
  amount: number;
  bidder: AuctionBidder;
  receivedAt: string;
}

export interface AuctionCountdown {
  serverTime: string;
  endTime: string;
  remainingMilliseconds: number;
}

export interface Auction {
  id: string;
  title: string;
  description: string;
  imageUrl: string | null;
  currentPrice: number;
  leadingBidder: AuctionBidder | null;
  status: AuctionStatus;
  minimumNextBid: number;
  countdown: AuctionCountdown;
  bidHistory: AuctionBid[];
}

export type BidRejectionReason =
  | "TOO_EARLY"
  | "TOO_LATE"
  | "AUCTION_CLOSED"
  | "BID_TOO_LOW"
  | "HIGHER_BID_WAITING"
  | "SELF_OUTBID_CONFIRMATION_REQUIRED";

// The final result of a bid.
export type BidReply =
  | { status: "ACCEPTED"; amount: number }
  | { status: "REJECTED"; reason: BidRejectionReason; minimumNextBid?: number };

export interface AuctionResponse {
  auction: Auction;
}
