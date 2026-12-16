
import { Router } from "express";
import { authenticate } from "../../middleware/auth.middleware.js";
import { submitBid } from "./bid.controller.js";

const router = Router();

router.post("/", authenticate, submitBid);

export default router;
