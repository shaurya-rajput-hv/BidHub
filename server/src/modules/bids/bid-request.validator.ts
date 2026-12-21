export interface BidRequest {
  bidId: string;
  amount: number; // paise
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value);

// Check the shape of a bid sent by the browser.
export function validateBidRequest(
  body: unknown
): { valid: true; data: BidRequest } | { valid: false; message: string } {
  if (!body || typeof body !== "object") {
    return { valid: false, message: "Invalid request body." };
  }

  const { bidId, amount } = body as Record<string, unknown>;

  if (!isUuid(bidId)) {
    return { valid: false, message: "bidId must be a UUID." };
  }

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

  return { valid: true, data: { bidId: bidId.toLowerCase(), amount } };
}
