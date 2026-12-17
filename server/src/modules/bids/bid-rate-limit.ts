import type { RequestHandler } from "express";
import type { AuthenticatedRequest } from "../auth/auth.types.js";

const MAX_BIDS = 10;
const WINDOW_MS = 1_000;
const CLEANUP_INTERVAL_MS = 60_000;

// Count each user's bids in the last second. The count is kept on this server
// only, so a user can reach the limit once on every server.
export function createBidLimiter(now: () => number = () => performance.now()) {
  const recentBids = new Map<string, number[]>();
  let lastCleanup = now();

  function forgetInactiveUsers(time: number) {
    for (const [userId, times] of recentBids) {
      if (time - times[times.length - 1] >= WINDOW_MS) recentBids.delete(userId);
    }
  }

  return {
    // True when the bid may go in. A refused bid does not count, so the user can
    // bid again as soon as an earlier bid is a second old.
    allow(userId: string) {
      const time = now();

      if (time - lastCleanup >= CLEANUP_INTERVAL_MS) {
        lastCleanup = time;
        forgetInactiveUsers(time);
      }

      const times = (recentBids.get(userId) ?? []).filter(
        (bidTime) => time - bidTime < WINDOW_MS
      );
      const allowed = times.length < MAX_BIDS;

      if (allowed) times.push(time);
      recentBids.set(userId, times);

      return allowed;
    },
    userCount: () => recentBids.size,
  };
}

// Use it after authenticate, because it counts by user.
export function limitBids(): RequestHandler {
  const limiter = createBidLimiter();

  return (req: AuthenticatedRequest, res, next) => {
    if (!limiter.allow(req.userId!)) {
      res.status(429).set("Retry-After", "1").json({
        message: "Not placed: too many bids. Wait a second and try again.",
      });
      return;
    }

    next();
  };
}
