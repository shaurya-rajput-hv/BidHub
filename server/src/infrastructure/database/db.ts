
import { Pool } from "pg";
import { env } from "../../config/env.js";

// Reuse database connections instead of opening one per query.
export const pool = new Pool({
  host: env.DB_HOST,
  port: env.DB_PORT,
  database: env.DB_NAME,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
});
