export interface BidRequest {
  amount: number; // paise
  confirmSelfOutbid: boolean;
}

// Check the shape of a bid sent by the browser.
export function validateBidRequest(
  body: unknown
): { valid: true; data: BidRequest } | { valid: false; message: string } {
  if (!body || typeof body !== "object") {
    return { valid: false, message: "Invalid request body." };
  }

  const { amount, confirmSelfOutbid } = body as Record<string, unknown>;

  if (
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount <= 0
  ) {
    return {
      valid: false,
      message: "Amount must be a positive safe integer in paise.",
    };
  }

  if (confirmSelfOutbid !== undefined && typeof confirmSelfOutbid !== "boolean") {
    return { valid: false, message: "confirmSelfOutbid must be a boolean." };
  }

  return {
    valid: true,
    data: { amount, confirmSelfOutbid: confirmSelfOutbid === true },
  };
}
