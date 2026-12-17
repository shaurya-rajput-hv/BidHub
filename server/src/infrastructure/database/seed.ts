
import bcrypt from "bcrypt";
import { readPool } from "./db.js";

// Fixed credentials for local BidHub demo accounts.
const DEMO_PASSWORD = "BidHubDemo@2026";

const users = [
  { name: "Auctioneer", email: "auctioneer@bidhub.test" },
  { name: "Bidder One", email: "bidder1@bidhub.test" },
  { name: "Bidder Two", email: "bidder2@bidhub.test" },
  { name: "Bidder Three", email: "bidder3@bidhub.test" },
  { name: "Bidder Four", email: "bidder4@bidhub.test" },
];

async function seedUsers() {
  try {
    for (const user of users) {
      const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 12);

      // Avoid creating duplicate accounts when the seed runs again.
      await readPool.query(
        `INSERT INTO users (name, email, password_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (email) DO NOTHING`,
        [user.name, user.email, passwordHash]
      );
    }

    console.log("Demo users seeded successfully.");
  } catch (error) {
    console.error("Failed to seed users:", error);
    process.exitCode = 1;
  } finally {
    await readPool.end();
  }
}

seedUsers();
