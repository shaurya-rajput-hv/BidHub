
import jwt from "jsonwebtoken";
import { env } from "../../config/env.js";

// Generate a signed token containing the authenticated user's ID.
export function generateToken(userId: string): string {
  return jwt.sign(
    { userId },
    env.JWT_SECRET,
    { expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"] }
  );
}

// Verify the token signature and expiration.
export function verifyToken(token: string): jwt.JwtPayload {
  const decoded = jwt.verify(token, env.JWT_SECRET);

  if (typeof decoded === "string" || typeof decoded.userId !== "string") {
    throw new Error("Invalid token payload");
  }

  return decoded;
}
