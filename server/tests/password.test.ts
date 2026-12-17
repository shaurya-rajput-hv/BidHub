import assert from "node:assert/strict";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { test } from "node:test";
import {
  hashPassword,
  verifyPassword,
} from "../src/modules/auth/password.service.js";

// Created with the previous package, bcryptjs.
const OLD_HASH =
  "$2b$12$l.E/MgF8ABLOoOjt3Dc57OcoAL779PA7csoZdHJBIYNtfrTfxdA8G";

test("passwords stored by bcryptjs still work", async () => {
  assert.equal(await verifyPassword("BidHubDemo@2026", OLD_HASH), true);
  assert.equal(await verifyPassword("wrong", OLD_HASH), false);
});

test("a new hash accepts only its own password", async () => {
  const hash = await hashPassword("secret");

  assert.equal(await verifyPassword("secret", hash), true);
  assert.equal(await verifyPassword("Secret", hash), false);
});

test("ten logins at once do not freeze the server", async () => {
  const delay = monitorEventLoopDelay({ resolution: 1 });

  delay.enable();
  await Promise.all(
    Array.from({ length: 10 }, () => verifyPassword("wrong", OLD_HASH))
  );
  delay.disable();

  // bcryptjs froze for about 1,000 ms here. The limit leaves room for slow machines.
  const longestFreezeMs = delay.max / 1e6;
  assert.ok(longestFreezeMs < 250, `froze for ${longestFreezeMs.toFixed(0)} ms`);
});
