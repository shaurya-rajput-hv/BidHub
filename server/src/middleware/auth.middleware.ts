
import type { Response, NextFunction } from "express";
import type { AuthenticatedRequest } from "../modules/auth/auth.types.js";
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

    const decoded = verifyToken(token);

    req.userId = decoded.userId;

    next();
  } catch {
    res.status(401).json({
      message: "Invalid or expired authentication token.",
    });
  }
}
