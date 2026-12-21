# Test suite

Every test BidHub must pass to be consistent and accurate. The tests that exist as code are `npm test` and `npm run scenario` in `server`; the rest is a specification. The new approach was tested on 20 Dec 2026: see [Results](#results-of-20-dec-2026). A test marked **-** has never been run. [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) says which tests belong to which step.

## How to test

- **Use the real system:** real Nginx with the real configuration, two real servers, and a temporary PostgreSQL. Never use a real database.
- **Send requests to Nginx,** like a browser does. Check only what people can see: the answers, the winner and the saved history.
- **Freeze as well as kill.** A frozen process keeps accepting connections, and that is the harder case.
- **See each test fail first.** A test that has never failed proves little.

**Last result:** **New: …** was measured on 20 Dec 2026 on the new approach. Everything else is from before it, and says little about today's code.

**Now: …** was measured on 20 Dec 2026 on today's code, once unless it says otherwise.

**Run these again, unless they say "Now":** after those results we changed the order of judging (highest waiting bid first), made Nginx reuse its connections, and changed the waiting screen. Every "New: Pass" about judging, failures or load has to be confirmed.

**Known gap** means we expect this test to show a weakness. It measures how bad it is, and does not count as a pass.

### Kinds of test

| Kind | What it answers | Where |
|---|---|---|
| Unit | Is one rule right? No server needed | Q1 to Q4, J1 to J3 |
| Database | Does `judge_bid` pick the right leader in any order? | J4 to J6, P1 to P6, P8 to P10, P13 |
| Two parts together | What if the connection between them breaks? | N |
| Whole system | Does a bid go from the browser to the winner? | J, I, C, U |
| Failure | What if a part dies, freezes or is slow? | F, P, D, X |
| Limits | What if disk, memory or connections run out? | R |
| Load, burst and breaking point | How many bids can it take? | L, T3 to T7 |
| Long run and recovery | Is it still healthy after an hour, or after a collapse? | T9 to T11, R11 |
| Random | What did we not think of? | J6, D13, T2 |
| Security | Can someone cheat? | S |
| Page | What does the bidder see? | U, P12 |

## Results of 20 Dec 2026

150 auctions were run on the real system, and almost all of them had a failure or a crowd in the last seconds. A **referee** worked out the right winner from Nginx's own record of every bid, and compared it with the announced one.

| | Auctions |
|---|---|
| The right winner, or void when nothing could be proven | **147** |
| A wrong winner, according to Nginx's record | **0** |
| The known gap: the highest bidder lost because of a stall too short to notice | **3 of 3 tries** |

To check the tests themselves, we broke the tie rule on purpose. They then found a wrong winner in 90 of 100 rounds.

### Crashes and freezes in the last seconds

The highest bid was inside the failing part, unless it says otherwise.

| What we did | What happened | Result after the end | Runs |
|---|---|---|---|
| Nothing (control) | Right winner | 2.6 s | 3 |
| Killed one server | Right winner | 2.8 s | 3 |
| Froze one server, and woke it after the result | Right winner | 3.1 s | 3 |
| Froze one server, with bids sent 60 ms before the end | Right winner | 2.7 s | 3 |
| Killed a server after it saved the bid, before it answered | Right winner, and the bidder was told "accepted" | 2.7 s | 3 |
| Killed both servers, back before the end | Right winner | 2.6 s | 3 |
| Killed both servers, back after the end | **Void** | 6.1 s | 3 |
| Froze both servers across the end | **Void** | 6.3 s | 3 |
| Killed a server while the result was being confirmed | Right winner | 2.7 s | 3 |
| The bidder disconnected right after sending | Right winner | 2.6 s | 3 |
| PostgreSQL away for 3 s | Right winner | 2.9 s | 3 |
| PostgreSQL away for 18 s | Right winner | 18 s | 3 |
| PostgreSQL stuck for 4 s | Right winner | 3.3 s | 3 |
| Cut every database connection | Right winner | 2.7 s | 3 |
| PostgreSQL away, and one server killed | Right winner | 3.0 s | 3 |
| The bidder's login expired before the bid was judged | Right winner | 3.4 s | 5 |
| Nginx crashed and restarted | **Void** | At once | 3 |
| Nginx crashed 1 s after the end | **Void** | 1.8 s | 3 |
| Killed only Nginx's worker | **Void** | At once | 3 |
| Nginx froze for 1.5 s across the end | **Void** | 5.2 s | 3 |
| Nginx froze for 400 ms across the end | **Void** | 5.3 s | 3 |
| Nginx froze for 150 ms just before the end | Right winner | 2.6 s | 3 |
| Nginx froze only after the end | Right winner | 4.8 s | 3 |
| Nginx's clock jumped 1 s, forwards and back | **Void** | At once | 6 |
| The disk was full, so the log could not be written | **Void** | 60 s | 2 |
| The servers could not read the log | **Void** | 60 s | 2 |
| Half a line in the log, with the rest 1 s later | Right winner | 2.7 s | 2 |
| 5,000 late bids after the end | Right winner, never void | 2.7 s | 2 |

### Ties

| What we did | What happened | Runs |
|---|---|---|
| 16,000 bids in 400 rounds, judged in random order. Every round had a tie for first place, 342 of them in the same millisecond | Right leader in 400 of 400 | 1 |
| 500 people bid the same amount at once, 100 ms before the end | Right winner | 3 |
| 2,000 bids in the last second on 20 amounts | Right winner | 3 |
| The same, and one server killed | Right winner | 3 |
| The same, and one server frozen | Right winner | 3 |
| 500 people registered at once, 100 of them twice | 500 numbers without a gap, and nobody got two | 1 |

### Many bidders

| What we did | What happened | Slowest answer | Runs |
|---|---|---|---|
| **Our target:** 500 bidders, 1,500 bids in the last 10 s | Right winner | 153 ms | 3 |
| 2,000 bids in the last second | Right winner | 54 ms | 3 |
| The same, and one server killed | Right winner | 55 ms | 3 |
| The same, and one server frozen | Right winner | 704 ms | 3 |
| The same, and PostgreSQL away for 3 s | Right winner | 836 ms | 3 |
| 5,000 bids in the last second | Right winner | 67 ms | 3 |
| 10,000 bids in the last second | Right winner | 121 ms | 3 |
| 2,000 bids at the same instant | Right winner | 196 ms | 3 |
| 3,000 at the same instant | Right winner | 387 ms | 8 |
| 3,000 at the same instant, right after a burst of 10,000 | **Void** | 5.8 s | 2 |
| 4,000 at the same instant | Right winner | 491 ms | 3 |
| 5,000 at the same instant | **Void** | 15 s | 3 |
| 10,000 at the same instant | **Void** | 40 s | 4 |

### What we learned

1. **The gap is real.** When Nginx froze for 200 ms across the end, the highest bid was stamped late and the bidder was told "bidding has ended". Nothing showed that anything was wrong.
2. **About 4,000 bids at the same instant is the limit.** At 5,000, bids wait longer than 0.7 s and are sent again, which adds more load, and the auction becomes void.
3. **A huge burst leaves the next minute weaker.** Nginx opens a new connection to a server for every bid, and each one keeps a port busy for 30 seconds. A Mac has 16,384 of them. Keeping those connections open and using them again should fix this. Not done yet.

## Always true

Check these after every test, whatever it does:

1. There is one winner, or none. A final result never changes.
2. Every bid that was answered "accepted" is in the history.
3. The winner has the best saved bid: the highest amount, then the earliest arrival, then the lowest bidder number.
4. Every saved bid arrived between the start and the end.
5. Bid numbers have no gaps and no repeats.
6. One bid ID is saved at most once per user.
7. Nobody is told "rejected" while their bid may still win.
8. Every server and every open page shows the same final result.

## J. Judging

| # | Test | Expected | Last result |
|---|---|---|---|
| J1 | First bid below, at and above the starting price | Refused, accepted, accepted | Now: Pass, `npm test` |
| J2 | Bid below the minimum | `BID_TOO_LOW`, with the new minimum | Now: Pass, `npm test` |
| J3 | Amount between two steps | `NOT_ON_STEP` | Now: Pass, `npm test` |
| J4 | Two equal bids, the earlier one judged last | The earlier one leads | New: Pass |
| J5 | Equal amount and equal millisecond, in both orders | The lowest bidder number wins both times | Now: Pass, `npm test` |
| J6 | The same bids in 400 random orders | Always the same winner | Now: Pass, `npm test` |
| J7 | 500 bids at once through two servers | One correct history | New: Pass |
| J8 | Bids 1 ms before the start, at the start, 1 ms before the end, and at the end | Refused, accepted, accepted, refused | Pass for the times tested |
| J9 | An on-time bid that is judged after the end | Accepted | Now: Pass, `npm test` |
| J10 | The leader raises their own bid | Accepted. The page asks first | Pass, under today's rule |
| J11 | A server restarts after a new auction was added | No bid lands in the wrong auction | Fail |
| J12 | Amounts of 0, below 0, with decimals, as text, missing or very large | 400, and nothing is saved | Pass for the cases tested |
| J13 | 500 people register at the same time, some of them twice | Numbers 1 to 500, one each, without gaps | New: Pass |
| J14 | Someone bids without registering | `NOT_REGISTERED`, and nothing is saved. After registering they can bid | Now: Pass, `npm test`, except registering afterwards |
| J15 | Someone who registered early makes an equal bid that arrives 1 ms later | The earlier bid still wins | Now: Pass, `npm test` |

## I. Bid IDs and retries

| # | Test | Expected | Last result |
|---|---|---|---|
| I1 | The same bid sent twice | "Accepted" twice, saved once | New: Pass, tried once |
| I2 | The same bid sent 20 times at once, through both servers | The same answer each time, saved once | - |
| I3 | The same ID with another amount | `BID_ID_REUSED`. The first bid is unchanged | Now: Pass, `npm test` |
| I4 | Two users with the same ID | Two separate bids | - |
| I5 | A saved bid sent again after the end | "Accepted" | New: Pass, tried once |
| I6 | A saved bid sent again after someone bid higher | "Accepted", and the other person still leads | - |
| I7 | A later copy is saved first, then the earlier copy arrives | The earlier time is kept, and the leader is checked again | New: Pass |
| I8 | 50 resends of one bid in a second | The bid limit does not block them | - |

## F. Failures

Each one happens in the last 2 seconds, while the highest bid is inside the failing part.

| # | Test | Expected | Last result |
|---|---|---|---|
| F1 | One server is killed | That bid wins | Now: Pass, `server-killed` |
| F2 | One server freezes, and wakes after closing | That bid wins. The bidder is never told "rejected" | Now: Pass, `server-frozen` |
| F3 | A server is killed after saving, before replying | The resend says "accepted" | New: Pass |
| F4 | The bidder disconnects right after sending | The bid is still judged | New: Pass |
| F5 | A server's queue is full | Another server takes the bid. Nobody is told "rejected" | - |
| F6 | Both servers are killed and come back | That bid wins | New: Pass when they are back before the end. Otherwise void |
| F7 | PostgreSQL is away for 3 s | That bid wins | Now: Pass after a crash, `database-away` |
| F8 | PostgreSQL is away for 18 s | That bid wins, or the auction is void | New: Pass |
| F9 | A login expires between arrival and judging from the log | The bid still counts | New: Pass |
| F10 | Nginx freezes across the end | Void | New: Pass |
| F11 | Nginx is killed and restarts | Void | New: Pass |
| F12 | Only Nginx's worker is killed | Void | Now: Pass, `nginx-crash` |
| F13 | Every database connection is cut | The servers recover by themselves | New: Pass |
| F14 | A live update or an announcement is lost | Servers and pages catch up within about 2 s | Pass for the parts tested |

## C. Closing

| # | Test | Expected | Last result |
|---|---|---|---|
| C1 | A healthy auction with bids | `CLOSED` with the right winner. Planned within about 3 s | New: Pass, within 2.8 s |
| C2 | A healthy auction without bids | `CLOSED`, no winner | New: Pass |
| C3 | Both servers try to close at the same time | One result, announced once | Pass |
| C4 | The closing server is killed | The other one closes | New: Pass |
| C5 | A bid is sent after closing | Refused, and the result is unchanged | Pass |
| C6 | Nginx's clock jumps by 1 s, forwards and backwards | Void | New: Pass |
| C7 | Nginx is silent for 200 ms, and for 400 ms, across the end | Closed, and void | New: 400 ms is void. After 200 ms it closes, and an on-time bid can lose |
| C8 | Nginx is silent only after the end | Waits longer, then closes | New: Pass |
| C9 | The failed-bid log cannot be read | Never closes without it. Void after the time limit | New: Pass |
| C10 | The last line of the log is only half written | It waits for the rest, and never skips it silently | New: Pass |
| C11 | Someone keeps sending late bids | Never causes a void | New: Pass |
| C12 | Both servers are down across the end | Void | New: Pass |
| C13 | The disk is full, so Nginx cannot write its log | Never closes. Void after the time limit | New: Pass |
| C14 | The auctioneer ends the auction early | Every page shows the new end, and it closes normally | - |

## S. Security

| # | Test | Expected | Last result |
|---|---|---|---|
| S1 | A bidder sends a fake `X-Received-At` | Replaced by Nginx | Pass |
| S2 | A large body starts before the end and finishes after it | Late | - |
| S3 | No login, a changed token, an expired token | 401 | Pass for the cases tested |
| S4 | The auctioneer bids. A bidder ends the auction | 403 for both | Pass |
| S5 | One user sends more than 10 bids in a second | 429, and others are not affected | Pass for the limit |
| S6 | Malformed JSON | 400, and nothing in the failed-bid log | New: 400. The log was not checked |
| S7 | The failed-bid log is requested through Nginx | Not served | - |
| S8 | A fake `X-Received-At` is sent to `/bids/`, after the end | Refused. It won the auction before the fix | Pass on 20 Dec, before the last code change |
| S9 | The same to `/Bids`, `/BIDS/` and `//bids`, also on Linux | Refused, or replaced by Nginx's time | `/Bids` on a Mac: Pass. The rest: - |
| S10 | Two `X-Received-At` headers on one bid | Neither is used | - |
| S11 | `X-Bid-Resent: 1` on a new bid after the end | Late | - |

## U. What people see

| # | Test | Expected | Last result |
|---|---|---|---|
| U1 | A bid on one server | Viewers on both servers see it | Pass |
| U2 | 50 quick bids | A few updates, with nothing missing | Pass |
| U3 | Updates arrive twice or in the wrong order | The price never goes back | Pass |
| U4 | The WebSocket drops | The page keeps updating and reconnects | - |
| U5 | The page is refreshed while a bid is being checked | It continues with the same bid ID | - |
| U6 | The reply is lost | "Checking", then the real answer | - |
| U7 | A bid is answered just after the end | The result stays visible | Fail, from reading the code |
| U8 | The computer's clock is one hour wrong | The countdown is still right | - |
| U9 | The leader loses a tie after the end | Never called the winner. The result says how much earlier the other bid was, or that the number decided | Now: the text passes, `npm test`. On the page: - |
| U10 | **How is the winner decided?** is opened before and after registering, also on a phone and with the keyboard | Five rules, easy to read | - |
| U11 | Two equal bids in the same second | The history shows different milliseconds | - |

## L. Load

| # | Test | Goal | Last result |
|---|---|---|---|
| L1 | **500 bidders in the last 10 seconds** | The right winner, all answered in 1 s, no void | New: Pass, slowest answer 153 ms |
| L2 | 2,000 bids in the last second | The right winner | New: Pass, 3 of 3 runs |
| L3 | 1,500 and 2,000 bids at the same instant | All answered | New: Pass up to 4,000. Void from 5,000 |
| L4 | 50 bids, 2 s after L3 | All answered | Pass since step 1. Before: every one got 502 |
| L5 | Bids per second, raised until it breaks | Find the limit | 10,000: 99% within 131 ms. 20,000: about 1 s. 50,000: 1.6 s. None lost |
| L6 | Every bid higher than the last | Find the limit | About 2,200 accepted a second |
| L7 | 500, 2,000 and 5,000 viewers | Updated within 1 s | Within 145, 153 and 299 ms |
| L8 | 1, 2 and 4 servers | Find what scales | Low bids: 1.3 s, 1.0 s and 0.4-0.7 s. Accepted a second: 3,200, 2,100 and 800 |
| L9 | Nginx's slowest answer during a rush | Well below 300 ms | 51 ms at 50,000 bids a second. 67 ms with 2,000 at the same instant |
| L10 | L2 with one server killed | The right winner | New: Pass, 3 of 3 runs |
| L11 | 5,000 new connections to Nginx at the same instant | None refused | - |

Run load tests one at a time, with other programs closed. Give every step a fresh system, because one collapse spoils the next result. Measure how late the sender itself is, so that a slow test is not mistaken for a slow server.

## P. A winning bid that is still waiting

The case that matters most: an earlier bid gets stuck, a later bid is saved and shown as the leader, and then the stuck bid gets its turn. The end is 10:00:00.000. **Judged** is when PostgreSQL decides, not when the bid arrived.

| # | Stuck bid A | Bid B, already leading | When A is judged | Expected | Last result |
|---|---|---|---|---|---|
| P1 | ₹600 at 59.100 | ₹600 at 59.500 | Before the end | A takes the lead and wins. Every page changes from B to A | Now: Pass, `npm test`, and `stuck-winner` with a stuck server |
| P2 | ₹600 at 59.100 | ₹600 at 59.500 | After the end, before closing | A wins | Now: Pass, `npm test`, and `stuck-winner` |
| P3 | ₹700 at 59.100 | ₹600 at 59.500 | After the end, before closing | A wins | Now: Pass, `npm test` |
| P4 | ₹500 at 59.100 | ₹600 at 59.500 | Any time | B wins. Being earlier does not beat a higher amount | Now: Pass, `npm test` |
| P5 | ₹600 at 59.500, bidder #3 | ₹600 at 59.500, bidder #7 | After B | A wins, by bidder number | Now: Pass, `npm test` |
| P6 | ₹600 at 59.500, bidder #7 | ₹600 at 59.500, bidder #3 | After B | B stays the leader | Now: Pass, `npm test` |
| P7 | ₹600 at 59.999 | ₹500 at 59.000 | 2 s after the end | A wins | - |
| P8 | ₹600 at 00.000 | ₹500 at 59.000 | After the end | B wins. A is late | Now: Pass, `npm test` |
| P9 | ₹600 at 59.100 | ₹600 at 59.500, then C ₹700 at 59.900 | After C | C wins | Now: Pass, `npm test` |
| P10 | Five equal bids, 1 ms apart | ₹600 at 59.500 | In reverse order, latest first | The earliest of the five wins. The leader may change five times | Now: Pass, `npm test` |
| P11 | Two copies: 59.100 in the log, 59.700 resent by the browser | ₹600 at 59.500 | The resent copy first | A is not leading at first. When the log is read, A leads with 59.100 and wins | - |
| P12 | As P11 | ₹600 at 59.500 | The resent copy first | A's page never says "Not placed" while the log copy can still win. **Expected to fail:** the page believes a lost tie after 3 answers | - |
| P13 | Saved with 59.700 | ₹600 at 59.500 | The copy from 59.100 comes last | A's saved time becomes 59.100, and A takes the lead | Now: Pass, `npm test` |
| P14 | ₹700 at 59.900, never judged | ₹600 at 59.500 | Not within 60 s after the end | Void. B is never announced as the winner | - |
| P15 | ₹700 inside a frozen server, which wakes after the result | ₹600 at 59.500 | By the other server, in time | A wins once. Waking up changes nothing | - |

Run P1 to P3 and P7 with bid A stuck in **each** of these places:

| Place | How to make it stick |
|---|---|
| a. Between Nginx and a server | Freeze server 1 |
| b. In a server's waiting list | Hold the auction's row locked, and send enough bids to fill the 5 connections |
| c. In PostgreSQL, waiting for the lock | Hold the row locked from another connection |
| d. Saved, with the reply lost | Cut the connection after the save |
| e. In Nginx's log | Freeze both servers for 1.5 s, starting 4 s before the end |

## Q. The waiting list

New code, never run. The server judges the highest waiting bid first.

| # | Test | Expected | Last result |
|---|---|---|---|
| Q1 | ₹500, ₹900 and ₹700 wait together | ₹900 is judged first. The others are refused without asking PostgreSQL | Now: Pass, `npm test` |
| Q2 | Equal amounts wait together | The earliest is judged first | Now: Pass, `npm test` |
| Q3 | Equal amount and millisecond, the lower number comes second | The lower number still wins | Now: Pass, `npm test` |
| Q4 | The highest waiting bid is refused: not registered, or between two steps | The next one gets its turn. Nothing gets stuck | Now: Pass, `npm test` |
| Q5 | PostgreSQL fails while the highest bid is judged | That bid is tried again or logged. Lower bids are not called "too low" because of it | Now: Pass, `npm test`. The lower bid then had its turn |
| Q6 | The server does not know the price, and 10,000 bids wait | All are answered or logged, and Nginx's health checks stay on time | - |
| Q7 | The list is full at 10,000 and the highest bid comes next | The other server or the log takes it. Never "rejected" | Now: Pass, `npm test`, for one server |
| Q8 | New high bids keep coming | Lower bids still get an answer or go to the log | - |

## N. Every connection between two parts

Break each connection while the highest bid is using it, in the last 2 seconds. The bid must win, unless the table says otherwise.

| # | Connection | Refused or reset | Frozen: open, but silent | Slow: 600 ms | Last result |
|---|---|---|---|---|---|
| N1 | Browser → Nginx | Never arrived. The resend counts, with its later time | Nothing to judge until the whole bid is there | Counts from its last byte | - |
| N2 | Nginx → server 1 | Server 2 | Server 2 after 0.7 s | Server 1 answers | - |
| N3 | Nginx → both servers | Log | Log | Answered | - |
| N4 | Server → PostgreSQL | Tried again, then log | Log after the time limit | Answered or resent, saved once | - |
| N5 | PostgreSQL → server, after the save | Tried again with the same ID: accepted, saved once | Resent, saved once | Same | - |
| N6 | Server → Nginx, after the save | Server 2 says "accepted" | Same | Answered | - |
| N7 | Nginx → browser | The browser resends and hears "accepted", also after the end | Same | Answered | - |
| N8 | PostgreSQL → server, announcements | The server reads the price again within 1 s | Noticed within about 3 s | Old price for a moment, right winner | - |
| N9 | Server → viewers | Pages ask every 2 s instead | Pages catch up after reconnecting | Late update only | - |
| N10 | One server → Nginx, health check | The other server's proof is enough | Same | Same | - |
| N11 | Both servers → Nginx, health check, across the end | Void | Void | Void | - |
| N12 | One server cannot read the log | The other one closes | Same | Closes later | - |
| N13 | Nginx → log file, while both servers fail | Void, or right winner if it recovers with nothing lost. See R3 | Void | Closes later | - |

Also cut a reply **in the middle**, for N2, N5 and N7. Half an answer must count as no answer.

## D. Delays

Delays are harder than crashes, because nobody can tell "slow" from "dead". Each time limit gets a test just below it and just above it.

| # | What is delayed | Below | Above | Last result |
|---|---|---|---|---|
| D1 | A server's answer. Limit 700 ms | 600 ms: answered once | 800 ms: resent, saved once | - |
| D2 | Both servers' answers | 600 ms: answered | 800 ms: logged, judged, saved once | - |
| D3 | Opening a connection to a server. Limit 300 ms | 200 ms: answered | 400 ms: the other server | - |
| D4 | PostgreSQL's answer. The server retries for 500 ms and gives up on a query after 3 s | 400 ms: answered | 4 s: logged, right winner | Now: `slow-database` passes with 300 ms. 4 s: - |
| D5 | One transaction holds the auction's row. Limit 10 s | 2 s: right winner | 12 s: right winner, late | - |
| D6 | The same, for longer than the 60 s limit for a result | 50 s: right winner, late | 70 s: void | - |
| D7 | All of PostgreSQL is silent during closing | 18 s: right winner | 70 s: still the right winner, because that time does not count | - |
| D8 | Nginx, across the end. Limit about 300 ms | 100, 200 and 280 ms: **known gap**, an on-time bid can lose | 350 ms: void | Now: 200 ms shows the gap, 400 ms is void, `nginx-stall` |
| D9 | Nginx, 2 s before the end | Any: right winner | 1.5 s: right winner | - |
| D10 | The last byte of one bid | Arrives 10 ms before the end: on time | 10 ms after the end: late | - |
| D11 | A bid that takes the longest possible way: server 1 slow, then server 2 slow | Finished before closing | Cannot happen: Nginx stops after about 2 s, and closing waits 2.5 s | - |
| D12 | Reading the log: 1,000, then 50,000 waiting lines | Closes late, right winner | Over 60 s: void | - |
| D13 | Random delays of 0 to 900 ms on every connection, 100 rounds | Right winner or void | - | - |

**Can one bid slow down everybody?**

| # | Test | Expected | Last result |
|---|---|---|---|
| D14 | One bid holds the row for 2 s while 2,000 others arrive | Right winner. Others wait or are logged | - |
| D15 | 1,000 senders open a connection and send one byte a second | Other bids are answered on time | - |
| D16 | One line in the log always fails | It is never skipped. Void after 60 s | - |
| D17 | One bidder sends 1,000 bids a second | 429 for that bidder. Others are on time | - |
| D18 | One server is 10 times slower than the other | Most bids go to the fast one. Right winner | - |

## R. When something is full

| # | What is full | How | Expected | Last result |
|---|---|---|---|---|
| R1 | Disk of Nginx's log, until after closing | Put `logs/` on a small RAM disk and fill it | Void after 60 s | Now: Pass, `disk-full`: void after 60.6 s |
| R2 | The same, free again before the end, servers healthy | Fill it, then empty it | Right winner | - |
| R3 | The same, full for 1 s **while both servers fail** | As R2, plus two frozen servers | **Known gap:** the lost line leaves no trace, so a wrong winner is possible. Find out how often | - |
| R4 | Log disk fills in the middle of a line | Leave 50 bytes free | The damaged line is never skipped: void | - |
| R5 | PostgreSQL's disk | Put its data on a small RAM disk | Bids go to the log. No result until there is space, then the right winner or void | - |
| R6 | PostgreSQL's disk stays full | As R5 | No result at all, because "void" cannot be saved either. Pages keep saying "please wait" | - |
| R7 | PostgreSQL's connections | Open all of them from outside | Open connections keep working. New ones are tried again. Right winner | - |
| R8 | The server's 5 database connections | Hold the row locked | Bids wait, then go to the log | - |
| R9 | A server's memory | Start it with 64 MB and send a burst | It crashes like a killed server: right winner | Now: not reached. 64 MB was enough for 4,000 bids, `low-memory` |
| R10 | Memory of both servers across the end | As R9 | Void | - |
| R11 | Memory during a long auction | 1 hour with 200,000 accepted bids | Memory levels off, or grows by a known amount for each bid | - |
| R12 | Nginx's connections (20,480) | Lower the limit to 200 and send 500 bids | No wrong winner among the bids Nginx recorded. Void if health checks fail across the end | Now: Pass with 400 connections, `nginx-full`. 1,813 of 2,000 never got in |
| R13 | Nginx's connections, used up by viewers | As R12, with idle viewers | Same. Shows whether viewers need their own Nginx | - |
| R14 | Nginx's queue for new connections (4,096) | Freeze Nginx for 200 ms and open 6,000 | Nobody is told "accepted" wrongly. Left-out browsers try again | - |
| R15 | Files Nginx may have open | Start it with `ulimit -n 100` | As R12 | - |
| R16 | Files a server may have open | Start it with `ulimit -n 100` | The other server or the log takes the bids | - |
| R17 | Network ports | Send bursts of 10,000, 2 s apart | No void, now that connections are reused. Before: 3,000 bids after a burst of 10,000 were void | - |
| R18 | The processor | Keep all 8 cores busy | Right winner or void | - |
| R19 | A bid larger than 1 KB | Send 2 KB | 413, and nothing is saved | - |

## T. Traffic, with and without failures

Every run has a referee: it reads Nginx's record of every bid, works out the right winner, and compares.

**Choose one from each column:**

| When the bids arrive | Amounts | What fails | Where the best bid is |
|---|---|---|---|
| Spread over 30 s | All different | Nothing | First |
| Spread over 10 s | 20 amounts | Server 1 killed | In the middle |
| In the last 1 s | All the same | Server 1 frozen | Last |
| At the same instant | Each one higher than the last | Both servers frozen for 1.5 s | Inside the part that fails |
| In the same millisecond | | PostgreSQL away for 3 s | A resent copy |
| | | PostgreSQL slow, 300 ms | |
| | | Random delays of 0 to 900 ms | |
| | | Nginx frozen for 150 ms before the end | |

That is 5 × 4 × 8 × 5 = 800 combinations. Testing **every pair** needs at least 40 runs, and most failures need only two things to go wrong together. After those, run random combinations.

| # | Test | Expected | Last result |
|---|---|---|---|
| T1 | About 50 runs that cover every pair, 2,000 bids each | Right winner or void in all | - |
| T2 | 200 random combinations. Save the random seed, so a failure can be repeated | Same | Now: Pass for 5 of 200, `random --seed 42` |
| T3 | 1,000, 2,000, 4,000, 5,000, 7,500 and 10,000 bids at the same instant | Find the new limit. It was between 4,000 and 5,000 | Now: 2,000 and 3,000 pass. 4,000: right by Nginx's record, but 1,682 on-time bids were left out. 5,000 and 8,000: void |
| T4 | 10,000, 20,000 and 50,000 bids in the last second | Slowest answer, and how many were logged | Now: 5,000 pass, slowest 77 ms, `rush`. More: - |
| T5 | 20,000 bids spread over 10 s, then over 30 s | All answered within 1 s | - |
| T6 | 5,000 equal bids in the same millisecond | The lowest bidder number wins | Now: Pass, with 511 of 1,000 equal bids in one millisecond, `same-time` |
| T7 | 5,000 equal bids in the last second | The earliest millisecond wins, then the lowest number | - |
| T8 | T3 at 80% of the limit, with 5,000 viewers connected | Right winner, and viewers updated within 1 s | - |
| T9 | Three bursts, 5 s apart | The third is as fast as the first | - |
| T10 | 100 bids a second for 1 hour | No slowdown, no growing memory, no void | - |
| T11 | T3 at the limit, then normal traffic | Answers are normal again within 5 s | - |
| T12 | 5,000 people register in the last 10 s and bid at once | No missing or double numbers, right winner | - |
| T13 | Every browser resends at the same time after a 3 s failure | No second collapse | - |

### When this laptop cannot send enough

We cannot send millions of bids from here. The same failures can be caused with less:

1. **Make the system smaller, not the traffic bigger.** Lower Nginx's connections, the memory or the waiting list to a tenth. 1,000 bids then do what 10,000 would.
2. **Add delays.** With PostgreSQL 300 ms slower, a few hundred bids fill the waiting list.
3. **Collect bids, then let go.** Freeze Nginx for 150 ms, send everything, and wake it. The bids get the same millisecond, or a few neighbouring ones. Do this before the end, not across it.
4. **Set the millisecond exactly.** Send bids straight to a server with a chosen `X-Received-At`. This is only for tests of ties, because it skips Nginx.
5. **Watch the sender.** If it runs late, the result says nothing about our system.

This shows that the system fails **safely**. It does not show how many bids a real server can take. Only a test on that server can.

## X. Two failures together

| # | Test | Expected | Last result |
|---|---|---|---|
| X1 | Server 1 frozen, and server 2 says "too many bids" | Logged and judged | Pass on 20 Dec, before the last code change |
| X2 | Server 1 frozen, and the login expires during the retry | Accepted: it was valid on arrival | Pass on 20 Dec, before the last code change |
| X3 | Server 1 killed, and PostgreSQL away for 3 s | Right winner | New: Pass |
| X4 | Both servers killed, and only server 2 comes back | Server 2 reads the log: right winner | - |
| X5 | A server restarts in the last second, with a full log to read | Right winner | - |
| X6 | The closing server dies after saving the result, before announcing it | Pages learn the result within about 2 s | - |
| X7 | Every announcement is lost, and the price changes 50 times | Right winner. Pages catch up | - |
| X8 | PostgreSQL crashes right after a save (`kill -9`) | The accepted bid is still there after the restart | - |
| X9 | Nginx's clock goes back 80 ms between two equal bids | **Known gap:** the order can swap | - |
| X10 | Nginx is reloaded during the auction | Void, from reading the code | - |
| X11 | The Mac sleeps for 10 s during the auction | Void, never a wrong winner | - |
| X12 | The auctioneer ends early while server 1 is frozen | Bids after the new end are late, also when the frozen server judges them | - |
| X13 | Server 2 starts with another `JWT_SECRET` | Find out what happens: an on-time bid may get 401 | - |

## What the results assume

- Everything ran on one laptop: Apple M2, 8 cores, 8 GB, macOS. Senders, servers and database shared it.
- No real network, no HTTPS, and bursts of about one second.
- Most load numbers come from a single run. L8 ran 3 times, L2 and L10 4 times.
- The new results come from 1 to 8 runs each.
- Never tested: many real browsers, Linux, several machines or lost packets. The clock jump was simulated between Nginx and the servers.

## What no test can make pass

- A bid that never reaches Nginx.
- An Nginx stall under about 300 ms right at the end.
- An earlier stall or small clock change that reorders equal bids.
- Losing PostgreSQL's disk.

## Order

Cheap tests first, and the ones that can damage other results last. Stop and fix when a wrong winner appears.

| Round | Tests | Why now |
|---|---|---|
| 1 | Q, J, P in the database only | Seconds to run. The order of judging has just changed |
| 2 | S, I, X1, X2 | Confirms the latest fixes |
| 3 | P in places a to e, N | A winning bid stuck at every step |
| 4 | F, C, D | Crashes, freezes and slow parts |
| 5 | R | Full disk, memory and connections. Always on a small RAM disk, **never by filling the real disk** |
| 6 | L, T3 to T9, T11 to T13 | Finds the new limit |
| 7 | T1, T2, the rest of X | Combinations. The longest round |
| 8 | U, T10, R11 | By hand, and the one-hour runs |

**A test passes** when the winner is the referee's winner, or the auction is void where the table allows it, and everything under [Always true](#always-true) holds. **One wrong winner fails the whole round,** except in a known gap.

Run every failure test at least 3 times, because timing differs. Stop the demo first, use other ports, and use a temporary PostgreSQL.
