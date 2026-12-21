import type { IncomingHttpHeaders } from "node:http";

// Which clock says when a bid arrived.
// "node":  this server's own clock. For one server without Nginx.
// "nginx": the time Nginx wrote on the request, so all servers share one clock.
//          Only safe when nobody can reach this server without Nginx.
export type ArrivalClock = "node" | "nginx";

export function parseArrivalClock(value: string | undefined): ArrivalClock {
  if (!value) return "node";
  if (value === "node" || value === "nginx") return value;

  throw new Error(`ARRIVAL_CLOCK must be "node" or "nginx", not "${value}".`);
}

// Nginx's $msec: seconds since 1970 with milliseconds, like 1797526799.990.
const NGINX_TIME = /^\d{10}\.\d{3}$/;

export function parseNginxTime(value: unknown): Date {
  // Never guess the time. A missing header means Nginx is set up wrongly.
  if (typeof value !== "string" || !NGINX_TIME.test(value)) {
    throw new Error("X-Received-At is missing or invalid. Check the Nginx setup.");
  }

  // Removing the dot turns seconds into whole milliseconds.
  return new Date(Number(value.replace(".", "")));
}

export function readArrivalTime(
  headers: IncomingHttpHeaders,
  clock: ArrivalClock
): Date {
  // The header is ignored here, because a user could have written it.
  if (clock === "node") return new Date();

  return parseNginxTime(headers["x-received-at"]);
}
