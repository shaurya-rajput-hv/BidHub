import { Router } from "express";
import {
  loginController,
  getCurrentUser,
  logoutController
} from "./auth.controller.js";
import { authenticate } from "../../middleware/auth.middleware.js";

const router = Router();

// Public route: login.
router.post("/login", loginController);

// Protected route: requires a valid JWT cookie.
router.get("/me", authenticate, getCurrentUser);

// Protected route: logout and clear the authentication cookie.
router.post("/logout", authenticate, logoutController);

export default router;                                      