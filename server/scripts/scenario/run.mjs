import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";
import { findWinner, startSystem } from "./system.mjs";

// npm run scenario            lists the scenarios
// npm run scenario -- spike --bids 4000

const WHEN = { "30s": 30_000, "10s": 10_000, "1s": 1_000, instant: 0 };
const AMOUNTS = ["different", "few", "same", "rising"];

// Moments are in ms from the end: -500 is half a second before it.
const freeze = (i, from, to) => [
  { at: from, text: `Server ${i + 1} freezes`, run: (s) => s.servers[i].kill("SIGSTOP") },
  { at: to, text: `Server ${i + 1} wakes up`, run: (s) => s.servers[i].kill("SIGCONT") },
];
const freezeNginx = (from, to) => [
  { at: from, text: "Nginx freezes", run: (s) => s.nginxWorkers().forEach((pid) => process.kill(pid, "SIGSTOP")) },
  { at: to, text: "Nginx wakes up", run: (s) => s.nginxWorkers().forEach((pid) => process.kill(pid, "SIGCONT")) },
];
const databaseAway = (from, to) => [
  { at: from, text: "PostgreSQL crashes", run: (s) => s.postgres.crash() },
  { at: to, text: "PostgreSQL is back", run: (s) => s.postgres.start() },
];
// Something else holds the auction's row, so every bid has to wait for it.
const slowDatabase = (from, to, ms) => [{
  at: from, text: `PostgreSQL gets slow: the auction is locked for ${ms} ms at a time`,
  async run(s) {
    const until = s.end + to;
    const client = await s.postgres.pool.connect();
    try {
      while (Date.now() < until) {
        await client.query("BEGIN");
        await client.query("SELECT 1 FROM auctions WHERE id = $1 FOR UPDATE", [s.auctionId]);
        await sleep(ms);
        await client.query("COMMIT");
        await sleep(5);
      }
    } finally {
      client.release();
    }
  },
}];

const SCENARIOS = {
  calm: { about: "1,500 bids in the last 10 seconds, nothing fails", bids: 1_500, when: "10s" },
  rush: { about: "5,000 bids in the last second", bids: 5_000, when: "1s" },
  spike: { about: "4,000 bids at the same instant, just before the end", bids: 4_000, when: "instant", orVoid: true },
  "same-time": {
    about: "1,000 equal bids that Nginx gets in the same few milliseconds",
    bids: 1_000, when: "instant", amounts: "same", connectFirst: true, sendAt: -1_500, events: () => freezeNginx(-1_550, -1_350),
  },
  "stuck-winner": {
    about: "The earlier of two equal bids is stuck. The later one leads until the end", bids: 2, stuck: true,
    events: () => freeze(0, -900, 1_500),
  },
  "server-killed": {
    about: "2,000 bids in the last second, and one server is killed", bids: 2_000, when: "1s",
    events: () => [{ at: -500, text: "Server 1 is killed", run: (s) => s.servers[0].kill("SIGKILL") }],
  },
  "server-frozen": { about: "2,000 bids in the last second, and one server freezes", bids: 2_000, when: "1s", events: () => freeze(0, -700, 4_000) },
  "both-frozen": {
    about: "Both servers freeze for 1.5 s. The bids go to Nginx's log", bids: 1_000, when: "instant", sendAt: -2_400,
    events: () => [...freeze(0, -2_500, -700), ...freeze(1, -2_500, -700)],
  },
  "database-away": { about: "PostgreSQL crashes for 3 seconds across the end", bids: 2_000, when: "1s", events: () => databaseAway(-600, 2_400) },
  "slow-database": {
    about: "PostgreSQL gets slow (--delay, default 300 ms)", bids: 2_000, when: "1s", delay: 300, orVoid: true,
    events: ({ delay }) => slowDatabase(-1_000, 2_000, delay),
  },
  "nginx-stall": {
    about: "Nginx freezes across the end (--delay, default 200 ms). Known gap below 300 ms", bids: 200, when: "instant", delay: 200,
    amounts: "different", sendAt: -60, orVoid: true, events: ({ delay }) => freezeNginx(-80, delay - 80),
  },
  "nginx-crash": {
    about: "Nginx's worker crashes during the auction", bids: 500, when: "1s", mustVoid: true,
    events: () => [{ at: -500, text: "Nginx's worker is killed", run: (s) => s.nginxWorkers().forEach((pid) => process.kill(pid, "SIGKILL")) }],
  },
  "nginx-full": {
    about: "2,000 bids at once, but Nginx may only have 400 connections", bids: 2_000, when: "instant", orVoid: true,
    system: { nginxConnections: 400 },
  },
  "low-memory": { about: "4,000 bids at once, and the servers have only 64 MB", bids: 4_000, when: "instant", orVoid: true, system: { serverMemoryMb: 64 } },
  "disk-full": {
    about: "The disk for Nginx's log is full. Takes 75 seconds", bids: 500, when: "1s", mustVoid: true, system: { smallLogDisk: true },
    events: () => [{
      at: -2_000, text: "The log's disk (4 MB, in memory) is filled",
      run(s) {
        for (let i = 0, size = 1024 * 1024; size >= 1; i++) {
          try { writeFileSync(join(s.folder, `logs/filler-${i}`), Buffer.alloc(size)); } catch {
            rmSync(join(s.folder, `logs/filler-${i}`), { force: true });
            size = Math.floor(size / 2);
          }
          if (i > 200) break;
        }
      },
    }],
  },
};

