// Two people bid in turns through Nginx, once a second, so you can watch what
// happens when a server crashes. Start `npm run demo` first.
const API = "http://127.0.0.1:8080/api";
const PASSWORD = "BidHubDemo@2026";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function login(email) {
  const response = await fetch(`${API}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!response.ok) throw new Error(`Could not log in as ${email} (${response.status}).`);

  return response.headers.getSetCookie()[0].split(";")[0];
}

// Nginx lists every server it tried: "127.0.0.1:3002, 127.0.0.1:3001".
function describeServers(header) {
  const ports = (header ?? "").split(", ").map((address) => address.split(":").at(-1));
  const answered = ports.pop();

  return ports.length > 0
    ? `${ports.join(", ")} is down, so server ${answered} answered`
    : `server ${answered}`;
}

const bidders = [];
let minimum;
let auctionId;

try {
  for (const n of [3, 4]) {
    bidders.push({ name: `Bidder ${n}`, cookie: await login(`bidder${n}@bidhub.test`) });
  }
  const { auction } = await (await fetch(`${API}/auction`)).json();
  minimum = auction.minimumNextBid;
  auctionId = auction.id;

  for (const { cookie } of bidders) {
    const response = await fetch(`${API}/auction/${auctionId}/registration`, {
      method: "POST",
      headers: { cookie },
    });
    if (!response.ok) throw new Error(`Could not register (${response.status}).`);
  }
} catch (error) {
  console.error("Start the demo first with `npm run demo`.", error.message);
  process.exit(1);
}

const count = { sent: 0, answered: 0 };
process.once("SIGINT", () => {
  console.log(`\n${count.answered} of ${count.sent} bids got an answer.`);
  process.exit(0);
});

for (let i = 0; ; i++) {
  const { name, cookie } = bidders[i % 2];
  const amount = minimum;
  count.sent++;

  try {
    const response = await fetch(`${API}/auction/${auctionId}/bids`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({ bidId: crypto.randomUUID(), amount }),
    });
    const server = describeServers(response.headers.get("x-answered-by"));

    if (response.status >= 500) {
      console.log(`${name}  ₹${amount / 100}  NO ANSWER (the server crashed with this bid)`);
    } else {
      const reply = await response.json();
      count.answered++;
      console.log(
        `${name}  ₹${amount / 100}  ${reply.status ?? response.status}` +
          `${reply.reason ? ` (${reply.reason})` : ""}  ${server}`
      );

      if (["TOO_LATE", "AUCTION_CLOSED"].includes(reply.reason)) {
        console.log(`The auction has ended. ${count.answered} of ${count.sent} bids got an answer.`);
        break;
      }
      minimum = reply.minimumNextBid ?? minimum;
    }
  } catch {
    console.log(`${name}  ₹${amount / 100}  NO ANSWER (is the demo still running?)`);
  }

  await wait(1_000);
}
