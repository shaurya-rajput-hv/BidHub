
import type { Socket } from "socket.io";
import { verifyToken } from "../../modules/auth/jwt.service.js";

// Authenticate socket connections using the existing JWT cookie.
export function authenticateSocket(
  socket: Socket,
  next: (error?: Error) => void
) {
  try {
    const cookieHeader = socket.handshake.headers.cookie;

    if (!cookieHeader) {
      throw new Error("Authentication required.");
    }

    const cookies = Object.fromEntries(
      cookieHeader.split(";").map((cookie) => {
        const separatorIndex = cookie.indexOf("=");

        return [
          cookie.slice(0, separatorIndex).trim(),
          decodeURIComponent(cookie.slice(separatorIndex + 1).trim()),
        ];
      })
    );

    const token = cookies.token;

    if (!token) {
      throw new Error("Authentication required.");
    }

    const decoded = verifyToken(token);

    socket.data.userId = decoded.userId;

    next();
  } catch {
    next(new Error("Authentication failed."));
  }
}