// Pick one of each for a random round.
const FAILURES = {
  nothing: () => [],
  "server killed": SCENARIOS["server-killed"].events,
  "server frozen": SCENARIOS["server-frozen"].events,
  "both servers frozen": SCENARIOS["both-frozen"].events,
  "database away": SCENARIOS["database-away"].events,
  "slow database": () => slowDatabase(-1_000, 2_000, 300),
  "Nginx frozen before the end": () => freezeNginx(-900, -750),
};

function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rupees = (paise) => `₹${(paise / 100).toLocaleString("en-IN")}`;
const name = (bid) => `#${bid.bidder.number} with ${rupees(bid.amount)}`;
const clock = (ms) => `${ms < 0 ? "-" : "+"}${(Math.abs(ms) / 1000).toFixed(2)} s`;
const say = (end, text) => console.log(`  ${clock(Date.now() - end).padStart(9)}  ${text}`);

function planBids({ bids: count, when, amounts = "few", sendAt = -300, stuck }, system, random) {
  const make = (bidder, amount, at) => ({ bidId: randomUUID(), bidder, amount, at, token: system.token(bidder) });
  if (stuck) return [make(system.bidders[4], 60_000, -500), make(system.bidders[1], 60_000, -300)];

  const span = WHEN[when];
  const order = Array.from({ length: count }, (_, i) => i);
  if (amounts === "different") order.sort(() => random() - 0.5);
  return order.map((position, i) => {
    const step = { different: position, few: Math.floor(random() * 20), same: 0, rising: i }[amounts];
    const at = span ? Math.round(-span + (i / count) * (span - 30)) : sendAt;
    return make(system.bidders[i % system.bidders.length], 60_000 + step * 100, at);
  });
}

async function runScenario(scenario, random) {
  const { bids: count, events = () => [], system: settings = {} } = scenario;
  console.log("  Starting PostgreSQL, two servers and Nginx…");
  const system = await startSystem({ bidders: scenario.stuck ? 10 : Math.min(count, 5_000), ...settings });
  const onInterrupt = () => void system.stop().finally(() => process.exit(130));
  process.once("SIGINT", onInterrupt);

  try {
    const pool = system.postgres.pool;
    const planned = planBids(scenario, system, random);
    const lead = Math.max(0, ...planned.map((bid) => -bid.at)) + 4_000;
    const end = (system.end = await system.endIn(lead));
    await sleep(1_500); // both servers read the new end
    if (scenario.stuck) await aimAtServer1(system);

    const timers = events(scenario).map((event) => setTimeout(async () => {
      say(end, `⚡ ${event.text}`);
      try { await event.run(system); } catch (error) { say(end, `⚡ That did not work: ${error.message}`); }
    }, end + event.at - Date.now()));

    const replies = new Map();
    const shares = Array.from({ length: Math.min(4, planned.length) }, () => []);
    planned.forEach((bid, i) => shares[i % shares.length].push({ ...bid, bidder: undefined, sendAt: end + bid.at }));
    const workers = shares.map((bids) => new Worker(new URL("./sender.mjs", import.meta.url), {
      workerData: { url: system.url, auctionId: system.auctionId, bids, connectFirst: scenario.connectFirst },
    }).on("message", (reply) => replies.set(reply.bidId, reply)));

    say(end, `${count.toLocaleString("en-IN")} bids are ready. The auction ends in ${((end - Date.now()) / 1000).toFixed(1)} s`);
    const row = await watch(system, end, replies);
    timers.forEach(clearTimeout);
    for (let i = 0; i < 50 && replies.size < planned.length; i++) await sleep(100);
    await Promise.all(workers.map((worker) => worker.terminate()));
    await sleep(300); // Nginx writes its record every 200 ms

    return report(scenario, system, row, planned, [...replies.values()]);
  } finally {
    process.off("SIGINT", onInterrupt);
    await system.stop();
  }
}

