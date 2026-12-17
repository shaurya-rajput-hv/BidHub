import { apiRequest } from "./api";
import type { AuctionResponse, BidReply, BidsResponse } from "../types/auction.types";

// Straight from the database, not from a server's copy.
export function getFreshAuction(signal?: AbortSignal): Promise<AuctionResponse> {
  return apiRequest<AuctionResponse>("/auction?fresh=1", { signal });
}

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

export function placeBid(amount: number, confirmSelfOutbid: boolean): Promise<BidReply> {
  return apiRequest<BidReply>("/bids", {
    method: "POST",
    body: { amount, confirmSelfOutbid },
    signal: AbortSignal.timeout(20_000), // the server itself answers within about 15
  });
}
