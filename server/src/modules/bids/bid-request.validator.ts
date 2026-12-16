
import type { ValidatedBidRequest } from "./bid.types.js";

// Validate the structure and basic fields of an incoming bid request.
export function validateBidRequest(
  body: unknown
):
  | { valid: true; data: ValidatedBidRequest }
  | { valid: false; message: string } {

  if (!body || typeof body !== "object") {
    return { valid: false, message: "Invalid request body." };
  }

  const input = body as Record<string, unknown>;

  if (
    typeof input.amount !== "number" ||
    !Number.isSafeInteger(input.amount) ||
    input.amount <= 0
  ) {
    return {
      valid: false,
      message: "Amount must be a positive safe integer in paise.",
    };
  }

  if (
    typeof input.idempotencyKey !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.idempotencyKey
    )
  ) {
    return {
      valid: false,
      message: "A valid UUID idempotency key is required.",
    };
  }

  if (
    input.confirmSelfOutbid !== undefined &&
    typeof input.confirmSelfOutbid !== "boolean"
  ) {
    return {
      valid: false,
      message: "confirmSelfOutbid must be a boolean.",
    };
  }

  return {
    valid: true,
    data: {
      amount: input.amount,
      idempotencyKey: input.idempotencyKey,
      confirmSelfOutbid: input.confirmSelfOutbid === true,
    },
  };
}