// Nginx takes turns when both servers are idle. After server 2, it is server 1's turn.
async function aimAtServer1(system) {
  for (let i = 0; i < 10; i++) {
    const response = await fetch(`${system.url}/api/auction/${system.auctionId}/bids`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `token=${system.token(system.bidders[9])}` },
      body: JSON.stringify({ bidId: randomUUID(), amount: 10_000 + i * 100 }),
    });
    await response.arrayBuffer();
    if (response.headers.get("x-answered-by")?.endsWith(String(system.ports[1]))) return;
  }
}

// Print every change until there is a result.
async function watch(system, end, replies) {
  let last = "";
  for (;;) {
    const row = await system.postgres.pool.query({
      text: `SELECT status, highest_bid::bigint::text AS amount, leading_bidder_number AS number, bid_count::int AS saved,
               leading_received_at AS at, start_time, end_time, void_reason
             FROM auctions WHERE id = $1`,
      values: [system.auctionId], query_timeout: 1_000,
    }).then(({ rows }) => rows[0], () => null);

    const leader = row?.number ? `#${row.number} leads with ${rupees(row.amount)}, arrived ${clock(row.at - end)}` : "no bids yet";
    const text = row ? `${row.status.padEnd(10)} ${leader}` : "PostgreSQL does not answer";
    if (text !== last) say(end, `${text}${row ? ` · ${replies.size} answered, ${row.saved} saved` : ""}`);
    last = text;

    if (row && ["CLOSED", "VOID"].includes(row.status)) return row;
    if (Date.now() > end + 90_000) return row ?? { status: "NO RESULT" };
    await sleep(100);
  }
}

function report(scenario, system, row, planned, replies) {
  const record = system.record();
  const right = row.start_time && findWinner(record, row.start_time.getTime(), row.end_time.getTime());
  const isRight = row.status === "CLOSED" &&
    (right ? row.number === right.bidder.number && Number(row.amount) === right.amount : row.number === null);
  const times = replies.filter((r) => r.http).map((r) => r.ms).sort((a, b) => a - b);
  const at = (share) => times[Math.min(times.length - 1, Math.floor(times.length * share))] ?? "-";
  const count = (test) => replies.filter(test).length;
  const sameMoment = right ? record.filter((b) => b.amount === right.amount && b.at === right.at).length : 0;
  const senderLate = Math.max(0, ...replies.map((r) => r.lateBy));

  console.log(`
  Sent            ${planned.length} bids. Nginx received ${record.length}, ${record.filter((b) => b.at >= row.end_time).length} of them after the end
  Answers         ${count((r) => r.status === "ACCEPTED")} accepted, ${count((r) => r.status === "REJECTED")} refused, ${count((r) => r.http === 429)} too many, ${count((r) => r.http >= 500)} not confirmed, ${count((r) => r.http === 0) + planned.length - replies.length} no answer
  Needed a retry  ${record.filter((b) => b.tries.includes(",")).length} bids
  Answer time     half within ${at(0.5)} ms, 99% within ${at(0.99)} ms, slowest ${at(1)} ms${senderLate > 100 ? `\n  Careful         this computer sent some bids ${senderLate} ms late` : ""}
  Announced       ${row.status === "CLOSED" ? (row.number ? `#${row.number} with ${rupees(row.amount)}` : "no winner") : `${row.status}${row.void_reason ? `: ${row.void_reason}` : ""}`}
  Referee         ${right ? `${name(right)}, arrived ${clock(right.at - row.end_time)}${sameMoment > 1 ? `. ${sameMoment} equal bids had this millisecond, so the lowest number wins` : ""}` : "no valid bid"}`);

  // A wrong winner is the worst result, also where a void was expected.
  let ok = isRight;
  let verdict = isRight ? "✅ RIGHT WINNER" : "❌ WRONG WINNER";
  if (row.status === "VOID") [ok, verdict] = [!!(scenario.orVoid || scenario.mustVoid), "⚪ VOID: nobody wins, because the result could not be proven"];
  else if (row.status !== "CLOSED") [ok, verdict] = [false, "❌ NO RESULT"];
  else if (isRight && scenario.mustVoid) [ok, verdict] = [false, "❌ RIGHT WINNER, but it should have been void"];

  // The referee only knows Nginx's record. Say it when that record left bids out.
  const stamped = new Map(record.map((b) => [b.bidId, b.at]));
  const leftOut = planned.filter((b) => !(stamped.get(b.bidId) < row.end_time));
  if (leftOut.length > 0) {
    const best = leftOut.reduce((a, b) => (b.amount > a.amount ? b : a));
    const beaten = row.status === "CLOSED" && best.amount > Number(row.amount ?? 0);
    console.log(`  Left out        ${leftOut.length} bids were sent before the end, but Nginx got them too late or never`);
    if (isRight && beaten) verdict = `⚠️  KNOWN GAP: right by Nginx's record, but ${name(best)} was sent ${-best.at} ms before the end and did not count`;
  }
  if (scenario.stuck && !record.some((b) => b.tries.includes(","))) [ok, verdict] = [false, "❌ The bid did not get stuck, so this showed nothing. Run it again"];
  console.log(`\n  ${verdict}\n`);
  return { ok, verdict };
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    bids: { type: "string" }, when: { type: "string" }, amounts: { type: "string" },
    delay: { type: "string" }, rounds: { type: "string" }, seed: { type: "string" },
  },
});
const [chosen] = positionals;
const number = (key) => {
  if (values[key] === undefined) return undefined;
  const value = Number(values[key]);
  if (!Number.isInteger(value) || value < 1) throw new Error(`--${key} must be a whole number above 0.`);
  return value;
};
const pick = (key, allowed) => {
  if (values[key] !== undefined && !allowed.includes(values[key])) throw new Error(`--${key} must be one of: ${allowed.join(", ")}`);
  return values[key];
};

