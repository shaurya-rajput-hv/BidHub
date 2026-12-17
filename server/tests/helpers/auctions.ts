import type { Pool } from "pg";

// Create an auction that opens at ₹100 with a ₹1 increment.
export async function createAuction(
  pool: Pool,
  options: { startsIn?: number; endsIn?: number; status?: string } = {}
) {
  const now = Date.now();
  const startTime = new Date(now + (options.startsIn ?? -60_000));
  const endTime = new Date(now + (options.endsIn ?? 600_000));

  const { rows } = await pool.query(
    `INSERT INTO auctions (
       title, starting_price, minimum_increment, start_time, end_time, status
     )
     VALUES ('Test', 10000, 100, $1, $2, $3)
     RETURNING id`,
    [startTime, endTime, options.status ?? "LIVE"]
  );

  return { id: rows[0].id as string, startTime, endTime };
}

export async function createBidders(pool: Pool, count: number) {
  const { rows } = await pool.query(
    `INSERT INTO users (name, email, password_hash)
     SELECT 'Bidder ' || n, gen_random_uuid() || '@bidhub.test', 'not-a-real-hash'
     FROM generate_series(1, $1) AS n
     RETURNING id`,
    [count]
  );

  return rows.map((row) => row.id as string);
}
