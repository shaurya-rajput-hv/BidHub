
import type { Request, Response, NextFunction } from "express";
import { login } from "./auth.service.js";
import { env } from "../../config/env.js";
import { readPool } from "../../infrastructure/database/db.js";
import type { AuthenticatedRequest } from "./auth.types.js";

// POST /auth/login
export async function loginController(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const { email, password } = req.body;

    // Basic request validation.
    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      !email.trim() ||
      !password
    ) {
      res.status(400).json({
        message: "Email and password are required.",
      });
      return;
    }

    const result = await login({ email, password });

    if (!result) {
      res.status(401).json({
        message: "Invalid email or password.",
      });
      return;
    }

    // Store JWT in an HttpOnly cookie, inaccessible to frontend JavaScript.
    res.cookie("token", result.token, {
      httpOnly: true,
      secure: false, // Local HTTP development only.
      sameSite: "lax",
      maxAge: 24 * 60 * 60 * 1000,
      path: "/",
    });

    res.status(200).json({
      message: "Login successful.",
      user: result.user,
    });
  } catch (error) {
    next(error);
  }
}


// GET /auth/me — returns the authenticated user's ID.
export async function getCurrentUser(
  req: AuthenticatedRequest,
  res: Response
) {
  const { rows } = await readPool.query("SELECT email FROM users WHERE id = $1", [req.userId]);
  res.json({
    userId: req.userId,
    email: rows[0]?.email,
  });
}

// POST /auth/logout
export function logoutController(_req: Request, res: Response) {
  res.clearCookie("token", {
    httpOnly: true,
    secure: false,
    sameSite: "lax",
    path: "/",
  });

  res.status(200).json({
    message: "Logout successful.",
  });
}

