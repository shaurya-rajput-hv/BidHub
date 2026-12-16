import { apiRequest } from "./api";
import type { AuctionResponse } from "../types/auction.types";

export function getAuction(signal?: AbortSignal): Promise<AuctionResponse> {
  return apiRequest<AuctionResponse>("/auction", { signal });
}
