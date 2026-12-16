export type AuctionStatus = "UPCOMING" | "LIVE" | "FINALIZING" | "CLOSED";

export interface AuctionBidder {
  id: string;
  name: string;
}

export interface AuctionBid {
  id: string;
  amount: number;
  bidder: AuctionBidder;
  admittedAt: string;
  sequenceNumber: string;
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

export interface AuctionResponse {
  auction: Auction;
}
