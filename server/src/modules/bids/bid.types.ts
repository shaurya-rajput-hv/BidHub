
export interface BidRequestInput {
  amount: number;
  idempotencyKey: string;
  confirmSelfOutbid: boolean;
}

export interface ValidatedBidRequest {
  amount: number;
  idempotencyKey: string;
  confirmSelfOutbid: boolean;
}
