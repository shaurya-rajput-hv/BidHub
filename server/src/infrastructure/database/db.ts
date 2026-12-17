import { env } from "../../config/env.js";
import { createPool } from "./create-pool.js";

const connection = {
  host: env.DB_HOST,
  port: env.DB_PORT,
  database: env.DB_NAME,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
};

// Bids have their own connections, so slow page loads cannot hold them up.
export const bidPool = createPool("bid", { ...connection, max: 10 });

// Everything else: login, the auction page and the bid history.
export const readPool = createPool("read", { ...connection, max: 3 });
