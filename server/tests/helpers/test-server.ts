import { spawn } from "node:child_process";
import { once } from "node:events";
import type { TestDatabase } from "./test-database.js";
import { findFreePort } from "./free-port.js";

export const DEMO_PASSWORD = "BidHubDemo@2026";
export const JWT_SECRET = "test-secret";

export interface TestServer {
  url: string;
  output: () => string;
  login: (email: string) => Promise<string>;
  stop: () => Promise<void>;
  kill: () => Promise<void>; // like a crash
  freeze: () => void; // stops working without closing anything
  resume: () => void;
}

// Start the real server in its own process, connected to the test database.
export async function startTestServer(
  db: TestDatabase,
  settings: Record<string, string> = {}
): Promise<TestServer> {
  const port = await findFreePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    env: {
      ...process.env,
      PORT: String(port),
      DB_HOST: db.config.host,
      DB_PORT: String(db.config.port),
      DB_NAME: db.config.database,
      DB_USER: db.config.user,
      DB_PASSWORD: db.config.password,
      JWT_SECRET,
      JWT_EXPIRES_IN: "1h",
      ARRIVAL_CLOCK: "node",
      ...settings,
    },
  });
  const exited = once(child, "exit");
  let output = "";

  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));

  async function stop() {
    child.kill();
    await exited;
  }

  for (let i = 0; !output.includes("server running"); i++) {
    if (child.exitCode !== null || i === 200) {
      await stop();
      throw new Error(`The server did not start:\n${output}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return {
    url,
    stop,
    async kill() {
      child.kill("SIGKILL");
      await exited;
    },
    freeze: () => void child.kill("SIGSTOP"),
    resume: () => void child.kill("SIGCONT"),
    output: () => output,
    // Returns the cookie for later requests.
    async login(email) {
      const response = await fetch(`${url}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: DEMO_PASSWORD }),
      });

      if (!response.ok) throw new Error(`Login failed: ${response.status}`);
      return response.headers.getSetCookie()[0].split(";")[0];
    },
  };
}
