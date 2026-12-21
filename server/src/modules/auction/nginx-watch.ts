import http from "node:http";

// Nginx writes the arrival times, so a result is only as good as Nginx was. This
// server asks it for its time again and again, on a new connection each time.
const NORMAL_MS = 1_000;
const NEAR_END_MS = 50;
const NEAR_END_FROM_MS = 10_000; // before the end

// A longer silence across the end may have made an on-time bid look late.
const MAX_SILENCE_MS = 300;
// A bid spends at most 2 seconds in Nginx. See the timeouts in bidhub.conf.
const DRAIN_MS = 2_500;
const MAX_CLOCK_JUMP_MS = 100;

interface Check {
  time: number; // Nginx's clock, in ms
  identity: string; // new after every start of Nginx or its worker
  sentAt: number; // this server's steady timer, which clock changes cannot move
  answeredAt: number;
}

const HEALTH = /^(\d{10})\.(\d{3}) (\S+)$/;

// Not fetch: its connection pool would hide a full queue for new connections.
function askNginx(url: string) {
  return new Promise<Check>((resolve, reject) => {
    const sentAt = performance.now();
    const request = http.get(
      `${url}/internal/health`,
      { agent: false, timeout: 1_000 },
      (response) => {
        let text = "";
        response.on("data", (data) => (text += data));
        response.on("error", reject);
        response.on("end", () => {
          const answer = HEALTH.exec(text);
          if (response.statusCode !== 200 || !answer) {
            reject(new Error(`Nginx answered ${response.statusCode}.`));
            return;
          }
          resolve({
            time: Number(answer[1] + answer[2]),
            identity: answer[3],
            sentAt,
            answeredAt: performance.now(),
          });
        });
      }
    );
    request.on("timeout", () => request.destroy(new Error("Nginx did not answer.")));
    request.on("error", reject);
  });
}

// How far Nginx's clock moved more, or less, than the steady timer can explain.
function clockJump(before: Check, now: Check) {
  const moved = now.time - before.time;
  const least = now.sentAt - before.answeredAt;
  const most = now.answeredAt - before.sentAt;

  return Math.max(least - moved, moved - most, 0);
}

export interface NginxWatchOptions {
  url: string;
  endTime: Date;
}

export function createNginxWatch({ url, endTime }: NginxWatchOptions) {
  let end = endTime.getTime();
  let last: Check | null = null;
  let healthySince = 0; // Nginx's time at the start of the unbroken run of checks
  let jumpedMs = 0;
  let provenEnd: number | null = null; // the end that Nginx was seen working across
  let timer: NodeJS.Timeout;
  let stopped = false;

  function learn(now: Check) {
    const before = last;
    last = now;

    if (!before || before.identity !== now.identity) {
      healthySince = now.time;
      return;
    }

    const jump = clockJump(before, now);
    if (jump > MAX_CLOCK_JUMP_MS) {
      healthySince = now.time;
      jumpedMs = Math.round(jump);
      return;
    }

    if (now.time - before.time > MAX_SILENCE_MS) healthySince = now.time;
    else if (before.time < end && now.time >= end) provenEnd = end;
  }

  async function check() {
    const startedAt = performance.now();

    try {
      learn(await askNginx(url));
    } catch {
      // A silent Nginx shows as a gap between two answers.
    }

    if (stopped) return;
    const every = Date.now() >= end - NEAR_END_FROM_MS ? NEAR_END_MS : NORMAL_MS;
    timer = setTimeout(check, Math.max(0, every - (performance.now() - startedAt)));
  }

  void check();

  return {
    setEnd(time: Date) {
      end = time.getTime();
    },
    // How far the clock jumped, or 0. It is remembered until the auction starts.
    clockJump: () => jumpedMs,
    forgetClockJump() {
      jumpedMs = 0;
    },
    identity: () => last?.identity ?? null,
    // This server saw Nginx working just before and just after this end.
    sawEnd: (time: Date) => provenEnd === time.getTime(),
    // Every bid that Nginx had before the end has come out again.
    isDrained: () =>
      last !== null &&
      performance.now() - last.answeredAt < MAX_SILENCE_MS &&
      last.time - Math.max(end, healthySince) >= DRAIN_MS,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

export type NginxWatch = ReturnType<typeof createNginxWatch>;
