import "dotenv/config";
import { parseArrivalClock } from "../modules/bids/arrival-time.js";

// Validate required environment variables at startup.
const requiredEnv = [
  "DB_HOST",
  "DB_NAME",
  "DB_USER",
  "DB_PASSWORD",
  "JWT_SECRET",
] as const;

for (const key of requiredEnv) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

function readBoolean(key: string) {
  const value = process.env[key] || "false";
  if (value === "true" || value === "false") return value === "true";

  throw new Error(`${key} must be "true" or "false", not "${value}".`);
}

export const env = {
  PORT: Number(process.env.PORT || 3000),
  // By default only this computer can connect, so nobody can go around Nginx
  // and send their own arrival time.
  HOST: process.env.HOST || "127.0.0.1",
  // The address of the page, when it is not the same as the API's.
  CLIENT_ORIGIN: process.env.CLIENT_ORIGIN || "http://localhost:5173",
  // Set to true when the page is opened over HTTPS.
  COOKIE_SECURE: readBoolean("COOKIE_SECURE"),
  DB_HOST: process.env.DB_HOST!,
  DB_PORT: Number(process.env.DB_PORT || 5432),
  DB_NAME: process.env.DB_NAME!,
  DB_USER: process.env.DB_USER!,
  DB_PASSWORD: process.env.DB_PASSWORD!,
  JWT_SECRET: process.env.JWT_SECRET!,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || "1d",
  ARRIVAL_CLOCK: parseArrivalClock(process.env.ARRIVAL_CLOCK),
};
