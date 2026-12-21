export type AuctionStatus = "UPCOMING" | "LIVE" | "FINALIZING" | "CLOSED" | "VOID";

export interface AuctionBidder {
  id: string;
  name: string;
  number: number; // from registering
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
  startingPrice: number;
  minimumIncrement: number;
  currentPrice: number;
  minimumNextBid: number;
  leadingBidder: AuctionBidder | null;
  version: number; // rises when the price or the leader changes
  bidCount: number; // also the number of the newest bid
}

// WebSocket message "auction:update".
export interface AuctionUpdate {
  currentPrice: number;
  minimumNextBid: number;
  leadingBidder: AuctionBidder | null;
  version: number;
  bidCount: number;
  newBids: AuctionBid[]; // oldest first
}

// WebSocket message "auction:closed".
export interface AuctionClosed {
  status: "CLOSED" | "VOID"; // VOID: nobody can prove who won
  winner: AuctionBidder | null;
  finalPrice: number | null;
}

export type BidRejectionReason =
  | "TOO_EARLY"
  | "TOO_LATE"
  | "AUCTION_CLOSED"
  | "NOT_REGISTERED"
  | "NOT_ON_STEP"
  | "BID_TOO_LOW"
  | "BID_ID_REUSED";

// The final result of a bid.
export type BidReply =
  | { status: "ACCEPTED"; amount: number }
  | {
      status: "REJECTED";
      reason: BidRejectionReason;
      highestBid?: number | null;
      minimumNextBid?: number;
    };

export interface AuctionResponse {
  auction: Auction;
}

export interface BidsResponse {
  bids: AuctionBid[]; // newest first
}
