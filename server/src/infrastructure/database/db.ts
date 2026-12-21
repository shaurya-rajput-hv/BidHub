import { env } from "../../config/env.js";
import { createPool } from "./create-pool.js";

export const connection = {
  host: env.DB_HOST,
  port: env.DB_PORT,
  database: env.DB_NAME,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
};

// Bids have their own connections, so slow page loads cannot hold them up.
// Bids wait for the same auction row, so more connections do not judge faster: in
// the load test, the slowest reply took 30-39 ms with 5, 37-57 ms with 10 and
// 49-58 ms with 20.
// The two time limits notice a database that has stopped answering altogether.
export const bidPool = createPool("bid", {
  ...connection,
  max: 5,
  connectionTimeoutMillis: 1_000,
  query_timeout: 3_000, // Nginx has long sent the bid elsewhere by then
});

// Everything else: login, the auction page and the bid history.
export const readPool = createPool("read", { ...connection, max: 3 });
