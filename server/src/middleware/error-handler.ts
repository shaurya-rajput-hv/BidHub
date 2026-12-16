
import type { ErrorRequestHandler } from "express";

// Handles unexpected errors from routes and middleware.
export const errorHandler: ErrorRequestHandler = (
  err,
  _req,
  res,
  _next
) => {
  console.error("Server error:", err);

  res.status(500).json({
    status: "ERROR",
    message: "Internal server error",
  });
};