function help() {
  console.log("\nSee who wins when something goes wrong. Each one takes about 10 to 20 seconds.\n\n  npm run scenario -- <name>\n");
  for (const [key, { about }] of Object.entries(SCENARIOS)) console.log(`  ${key.padEnd(15)} ${about}`);
  console.log(`  ${"random".padEnd(15)} Random traffic with a random failure (--rounds, --seed)
  ${"all".padEnd(15)} Every scenario, one after the other

Change the traffic:
  --bids 8000                        how many
  --when 30s | 10s | 1s | instant    how close together
  --amounts different | few | same | rising
  --delay 400                        for slow-database and nginx-stall, in ms
`);
}

async function main() {
  if (chosen !== "random" && chosen !== "all" && !Object.hasOwn(SCENARIOS, chosen ?? "")) {
    help();
    if (chosen) process.exitCode = 1;
    return;
  }

  const changes = Object.fromEntries(Object.entries({
    bids: number("bids"), delay: number("delay"),
    when: pick("when", Object.keys(WHEN)), amounts: pick("amounts", AMOUNTS),
  }).filter(([, value]) => value !== undefined));

  const seed = number("seed") ?? Math.floor(Math.random() * 1e6) + 1;
  const random = seededRandom(seed);
  const any = (list) => list[Math.floor(random() * list.length)];
  const plans = chosen === "random"
    ? Array.from({ length: number("rounds") ?? 3 }, (_, i) => {
        const [failure, when, amounts] = [any(Object.keys(FAILURES)), any(["10s", "1s", "instant"]), any(AMOUNTS)];
        const bids = any([500, 1_000, 2_000]);
        return [`random ${i + 1}`, { about: `${bids} bids, ${when}, ${amounts} amounts, ${failure}`, bids, when, amounts, orVoid: true, events: FAILURES[failure], ...changes }];
      })
    : (chosen === "all" ? Object.keys(SCENARIOS) : [chosen]).map((key) => [key, { ...SCENARIOS[key], ...changes }]);

  const results = [];
  for (const [key, scenario] of plans) {
    console.log(`\n▶ ${key}: ${scenario.about}${chosen === "random" ? ` (seed ${seed})` : ""}${Object.keys(changes).length ? `\n  Changed: ${JSON.stringify(changes)}` : ""}\n`);
    results.push([key, await runScenario(scenario, random)]);
  }
  if (results.length > 1) {
    console.log("Summary\n");
    for (const [key, { verdict }] of results) console.log(`  ${key.padEnd(15)} ${verdict}`);
    console.log();
  }
  if (results.some(([, { ok }]) => !ok)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`\n${error.message}\n`);
  process.exitCode = 1;
});
