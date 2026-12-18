# BidHub

BidHub is a real-time auction: a React page, two or more Node.js servers behind Nginx, and a PostgreSQL database.

Many people can bid in the last second, on any server, and there is always one correct winner.

## How it works

```
Browsers ──► Nginx ──► Server A ──┐
                  └──► Server B ──┴──► PostgreSQL
```

1. **Nginx** writes the arrival time on every request and sends it to the less busy server.
2. **A server** refuses bids that are late or clearly too low. It sends the others to PostgreSQL, five at a time.
3. **PostgreSQL** decides. One SQL statement l  ocks the auction's row, checks the bid, saves it and announces it. Only PostgreSQL can accept a bid.
4. **The bidder** gets the final result as the reply to the request.
5. **Every server** hears the announcement and tells its own viewers over WebSocket.

### The rules

| Rule | Why |
|---|---|
| A bid is on time if it **arrived** before the end. When it is judged does not matter | A busy server cannot make a bid late |
| "Accepted" is sent only after the bid is saved | An accepted bid is never lost |
| A server's copy of the price may only refuse a bid | The copy can be a moment old. The price only rises, so a refusal is still right |
| When the waiting list is full, the lowest bid leaves | A possible winner is never refused |
| The auction closes when every running server has answered its bids, at least 3 seconds after the end | An on-time bid on another server is not forgotten |

### The life of an auction

`UPCOMING` → `LIVE` → `FINALIZING` → `CLOSED`

Any server can make each change, and PostgreSQL lets only one succeed. Each server writes "I'm alive" to the database every second. One that is silent for 5 seconds is not waited for.

### What people see

| Who | On the page |
|---|---|
| Everyone | The price, the highest bidder, a countdown and the bid history, all updated live |
| A bidder | Whether they lead or were outbid, buttons that fill in an amount, and a question before raising their own bid |
| The auctioneer | A button to end the auction early, instead of the bid form |

The countdown follows the server's clock, so a wrong clock on someone's computer does not matter. It is only for display: the server decides whether a bid is on time.

### When something breaks

| What | Result |
|---|---|
| A server crashes | Nginx uses the other one. Saved bids are safe. The page checks bids that got no reply, and sends them again if they can still win |
| A server crashes at the very end | Bids waiting in its memory are lost if it is too late to send them again |
| PostgreSQL is away for a few seconds | Servers keep the bids and their arrival times, and try again for 15 seconds |
| A WebSocket breaks | The page asks every 2 seconds until it is back |
| Nginx or PostgreSQL stays down | Bidding stops. There is only one of each |

## Run it

You need Node.js 22.18 or newer and PostgreSQL 13 or newer. Two servers also need Nginx (`brew install nginx`).

**1. Install**

```bash
(cd server && npm install)
(cd client && npm install)
```

**2. Set up the database**

```bash
createdb bidhub                 # a new, empty database
cd server
cp .env.example .env            # fill in DB_USER, DB_PASSWORD and JWT_SECRET
npm run db:setup
```

If `createdb` is not found on a Mac, use its full path, such as `/Library/PostgreSQL/19/bin/createdb -h localhost -U postgres bidhub`.

This creates the tables, one auction that runs for an hour, and these users. The password of each is `BidHubDemo@2026`.

| User | Can |
|---|---|
| `bidder1@bidhub.test` to `bidder4@bidhub.test` | Bid |
| `auctioneer@bidhub.test` | End the auction early |

**3. Start it** in one of two ways:

```bash
# Two servers behind Nginx: http://127.0.0.1:8080
cd server && npm run cluster

# Or one server for development, in two terminals: http://localhost:5173
cd server && npm run dev
cd client && npm run dev
```

In development, use `localhost:5173` and not `127.0.0.1:5173`. Port 3000 is the API and only shows data.

Servers use the newest auction. To run the same one again, stop the servers, run this SQL, and start them:

```sql
BEGIN;
DELETE FROM bids;
DELETE FROM servers;
UPDATE auctions SET status = 'UPCOMING', start_time = now(), end_time = now() + interval '1 hour',
  highest_bid = NULL, leading_bidder_id = NULL, winner_id = NULL, bid_count = 0;
COMMIT;
```

### Demo

Run these in `server`, each in its own terminal:

| Command | What it does |
|---|---|
| `npm run demo` | Adds a new one-hour auction and starts two servers and Nginx at `http://127.0.0.1:8080` |
| `npm run demo:bids` | Two people bid once a second. Each line shows which server answered |
| `npm run demo:crash` | Crashes server 3002, or `npm run demo:crash 3001`. It starts again after 15 seconds, and bidding continues on the other one |

Stop it with Ctrl+C or by closing the terminal. Older auctions and their bids stay in the database.

### If it does not start

| Message | What to do |
|---|---|
| "This database does not have the new tables" | `DB_NAME` points to an old or empty database. Create a new one, set `DB_NAME` to it and run `npm run db:setup` |
| "This database already has tables" | Setup never changes an existing database. Use a new, empty one |
| `password authentication failed` | Check `DB_USER` and `DB_PASSWORD` in `server/.env` |
| `EADDRINUSE` | The server is already running in another terminal |
| "Nginx was not found" | Install Nginx, or set `NGINX_BIN` to its path |

