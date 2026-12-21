import "dotenv/config";
import pg from "pg";

// Add a fresh one-hour auction. The servers use the newest one, so older
// auctions and their bids stay in the database.
export async function createAuction() {
  const { DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD } = process.env;
  const db = new pg.Client({
    host: DB_HOST,
    port: Number(DB_PORT || 5432),
    database: DB_NAME,
    user: DB_USER,
    password: DB_PASSWORD,
  });

  await db.connect();
  try {
    await db.query(
      `INSERT INTO auctions (
         title, description, image_url, starting_price, minimum_increment, start_time, end_time
       )
       VALUES ('Vintage watch', 'Demo auction', '/vintage-watch.jpg', 10000, 100, now(), now() + interval '1 hour')`
    );
  } finally {
    await db.end();
  }
}
