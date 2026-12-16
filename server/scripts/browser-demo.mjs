import "dotenv/config";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import bcrypt from "bcryptjs";

// Separate schema, API, and browser origin; never reopen the normal auction.
const schema = "demo_" + randomUUID().replaceAll("-", "");
const env = process.env;
const db = new pg.Client({host: env.DB_HOST, port: Number(env.DB_PORT || 5432),
  database: env.DB_NAME, user: env.DB_USER, password: env.DB_PASSWORD});
const root = resolve("../client");
const requireClient = createRequire(resolve(root, "package.json"));
const { createServer } = await import(pathToFileURL(requireClient.resolve("vite")));
let api, web, created;
let stop;
const stopped = new Promise(resolve => { stop = resolve; });
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
await db.connect();
try {
  await db.query("CREATE SCHEMA " + schema);
  created = true;
  await db.query("SET search_path TO " + schema);
  await db.query(await readFile("src/infrastructure/database/migrations/001_initial_schema.sql", "utf8"));
  // Use a separate disposable password; no production credentials are copied.
  const password = randomUUID().slice(0, 12);
  const demoHash = await bcrypt.hash(password, 10);
  for (const n of [1, 2]) {
    await db.query("INSERT INTO users(name,email,password_hash) VALUES ($1,$2,$3)",
      ["Bidder " + n, "bidder" + n + "@bidhub.test", demoHash]);
  }
  const { rows: [auction] } = await db.query(
    "INSERT INTO auctions(title,starting_price,minimum_increment,start_time,end_time,status) VALUES ('Demo watch',10000,100,NOW(),NOW()+interval '15 minutes','LIVE') RETURNING id");
  const target = "http://127.0.0.1:43871";
  api = spawn(process.execPath, ["--import","tsx","src/server.ts"], {
    env: {...env, PORT:"43871", PGOPTIONS:"-c search_path="+schema, JWT_SECRET:randomUUID()}, stdio:"inherit"});
  api.once("exit", stop);
  let ready = false;
  for (let i = 0; i < 50 && api.exitCode === null; i++) {
    try { ready = (await (await fetch(target + "/auction")).json()).auction.id === auction.id; } catch {}
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error("Demo API did not start on port 43871.");
  web = await createServer({root, define: {"import.meta.env.VITE_API_URL": JSON.stringify("/api")},
    server: {host:"127.0.0.1", port:5174, strictPort:true, proxy:{
      "/api": {target, rewrite: path => path.slice(4)},
      "/socket.io": {target, ws:true}
    }}});
  await web.listen();
  console.log("Demo: http://127.0.0.1:5174/login — bidder1@bidhub.test and bidder2@bidhub.test — password:", password);
  await stopped;
} finally {
  await web?.close();
  if (api && api.exitCode === null && api.signalCode === null) {
    const exited = once(api, "exit");
    api.kill(); await exited;
  }
  if (created) await db.query("DROP SCHEMA " + schema + " CASCADE");
  await db.end();
}
