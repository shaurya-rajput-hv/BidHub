
import type { Response, NextFunction } from "express";
import type { AuthenticatedRequest, Role } from "../modules/auth/auth.types.js";
import { verifyToken } from "../modules/auth/jwt.service.js";
// Protect routes by requiring a valid JWT in the HttpOnly cookie.
export function authenticate(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const token = req.cookies?.token;

    if (!token) {                     
      res.status(401).json({
        message: "Authentication required.",
      });
      return;
    }

    // A bid's login must have been valid when the bid arrived: a retry takes time.
    const decoded = verifyToken(token, res.locals.receivedAt);

    req.userId = decoded.userId;
    req.role = decoded.role;

    next();
  } catch {
    res.status(401).json({
      message: "Invalid or expired authentication token.",
    });
  }
}

// Allow only one role. Use it after authenticate.
export function requireRole(role: Role, message: string) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (req.role !== role) {
      res.status(403).json({ message });
      return;
    }

    next();
  };
}
