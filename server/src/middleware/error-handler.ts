
import type { ErrorRequestHandler } from "express";

// Handles unexpected errors from routes and middleware.
export const errorHandler: ErrorRequestHandler = (
  err,
  _req,
  res,
  _next
) => {
  // The sender's mistake, such as malformed JSON. Nginx sends a bid again after a
  // 500, so it must not get one for this.
  if (err?.status >= 400 && err.status < 500) {
    res.status(err.status).json({ message: "Invalid request." });
    return;
  }

  console.error("Server error:", err);

  res.status(500).json({
    status: "ERROR",
    message: "Internal server error",
  });
};
