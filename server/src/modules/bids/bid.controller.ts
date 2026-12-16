
import type { Response } from "express";
import type { AuthenticatedRequest } from "../auth/auth.types.js";
import { validateBidRequest } from "./bid-request.validator.js";
import {
  admitBid,
  BidAdmissionError,
} from "./bid-admission.service.js";

export async function submitBid(
  req: AuthenticatedRequest,
  res: Response
) {
  try {
    const validation = validateBidRequest(req.body);

    if (!validation.valid) {
      res.status(400).json({ message: validation.message });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ message: "Authentication required." });
      return;
    }

    const result = await admitBid(req.userId, validation.data);

    if (result.kind === "existing") {
      res.status(200).json({
        message: "This bid request has already been submitted.",
        request: result.request,
      });
      return;
    }

    res.status(202).json({
      message: "Bid request accepted for processing.",
      request: result.request,
    });
  } catch (error) {
    if (error instanceof BidAdmissionError) {
      res.status(error.statusCode).json({ message: error.message });
      return;
    }

    throw error;
  }
}
