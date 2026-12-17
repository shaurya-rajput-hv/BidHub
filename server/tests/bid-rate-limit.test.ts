import assert from "node:assert/strict";
import { test } from "node:test";
import { createBidLimiter } from "../src/modules/bids/bid-rate-limit.js";

test("the 11th bid in a second is refused, and only for that user", () => {
  let time = 0;
  const limiter = createBidLimiter(() => time);

  for (let i = 0; i < 10; i++) {
    time = i * 50; // 0 to 450 ms
    assert.equal(limiter.allow("alice"), true);
  }

  time = 900;
  assert.equal(limiter.allow("alice"), false);
  assert.equal(limiter.allow("bob"), true);

  // Her first bid is now a second old, so there is room for exactly one more.
  time = 1_000;
  assert.equal(limiter.allow("alice"), true);
  assert.equal(limiter.allow("alice"), false);
});

test("any one second contains at most 10 bids, even from a constant flood", () => {
  let time = 0;
  const limiter = createBidLimiter(() => time);
  const allowed: number[] = [];

  for (time = 0; time < 5_000; time++) {
    if (limiter.allow("script")) allowed.push(time);
  }

  assert.equal(allowed.length, 50);
  allowed.forEach((start) => {
    const inWindow = allowed.filter((t) => t >= start && t < start + 1_000);
    assert.ok(inWindow.length <= 10);
  });
});

test("users who stopped bidding are forgotten", () => {
  let time = 0;
  const limiter = createBidLimiter(() => time);

  for (let i = 0; i < 1_000; i++) limiter.allow(`user-${i}`);
  assert.equal(limiter.userCount(), 1_000);

  time = 60_000;
  limiter.allow("alice");
  assert.equal(limiter.userCount(), 1);
});
