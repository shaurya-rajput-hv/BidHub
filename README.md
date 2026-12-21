# BidHub

**A live auction where the last second is fair.**

One item, one countdown, many people bidding at once. When time runs out, the highest bid wins. That sounds simple until 500 people bid in the last few seconds and a server crashes while holding the best one.

BidHub is built around one promise:

> **If we detect a failure that could have changed the winner, we delay the result or void the auction. We never guess.**

This document is the reference for the whole product: what it does, how it decides a winner, how it is built, what happens when parts fail, and where its limits are.

## Contents

1. [What is built](#1-what-is-built)
2. [The product](#2-the-product)
3. [Architecture](#3-architecture)
4. [How the winner is decided](#4-how-the-winner-is-decided)
5. [The life of a bid](#5-the-life-of-a-bid)
6. [Retries: one press, one bid](#6-retries-one-press-one-bid)
7. [Live updates](#7-live-updates)
8. [Ending the auction](#8-ending-the-auction)
9. [When something fails](#9-when-something-fails)
10. [Boundaries](#10-boundaries)
11. [Data](#11-data)
12. [Security](#12-security)
13. [Design decisions](#13-design-decisions)
14. [Run it](#14-run-it)
15. [API](#15-api)
16. [Where things are](#16-where-things-are)

---

## 1. What is built

Everything described here is in the code. Not all of it has been tested:

- ✅ **Built and tested**
- 🧪 **Built, with parts not tested yet**

| Part | State |
|---|---|
| Registering, and bidder numbers | ✅ |
| Fixed bid steps, and the earliest of two equal bids wins | ✅ |
| Keeping on-time bids when servers or the database fail | ✅ |
| Proving a result before announcing it, or voiding it | ✅ |
| A permanent ID for each bid, so retries are safe | ✅ |
| 500 bidders in the last 10 seconds | ✅ |
| Refusing a forged arrival time, and keeping a bid when a retry meets the bid limit or an expired login | ✅ |
| For hot auctions: judging the highest waiting bid first, and reusing Nginx's connections to the servers | 🧪 works, but did not raise the limit for a burst |
| Live prices, countdown, history, logins | 🧪 tested before the last big change, and tried by hand since |
| The page after a lost reply or a refresh | 🧪 |

> **In 147 of 150 test auctions, the right person won or the auction was void.** Almost all of them had a crash, a freeze or a crowd in the last seconds. The other 3 show [a gap we know about](#what-we-accept): if Nginx stalls for less than about 300 ms exactly at the end, an on-time bid can be called late. [TEST_SUITE.md](./TEST_SUITE.md#results-of-20-dec-2026) has all results.

---

## 2. The product

| Who | What they can do |
|---|---|
| **Viewer** | See the item, price, leader, countdown and history. Logged-in viewers get live updates |
| **Bidder** | Register for a bidder number, then bid, raise their own leading bid, and see whether they lead or were outbid |
| **Auctioneer** | End the auction early, with 10 seconds' notice. Cannot bid, so cannot push up the price |

An auction moves in one direction only:

```mermaid
stateDiagram-v2
    [*] --> UPCOMING
    UPCOMING --> LIVE: start time
    LIVE --> FINALIZING: end time
    FINALIZING --> CLOSED: result is confirmed
    LIVE --> VOID: Nginx restarted or its clock jumped
    FINALIZING --> VOID: result cannot be proven
    CLOSED --> [*]
    VOID --> [*]
```

| State | What people see |
|---|---|
| `UPCOMING` | The starting price, when bidding opens, and the register button |
| `LIVE` | The current price, a countdown and the bid form. The leader reads "You are leading with ₹600. The final winner will be declared after the auction ends." In the last minute, the band with the price and the time turns solid green |
| `FINALIZING` | "Bidding has ended. We are processing all bids that arrived on time." The price, leader and history are hidden, because they can still change |
| `CLOSED` | The winner and the final price, or that nobody bid. Whoever lost a tie sees why, for example "That bid reached us 0.2 seconds before yours." |
| `VOID` | No fair result could be confirmed, so nobody has won |

Nothing ever leaves `CLOSED` or `VOID`.

---

## 3. Architecture

```mermaid
flowchart TB
    B["Browsers<br/>React page"]
    N["Nginx, port 8080<br/>the only way in<br/>writes the arrival time"]
    A["Node server A<br/>port 3001"]
    C["Node server B<br/>port 3002"]
    P[("PostgreSQL<br/>judges and saves every bid")]
    L["Log of unanswered bids"]

    B -->|"bids, login, history: HTTP"| N
    B <-->|"live updates: WebSocket"| N
    N --> A
    N --> C
    A -->|"bids to judge"| P
    C -->|"bids to judge"| P
    P -.->|"NOTIFY: every change"| A
    P -.->|"NOTIFY: every change"| C
    N -.->|"bids nobody answered"| L
    L -.->|"judged before closing"| A
    L -.->|"judged before closing"| C
```

| Part | Its job | What it must never do |
|---|---|---|
| **Browser** | Show the auction, send bids | Decide whether a bid is on time |
| **Nginx** | Write the arrival time, pick a server, serve the page | Know anything about auctions |
| **Node server** | Check logins, refuse hopeless bids, queue the rest and send the highest first, update its viewers | Accept a bid by itself |
| **PostgreSQL** | Judge, save and announce every bid. The only source of truth | Talk to browsers |

**Servers never talk to each other.** They meet only in PostgreSQL, so any of them can crash, restart or be added without the others knowing.

Each server opens 9 database connections, kept apart so that one job cannot block another:

| Connections | Used for |
|---|---|
| 5 | Judging bids, and nothing else |
| 3 | Logins, the page, the history, and starting and closing the auction |
| 1 | Listening for announcements, and re-reading the auction every second |

---

## 4. How the winner is decided

### The rules

1. The **highest amount** wins.
2. Same amount: the **earliest arrival** wins.
3. Same amount and same millisecond: the **lowest bidder number** wins.

**Bidder numbers** work like entering an auction hall: the first person to register gets 1, the next gets 2, and so on. Each person has one number per auction, visible to everyone, and it never changes. Registering early only helps when the amount and the millisecond are both equal. It never beats a higher or an earlier bid.

Bidders can read these rules on the auction page, under **How is the winner decided?** The bid history shows arrival times with milliseconds, so anybody can check a tie.

You must register before you can bid. Registering opens before the auction and stays open until it ends.

### What counts

- **Arrival time** is when the whole bid reached Nginx. A bid that arrived on time counts, even if a busy server judges it after the end. A bid stamped exactly at the end is late.
- **"Accepted" means saved.** It is never sent before the bid is in the database.
- **Amounts go in fixed steps:** the starting price plus whole increments.

### How one bid is judged

```mermaid
flowchart TD
    S["A bid reaches PostgreSQL<br/>the auction is locked"] --> K{"Bid ID already saved?"}
    K -->|yes| R["Accepted, as before.<br/>An earlier copy keeps<br/>the earlier time"]
    K -->|no| O{"Auction still open,<br/>and bid on time?"}
    O -->|no| X1["Rejected: too early,<br/>too late or closed"]
    O -->|yes| G{"Registered?"}
    G -->|no| X4["Rejected: not registered"]
    G -->|yes| T{"Amount on a step?"}
    T -->|no| X2["Rejected: not on a step"]
    T -->|yes| H{"At least the<br/>minimum next bid?"}
    H -->|yes| W["Accepted: takes the lead"]
    H -->|no| E{"Equal to the leader,<br/>but arrived earlier?"}
    E -->|yes| W
    E -->|no| X3["Rejected: too low"]
```

### Why fixed steps matter

Say the increment is ₹100 and the price is ₹1,000.

| | Any amount | Fixed steps |
|---|---|---|
| Asha bids first | ₹1,150 | ₹1,200 |
| Ravi bids just after | ₹1,100 | ₹1,100 |
| Ravi happens to be judged first | The minimum becomes ₹1,200, so **Asha is refused and Ravi leads** | The minimum becomes ₹1,200, so **Asha still leads** |

With fixed steps, two different amounts are always at least one increment apart, so a lower bid can never block a higher one. Together with the earliest-arrival rule, **the order of judging no longer matters**.

---

## 5. The life of a bid

### An accepted bid

```mermaid
sequenceDiagram
    actor Bob
    participant N as Nginx
    participant A as Server A
    participant P as PostgreSQL
    participant S as Server B
    actor Alice

    Bob->>N: POST the bid: ID 7f3a, amount 90000
    Note over N: Waits for the whole bid,<br/>then writes the arrival time
    N->>A: Same bid + X-Received-At
    Note over A: On time? Logged in? Bidder?<br/>Under 10 bids a second?<br/>Not below the known price?
    A->>P: Judge this bid
    Note over P: Lock, check, save,<br/>announce, unlock
    P-->>A: Accepted
    A-->>N: 200 ACCEPTED
    N-->>Bob: Your bid is placed
    par To every server
        P-)A: NOTIFY new bid
    and
        P-)S: NOTIFY new bid
    end
    A-)Bob: Live update
    S-)Alice: Live update: outbid
```

### What each part changes

| Hop | What is added or changed |
|---|---|
| Browser | Creates `{ bidId, amount }`, with the amount in paise. The login cookie goes along by itself |
| Nginx | Sets `X-Received-At`, replacing anything the user sent. Removes `/api` from the path. **Never changes the body** |
| Node | Takes the user from the signed cookie, never from the body |
| PostgreSQL | Updates the price, leader and bid count, and adds one row to the history. If an earlier copy of a saved bid arrives, it corrects that row's time |

### Two bids at the same moment

Alice and Bob both bid ₹600 through different servers. The price is ₹500 and the step is ₹100.

```mermaid
sequenceDiagram
    participant A as Server A (Alice)
    participant P as PostgreSQL
    participant B as Server B (Bob)

    A->>P: Judge ₹600
    Note over P: Locked for Alice
    B->>P: Judge ₹600
    Note over B,P: Bob waits for the lock
    P-->>A: Accepted, price is now ₹600
    Note over P: Unlocked, then locked for Bob
    Note over P: Bob is checked against<br/>the new price
    P-->>B: Too low, minimum is ₹700
```

Two servers can never accept a bid against the same price.

### Most bids never reach the database

In a rush, most bids are already too low. Each server keeps a copy of the price and refuses those at once. The copy can be a moment old, but that is safe: **the price only rises**, so a bid that is too low for an old price is too low for the real one. The copy may only refuse. It can never accept. A bid that could still win a tie always goes to the database.

---

## 6. Retries: one press, one bid

Pressing "Place bid" creates **one bid ID**, in the browser, before anything is sent. Every copy of that bid carries the same ID, so it is judged once however often it is sent.

| Event | Bid ID |
|---|---|
| Nginx sends it to another server | Same, and the same arrival time |
| The browser sends it again | Same |
| The page is refreshed while waiting | Same |
| The bidder changes the amount, or bids again after an answer | New |

The browser creates the ID because, if a reply is lost, only the browser can still know it.

### A server freezes and the reply is lost

```mermaid
sequenceDiagram
    actor Asha
    participant N as Nginx
    participant A as Server A
    participant B as Server B
    participant P as PostgreSQL

    Asha->>N: Bid 7f3a, ₹1,600
    Note over N: Arrived 0.2 s before the end
    N->>A: Bid 7f3a
    Note over A: Frozen. No answer
    N->>B: Same bid, same arrival time
    B->>P: Judge 7f3a
    P-->>B: Accepted and saved
    B-->>N: Accepted
    N--xAsha: Reply lost, her wifi dropped
    Note over Asha: Page shows "checking"
    Asha->>N: Bid 7f3a again, now after the end
    N->>B: Bid 7f3a
    B->>P: Judge 7f3a
    Note over P: Already saved
    P-->>B: The first answer: accepted
    B-->>N: Accepted
    N-->>Asha: Your bid is placed
```

### Is the bidder affected?

| Where the first try failed | Effect |
|---|---|
| Before the whole bid reached Nginx | **It can be.** The next try has a later arrival time |
| Inside a server or PostgreSQL | No. The original time is kept, so at most there is a delay |
| The bid was saved, but the reply was lost | No. The next try returns "accepted" |
| Inside Nginx, when it crashed | The auction is void |

We cannot use the browser's own time to rescue the first case. Anyone could change their clock and claim an earlier bid.

**The page never shows "rejected" when we do not know.** It shows "checking" until there is a real answer. Closing the tab during that time loses the message, not the bid.

---

## 7. Live updates

```mermaid
sequenceDiagram
    participant P as PostgreSQL
    participant S as Every server
    participant V as Its viewers

    P-)S: NOTIFY bid 8
    P-)S: NOTIFY bid 9
    Note over S: Collects bids for 100 ms
    S-)V: One update: price, leader, bids 8 and 9
    Note over V: A bid number missing?<br/>Load the auction again
```

| If this happens | It recovers like this |
|---|---|
| A page misses an update | Bid numbers have no gaps, so it notices and reloads |
| A page loses its WebSocket | It asks every 2 seconds and reconnects |
| A server misses an announcement | It reads the auction again every second |
| A server loses its listening connection | It forgets its copy of the price, and reconnects every half second |
| Updates arrive twice or in the wrong order | Every change has a version number, and older ones are ignored |

The countdown follows the server's clock, so a wrong clock on someone's computer does not matter. It is only for display.

---

## 8. Ending the auction

Closing needs proof that no on-time bid is missing.

```mermaid
sequenceDiagram
    participant S as Any server
    participant N as Nginx
    participant L as Log of unanswered bids
    participant P as PostgreSQL

    loop From the start, faster near the end
        S->>N: Are you healthy?
        N-->>S: My time, start ID and worker ID
    end
    Note over S,N: Nginx's clock passes the end
    Note over S,N: 2.5 s of healthy answers,<br/>so every bid inside has come out
    S->>N: Write a test line to the log
    S->>L: Read everything up to that line
    L-->>S: Bids that nobody answered
    S->>P: Judge them with their original time
    alt Everything is proven
        S->>P: Close, and save the winner
        P-)S: NOTIFY closed
    else Something is in doubt
        S->>P: Mark as void
        P-)S: NOTIFY void
    end
```

| What we find | Result |
|---|---|
| Nginx healthy, and every logged bid judged | **Closed** |
| One server or PostgreSQL is down for a while | **Wait**, then close |
| Both servers were down across the end | **Void**, because nobody was watching Nginx |
| The log cannot be written or read, for example because the disk is full | **Wait**, then void |
| Nginx restarted during the auction | **Void** |
| Nginx's clock jumped | **Void** |
| Nginx was silent for over 300 ms across the end | **Void** |
| It cannot be finished within 60 seconds, not counting time when PostgreSQL is down | **Void** |

Any server can do this, so it does not matter if one dies halfway. The proof that Nginx worked across the end is saved, so one server's proof is enough. PostgreSQL lets only one result through. These times are starting values, to be confirmed by tests.

**Ending early** moves the end to 10 seconds from now. It cannot end at once, because Nginx must be watched before the end as well as after it.

---

## 9. When something fails

| What fails | What happens |
|---|---|
| **One server crashes or freezes** | Nginx gives up after 0.7 s and sends its bids to the other one, with their original time |
| **All servers crash** | Nginx writes the bids to its log. They are judged when a server is back. If no server was running across the end: void |
| **PostgreSQL is away** | The log holds the bids, and the result is late |
| **Nginx crashes during the auction** | Void. It restarts at once for the next auction |
| **Nginx freezes across the end** | Void |
| **Nginx's clock jumps** | Void |
| **The log cannot be written** | Never closes without it. Void after 60 s |
| **A reply is lost** | The page sends the same bid ID again and gets the real answer |
| **A server's queue is full** | The other server takes the bid, or the log does. Never "rejected" |
| **A live update is lost** | Repaired within about 2 s |
| **The closing server dies** | Another one closes |

Every row except the queue and the live update was tested in the last seconds of an auction. [TEST_SUITE.md](./TEST_SUITE.md#results-of-20-dec-2026) has the results.

---

## 10. Boundaries

### How much it can handle

Measured on 20 Dec 2026: two servers on one laptop (Apple M2, 8 GB), without a real network. The first target was 500 bidders in the last 10 seconds. The goal now is **one very hot auction**, far above that. The row about the same instant was measured again with the [scenarios](#see-it-fail-and-recover) after the latest changes. The others are older.

| | Comfortable | Where it bends or breaks |
|---|---|---|
| Bids in the last second | 10,000, all answered within 121 ms | Limit not reached |
| Bids at the same instant, 0.3 s before the end | 3,000, all answered within 411 ms | **At 4,000, some are stamped late or never get in. At 5,000 the auction becomes void** |
| Bids after a huge burst | | For about 30 seconds after 10,000 bids at one instant, even 3,000 can cause a void |
| Accepted bids on one auction * | About 2,200 a second | Above that, bids wait |
| Live viewers * | 5,000, updated within 300 ms | Limit not reached |

\* Measured before bid IDs and closing checks were added.

### Growing

| More of this | What to do |
|---|---|
| Viewers, or bids that are too low | Add servers. No code change expected |
| Accepted bids on **one** auction | Adding servers does **not** help. They all wait for the same lock, and more of them made it slower. Use a faster database machine, or judge bids in batches |
| Auctions at the same time | A code change. Servers run one auction today |

### What we accept

No version of this design can fix these, so we say so openly:

- A bid that never reaches Nginx, for example because the bidder's internet failed.
- An Nginx stall of under about 300 ms right at the end, which is too short to detect. We tried 200 ms: the highest bidder was told "bidding has ended", and someone else won.
- An earlier stall or small clock change that swaps the order of two equal bids.
- Losing PostgreSQL's disk. There is one database and no copy.
- Nginx is a single point of failure. While it is down, nobody can bid.

### Not part of this version

- **Planned for later:** several auctions at once, and real sign-up. Today there is one auction, with users created in advance.
- **Not planned:** payments, item listings, admin screens, and extra time for late bids.

### Still to be decided

- Whether fixed steps and void auctions are allowed. Both are built.

---

## 11. Data

```mermaid
erDiagram
    users ||--o{ bids : places
    auctions ||--o{ bids : has
    users |o--o{ auctions : "leads or wins"
    users ||--o{ participants : registers
    auctions ||--o{ participants : has

    users {
        uuid id PK
        text name
        text email UK
        text password_hash
        text role "BIDDER or AUCTIONEER"
    }
    auctions {
        uuid id PK
        text title
        bigint starting_price
        bigint minimum_increment
        timestamptz start_time
        timestamptz end_time
        text status
        bigint highest_bid
        uuid leading_bidder_id FK
        int leading_bidder_number
        timestamptz leading_received_at
        bigint bid_count
        bigint version
        uuid winner_id FK
        text nginx_identity "which Nginx took the bids"
        boolean end_proven
        text void_reason
    }
    bids {
        uuid auction_id PK, FK
        bigint bid_number PK
        uuid user_id FK
        uuid bid_id "unique for each user"
        bigint amount
        timestamptz received_at "arrival time"
    }
    participants {
        uuid auction_id PK, FK
        uuid user_id PK, FK
        int bidder_number "1, 2, 3 in order of registering"
    }
```

- **`auctions`** holds the current state. Every bid locks its auction's row.
- **`bids`** holds accepted bids only, numbered 1, 2, 3 without gaps. Rows are never removed. Only the time can change, to that of an earlier copy of the same bid.
- **`participants`** holds the bidder numbers. Registering has its own lock, so it never holds up bids.
- **The judging rules** are the function `judge_bid` in the database's schema.
- **Money** is whole paise, so nothing is ever rounded: `50000` is ₹500.

---

## 12. Security

| Risk | Protection |
|---|---|
| Faking an earlier arrival time | Nginx replaces the header on bids and removes it everywhere else under `/api`, and servers accept connections only from this computer |
| Bidding as someone else | The user comes from a signed login cookie that page scripts cannot read |
| The auctioneer raising the price | Only the `BIDDER` role may bid |
| One person flooding the auction | 10 bids a second for each user, on each server |
| Stolen passwords | Stored only as bcrypt hashes |
| Logins in the log of unanswered bids | Only the account that runs Nginx can open `nginx/logs`. It is never served and never committed |

**Before using it as a real website:** use HTTPS and set `COOKIE_SECURE=true`, give every server the same `JWT_SECRET`, replace the demo users, and add a limit on login attempts, which does not exist yet.

---

## 13. Design decisions

| We chose | Instead of | Because | The price we pay |
|---|---|---|---|
| PostgreSQL judges, under a lock | Judging in a server's memory | One correct order, and any server may die | One auction's bids are judged one at a time |
| Nginx writes the arrival time | Each server's or browser's clock | One clock that users cannot change | Nobody may reach a server directly |
| The reply is the final answer | "Received", with the result later | The bidder knows at once | The request stays open until judged |
| A price copy that may only refuse | Asking the database every time | In a 2,000-bid rush, few bids need the database | It must never be trusted to accept |
| PostgreSQL's `NOTIFY` | Redis or a message queue | Nothing extra to run, and only saved bids are announced | Messages can be lost, so servers re-read every second |
| 100 ms grouping of updates | One message for each bid | 50 quick bids become a few messages | Viewers see a bid slightly later |
| One Nginx, and void when in doubt | Two Nginx servers | Two disagreeing entry points are harder to trust | Nginx is a single point of failure |
| Void | Naming the most likely winner | A wrong winner is worse than no winner | Some auctions end without a winner |

---

## 14. Run it

You need Node.js 22.18 or newer, PostgreSQL 13 or newer, and Nginx (`brew install nginx`).

```bash
# 1. Install
(cd server && npm install)
(cd client && npm install)

# 2. Set up a new, empty database. One from an older version does not work
createdb bidhub
cd server
cp .env.example .env        # fill in DB_NAME, DB_USER, DB_PASSWORD and JWT_SECRET
npm run db:setup

# 3. Start two servers behind Nginx
npm run cluster             # http://127.0.0.1:8080
```

Log in with the password `BidHubDemo@2026`:

| User | Role |
|---|---|
| `bidder1@bidhub.test` to `bidder4@bidhub.test` | Bidder |
| `auctioneer@bidhub.test` | Auctioneer |

**For development,** run `npm run dev` in `server` and in `client`, and open `http://localhost:5173`.

### Try a whole auction

Run `npm run demo` in `server`. Every start adds a new one-hour auction. Use a separate browser, or a private window, for each person, because one browser holds one login.

1. Log in as `bidder1` and press **Register for this auction**. You are bidder #1.
2. Do the same as `bidder2` in a private window. You are bidder #2.
3. Bid from both. Each page shows the new price, and the other one says "You were outbid".
4. Type an amount between two steps, such as ₹150.50. The page does not let you send it.
5. Log in as `auctioneer` in a third browser and press **End auction**. Bidding stops after 10 seconds.
6. About 3 seconds later, every page shows the same winner.

To see a void auction, stop only Nginx while bidding is open: `kill -9 $(cat ../nginx/bidhub.pid)`. It restarts by itself, and the page shows "No result".

### See it fail, and recover

Send a burst of bids or break something, and watch in the terminal who wins. Each scenario starts its own temporary database, two servers and Nginx, so the demo and your data are not touched. Stop the demo first, or it slows the result down. A referee works out the right winner from Nginx's own record and compares.

```bash
cd server
npm test                                   # the rules for the winner, in 2 seconds
npm run scenario                           # list all scenarios
npm run scenario -- stuck-winner           # an earlier equal bid is stuck while a later one leads
npm run scenario -- spike --bids 5000      # everybody bids at the same instant
npm run scenario -- same-time              # equal bids in the same millisecond
npm run scenario -- slow-database --delay 600
npm run scenario -- nginx-stall --delay 400
npm run scenario -- random --rounds 5      # random traffic and failures. Repeat one with --seed
```

Change the traffic of any scenario with `--bids`, `--when 30s|10s|1s|instant` and `--amounts different|few|same|rising`. The scenarios do not resend bids like the page does.

### See it survive a crash

Run these in `server`, each in its own terminal:

| Command | What it does |
|---|---|
| `npm run demo` | Starts everything with a new one-hour auction |
| `npm run demo:bids` | Two people bid every second. Shows which server answered |
| `npm run demo:crash` | Crashes one server. Bidding continues, and it returns after 15 seconds |

### If it does not start

| Message | What to do |
|---|---|
| `createdb` is not found | Use its full path, such as `/Library/PostgreSQL/19/bin/createdb` |
| "This database does not have the new tables" | Run `npm run db:setup` on a new database, and set `DB_NAME` to it |
| "This database already has tables" | Setup never changes an existing database. Use an empty one |
| `password authentication failed` | Check `DB_USER` and `DB_PASSWORD` in `server/.env` |
| `EADDRINUSE`, or "Port … is in use" | It is already running somewhere else |
| "Nginx was not found" | Install it, or set `NGINX_BIN` to its path |

[`server/.env.example`](./server/.env.example) explains every setting. Servers read the auction when they start, so restart all of them after adding a new one.

---

## 15. API

Through Nginx, every path starts with `/api`. Amounts are in paise.

| Request | Who | Answer |
|---|---|---|
| `POST /auth/login` | Everyone | Sets the login cookie |
| `POST /auth/logout`, `GET /auth/me` | Logged in | |
| `GET /auction` | Everyone | The auction and the server's time. `?fresh=1` reads the database |
| `GET /auction/:id/bids?limit=10&before=31` | Everyone | Accepted bids, newest first |
| `GET /auction/:id/registration` | Bidders | `{ bidderNumber }`, or `null` |
| `POST /auction/:id/registration` | Bidders | Registers. Again returns the same number. `409` after the end |
| `POST /auction/:id/bids` | Registered bidders | The final result |
| `POST /auction/:id/end` | Auctioneer | `202`: bidding ends in 10 seconds. `409` if it is not live |
| `GET /health` | Everyone | `200`, or `503` without the database |

**A bid and its answers**

```
POST /api/auction/<auction ID>/bids
{ "bidId": "<a new UUID>", "amount": 90000 }

200  { "status": "ACCEPTED", "amount": 90000, "minimumNextBid": 100000, ... }
200  { "status": "REJECTED", "reason": "BID_TOO_LOW", "minimumNextBid": 100000, ... }
502, 503, 504     may or may not be saved: send the same bidId again
```

| Reason | Meaning |
|---|---|
| `BID_TOO_LOW` | Below the minimum next bid |
| `TOO_EARLY`, `TOO_LATE`, `AUCTION_CLOSED` | Bidding was not open |
| `NOT_ON_STEP` | The amount is between two steps |
| `NOT_REGISTERED` | Register for this auction first |
| `BID_ID_REUSED` | This ID belongs to a bid with another amount or auction |

A resent bid carries the header `X-Bid-Resent: 1`. Without it, a late bid is refused before its ID is looked up.

Other codes: `400` invalid, `401` not logged in, `403` wrong role, `429` too many bids.

**WebSocket messages:** `auction:update` (new bids), `auction:status` (started, ended, or a new end), `auction:closed` (the result, `CLOSED` or `VOID`).

---

## 16. Where things are

| Path | What |
|---|---|
| [`nginx/bidhub.conf`](./nginx/bidhub.conf) | The front door |
| [`server/src/modules/bids/`](./server/src/modules/bids) | Checking and queueing bids, and reading the log of unanswered ones |
| [`001_initial_schema.sql`](./server/src/infrastructure/database/migrations/001_initial_schema.sql) | The tables, and `judge_bid`, which decides |
| [`server/src/modules/auction/`](./server/src/modules/auction) | Registering, starting, ending, watching Nginx, closing, and the history |
| [`server/src/modules/auth/`](./server/src/modules/auth) | Logins and roles |
| [`server/src/infrastructure/`](./server/src/infrastructure) | Database connections, the tables, announcements and live updates |
| [`server/scripts/`](./server/scripts) | Running everything together, and the demo |
| [`client/src/`](./client/src) | The page |
| [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md) | What was built, and what is left |
| [`TEST_SUITE.md`](./TEST_SUITE.md) | Everything that must be proven. There is no automated test code in the repository yet |
