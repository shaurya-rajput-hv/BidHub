import { apiRequest } from "./api";
import type { AuctionResponse, BidReply } from "../types/auction.types";

export function getAuction(signal?: AbortSignal): Promise<AuctionResponse> {
  return apiRequest<AuctionResponse>("/auction", { signal });
}

export function placeBid(amount: number, confirmSelfOutbid: boolean): Promise<BidReply> {
  return apiRequest<BidReply>("/bids", {
    method: "POST",
    body: { amount, confirmSelfOutbid },
  });
}
