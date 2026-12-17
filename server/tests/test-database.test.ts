import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";

let db: TestDatabase;

before(async () => {
  db = await startTestDatabase();
});

after(async () => {
  await db?.stop();
});

test("creates a table and reads a row back", async () => {
  await db.pool.query("CREATE TABLE notes (body TEXT NOT NULL)");
  await db.pool.query("INSERT INTO notes (body) VALUES ('hello')");

  const { rows } = await db.pool.query("SELECT body FROM notes");

  assert.deepEqual(rows, [{ body: "hello" }]);
});

test("each test database starts empty", async () => {
  const other = await startTestDatabase();

  try {
    const { rows } = await other.pool.query(
      "SELECT to_regclass('notes') IS NULL AS missing"
    );

    assert.equal(rows[0].missing, true);
  } finally {
    await other.stop();
  }
});
