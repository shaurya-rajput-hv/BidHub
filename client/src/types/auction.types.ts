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

export interface Auction {
  id: string;
  title: string;
  description: string | null;
  imageUrl: string | null;
  status: AuctionStatus;
  startTime: string;
  endTime: string;
  serverTime: string; // when the server sent this
  currentPrice: number;
  minimumNextBid: number;
  leadingBidder: AuctionBidder | null;
  bidCount: number; // also the number of the newest bid
}

// WebSocket message "auction:update".
export interface AuctionUpdate {
  currentPrice: number;
  minimumNextBid: number;
  leadingBidder: AuctionBidder | null;
  bidCount: number;
  newBids: AuctionBid[]; // oldest first
}

// WebSocket message "auction:closed".
export interface AuctionClosed {
  winner: AuctionBidder | null;
  finalPrice: number | null;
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

export interface BidsResponse {
  bids: AuctionBid[]; // newest first
}
