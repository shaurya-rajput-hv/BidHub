import { apiRequest } from "./api";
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

export function placeBid(amount: number, confirmSelfOutbid: boolean): Promise<BidReply> {
  return apiRequest<BidReply>("/bids", {
    method: "POST",
    body: { amount, confirmSelfOutbid },
  });
}