### Settings

They are in `server/.env`, and [`.env.example`](./server/.env.example) explains each one. For a real website:

- Use HTTPS in Nginx, and set `COOKIE_SECURE=true`.
- Keep `HOST=127.0.0.1` and `ARRIVAL_CLOCK=nginx`. If people can reach a server without Nginx, they can send a fake arrival time.
- Give every server the same `JWT_SECRET`.
- Replace the demo users. Their password is public.
- Add a limit on login attempts. There is none yet.

The page finds the API through `VITE_API_URL` when it is built. `npm run cluster` sets it to `/api`.

## Tests

| Command | What it does |
|---|---|
| `npm test` in `server` | Runs the real servers on a temporary PostgreSQL, including crashes and a database outage. The Nginx tests are skipped if Nginx is not installed |
| `npm run test:load` in `server` | Sends 2,000 bids in the last second through Nginx. Needs Nginx |
| `npm test` in `client` | Checks the live page's rules, the countdown and the recovery from lost replies |
| `npm run typecheck` in `server`, `npm run lint` in `client` | Check the code |

`NGINX_BIN` can point to Nginx if it is not in your `PATH`.

### Load test results

500 users sent 2,000 bids in about a second to two servers. Everything ran on one laptop, so these numbers do not include a real network.

| | Normal | One server killed |
|---|---|---|
| Half of the bids answered within | 1 ms | 1 ms |
| 99% answered within | 24-30 ms | 31 ms |
| All answered within | 29-39 ms | 40 ms |
| Bids without an answer | 0 | 2 |
| Right winner, no gaps in the history | Yes | Yes |

About 110 bids were accepted in each run. Most of the others were refused from memory, without asking PostgreSQL.

## API

Amounts are whole paise: `50000` is ₹500.00. Through Nginx, every path starts with `/api`.

| Request | Who | Answer |
|---|---|---|
| `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | Everyone, logged in, logged in | The login is an HttpOnly cookie |
| `GET /auction` | Everyone | The auction, from memory, with the server's time for the countdown. `?fresh=1` reads the database |
| `GET /auction/:id/bids?limit=10&before=31` | Everyone | Accepted bids, newest first |
| `POST /bids` with `{ amount, confirmSelfOutbid }` | Bidders | The final result |
| `POST /auction/:id/end` | The auctioneer | `202`, or `409` if it is not live |
| `GET /health` | Everyone | `200`, or `503` without the database |

`POST /bids` answers `200` with `status` `ACCEPTED`, or `REJECTED` and a `reason`:

| Reason | Meaning |
|---|---|
| `BID_TOO_LOW` | Below the minimum |
| `HIGHER_BID_WAITING` | The server is full and higher bids are waiting |
| `SELF_OUTBID_CONFIRMATION_REQUIRED` | You already lead. Send `confirmSelfOutbid: true` to raise your own bid |
| `TOO_EARLY`, `TOO_LATE`, `AUCTION_CLOSED` | Bidding was not open |

Other codes: `400` invalid bid, `401` not logged in, `403` not a bidder, `429` more than 10 bids in a second, `503` not confirmed (the bid may have been saved).

WebSocket messages, through Socket.IO and for logged-in users:

| Message | When |
|---|---|
| `auction:update` | New bids, grouped for 100 ms |
| `auction:status` | Bidding started or ended |
| `auction:closed` | The result is final |

## Where things are

| Path | What |
|---|---|
| [`nginx/bidhub.conf`](./nginx/bidhub.conf) | The front door |
| [`server/src/modules/bids/judge-bid.ts`](./server/src/modules/bids/judge-bid.ts) | The SQL statement that decides |
| [`server/src/modules/bids/bid.service.ts`](./server/src/modules/bids/bid.service.ts) | The waiting list, the checks from memory and the retries |
| [`server/src/modules/auction/`](./server/src/modules/auction) | Starting, ending and closing the auction, and the history |
| [`server/src/infrastructure/database/control-connection.ts`](./server/src/infrastructure/database/control-connection.ts) | Announcements, the copy of the price and "I'm alive" |
| [`server/src/infrastructure/database/migrations/`](./server/src/infrastructure/database/migrations) | The tables |
| [`client/src/pages/AuctionPage.tsx`](./client/src/pages/AuctionPage.tsx) | The auction page |
| [`client/src/components/`](./client/src/components) | Its parts: the bid form, the countdown, the history and the dialogs |
| [`client/src/hooks/useAuction.ts`](./client/src/hooks/useAuction.ts) | Loads the auction and keeps it live |
| [`client/src/lib/recover-bid.ts`](./client/src/lib/recover-bid.ts) | What happens when a reply is lost |

## Limits

- One auction at a time. Servers read it when they start.
- Each server uses 9 database connections.
- The bid limit counts per server, so with two servers a user can send up to 20 bids a second.
