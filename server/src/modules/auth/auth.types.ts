import type { Request } from "express";

export type Role = "BIDDER" | "AUCTIONEER";

// What the login token says about the user.
export interface TokenUser {
  userId: string;
  role: Role;
}

export interface AuthenticatedRequest extends Request {
  userId?: string;
  role?: Role;
  cookies: Record<string, string>;
}
