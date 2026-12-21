import { apiRequest } from "./api";
import type { PendingBid } from "../lib/pending-bid";
import type { AuctionResponse, BidReply, BidsResponse } from "../types/auction.types";

export function getAuction(signal?: AbortSignal): Promise<AuctionResponse> {
  return apiRequest<AuctionResponse>("/auction", { signal });
}

// Ten bids, newest first. With `before`, the ten that came before that bid.
export function getBids(
  auctionId: string,
  before?: number,
  signal?: AbortSignal,
): Promise<BidsResponse> {
  const query = before === undefined ? "" : `?before=${before}`;
  return apiRequest<BidsResponse>(`/auction/${auctionId}/bids${query}`, { signal });
}

// `resent`: this bid may have arrived before, so it can be accepted after the end.
export function placeBid(
  { auctionId, bidId, amount }: PendingBid,
  resent: boolean,
): Promise<BidReply> {
  return apiRequest<BidReply>(`/auction/${auctionId}/bids`, {
    method: "POST",
    headers: resent ? { "X-Bid-Resent": "1" } : undefined,
    body: { bidId, amount },
    signal: AbortSignal.timeout(5_000), // Nginx answers within about 2
  });
}

const registrationPath = (auctionId: string) => `/auction/${auctionId}/registration`;

export function getRegistration(auctionId: string, signal?: AbortSignal) {
  return apiRequest<{ bidderNumber: number | null }>(registrationPath(auctionId), { signal });
}

// Registering again returns the same number.
export function register(auctionId: string) {
  return apiRequest<{ bidderNumber: number }>(registrationPath(auctionId), { method: "POST" });
}
