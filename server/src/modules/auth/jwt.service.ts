import jwt from "jsonwebtoken";
import { env } from "../../config/env.js";
import type { TokenUser } from "./auth.types.js";

// Create a signed token that says who the user is and what they may do.
export function generateToken({ userId, role }: TokenUser): string {
  return jwt.sign({ userId, role }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"],
  });
}

// Check the signature, the expiry and the contents. Tokens from before roles
// existed are refused, so those users log in again.
export function verifyToken(token: string, at = new Date()): TokenUser {
  const decoded = jwt.verify(token, env.JWT_SECRET, {
    clockTimestamp: Math.floor(at.getTime() / 1_000),
  });

  if (
    typeof decoded === "string" ||
    typeof decoded.userId !== "string" ||
    (decoded.role !== "BIDDER" && decoded.role !== "AUCTIONEER")
  ) {
    throw new Error("Invalid token payload");
  }

  return { userId: decoded.userId, role: decoded.role };
}
