import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { hashPassword } from "../../modules/auth/password.service.js";

// Fixed credentials for local BidHub demo accounts.
const DEMO_PASSWORD = "BidHubDemo@2026";

const DEMO_USERS = [
  { name: "Auctioneer", email: "auctioneer@bidhub.test", role: "AUCTIONEER" },
  { name: "Bidder One", email: "bidder1@bidhub.test", role: "BIDDER" },
  { name: "Bidder Two", email: "bidder2@bidhub.test", role: "BIDDER" },
  { name: "Bidder Three", email: "bidder3@bidhub.test", role: "BIDDER" },
  { name: "Bidder Four", email: "bidder4@bidhub.test", role: "BIDDER" },
];

const SCHEMA_FILE = new URL(
  "./migrations/multi_server_schema.sql",
  import.meta.url
);

// Create the tables, demo users and one auction. Everything is saved together
// or not at all, and a database that already has tables is never changed.
export async function setupDatabase(pool: Pool) {
  const schema = await readFile(SCHEMA_FILE, "utf8");
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const existing = await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = current_schema()"
    );

    if (existing.rows.length > 0) {
      throw new Error(
        "This database already has tables. Nothing was changed. " +
          "Create a new, empty database and set DB_NAME to it."
      );
    }

    await client.query(schema);

    for (const user of DEMO_USERS) {
      await client.query(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES ($1, $2, $3, $4)`,
        [user.name, user.email, passwordHash, user.role]
      );
    }

    // Opens at ₹100 with a ₹1 increment, for one hour.
    await client.query(
      `INSERT INTO auctions (
         title, description, starting_price, minimum_increment, start_time, end_time
       )
       VALUES ('Vintage watch', 'Demo auction', 10000, 100, now(), now() + interval '1 hour')`
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
