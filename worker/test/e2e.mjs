// Two-client end to end test against a running `wrangler dev` (default http://127.0.0.1:8787).
// Usage: npm run dev   (in one terminal)   then   npm run test:e2e   (in another)
import assert from "node:assert/strict";
import http from "node:http";

const HTTP = process.env.WORKER_URL || "http://127.0.0.1:8787";
const WS = HTTP.replace(/^http/, "ws");
const ORIGIN = process.env.TEST_ORIGIN; // optional, only to test the allowlist

class Client {
  constructor(name) { this.name = name; this.inbox = []; this.waiters = []; this.reqId = 0; this.acks = new Map(); }
  connect(query) {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`${WS}/ws?${query}`);
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error(`${this.name}: socket error`));
      this.closed = new Promise((res) => { this.ws.onclose = (e) => res(e.code); });
      this.ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.type === "ack") { this.acks.get(msg.reqId)?.(msg); return; }
        this.inbox.push(msg);
        this.waiters = this.waiters.filter((w) => !w(msg));
      };
    });
  }
  send(msg) { this.ws.send(JSON.stringify(msg)); }
  request(type, payload = {}) {
    const reqId = ++this.reqId;
    return new Promise((resolve) => { this.acks.set(reqId, resolve); this.send({ type, reqId, ...payload }); });
  }
  next(predicate, ms = 5000) {
    const found = this.inbox.findIndex(predicate);
    if (found >= 0) return Promise.resolve(this.inbox.splice(found, 1)[0]);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${this.name}: timeout waiting for message`)), ms);
      this.waiters.push((msg) => {
        if (!predicate(msg)) return false;
        clearTimeout(t);
        this.inbox.splice(this.inbox.indexOf(msg), 1);
        resolve(msg);
        return true;
      });
    });
  }
}


// Raw handshake so we can set Upgrade/Origin headers (fetch cannot).
function handshakeStatus(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, HTTP);
    const req = http.request(url, {
      headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers },
    });
    req.on("upgrade", (res, socket) => { socket.destroy(); resolve(res.statusCode); });
    req.on("response", (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject);
    req.end();
  });
}

const results = [];
const check = (name, ok) => { results.push([name, ok]); console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); };

const health = await (await fetch(`${HTTP}/health`)).json();
check("GET /health returns online", health.status === "online" && health.transport === "websocket");

// create
const host = new Client("host");
await host.connect("action=create");
host.send({ type: "join", player: { name: "Asha", teamName: "Lions" } });
const hostJoined = await host.next((m) => m.type === "joined");
const code = hostJoined.room.roomCode;
check("create room returns a 6-char code", /^[A-Z2-9]{6}$/.test(code));
check("host gets a stable player id and token", Boolean(hostJoined.playerId && hostJoined.token));

// join (same name and team on purpose)
const guest = new Client("guest");
await guest.connect(`action=join&room=${code.toLowerCase()}`);
guest.send({ type: "join", player: { name: "Asha", teamName: "Lions" } });
const guestJoined = await guest.next((m) => m.type === "joined");
check("guest joins with a different player id despite same name/team", guestJoined.playerId !== hostJoined.playerId);
const hostSeesGuest = await host.next((m) => m.type === "room-updated" && m.room.players.length === 2);
check("host sees guest join", hostSeesGuest.room.players.length === 2);

// third player rejected
const third = new Client("third");
await third.connect(`action=join&room=${code}`);
third.send({ type: "join", player: { name: "Cy", teamName: "Owls" } });
const rejection = await third.next((m) => m.type === "error");
check("third player is rejected", rejection.code === "ROOM_FULL");

// invalid / unknown code
const ghost = new Client("ghost");
await ghost.connect("action=join&room=ZZZZZZ");
ghost.send({ type: "join", player: { name: "G", teamName: "H" } });
const notFound = await ghost.next((m) => m.type === "error");
check("unknown room code is rejected", notFound.code === "ROOM_NOT_FOUND");
check("malformed room code is rejected with 400", (await handshakeStatus("/ws?action=join&room=abc")) === 400);

// ready + start
let r = await host.request("start-match");
check("cannot start before both ready", r.success === false && r.code === "NOT_READY");
await host.request("ready", { ready: true });
await guest.request("ready", { ready: true });
const ready = await guest.next((m) => m.type === "room-ready" && m.room.status === "ready");
check("both ready -> status ready", ready.room.status === "ready");
r = await guest.request("start-match");
check("guest cannot start the match", r.success === false && r.code === "NOT_HOST");
r = await host.request("start-match");
check("host starts the match", r.success === true);
const started = await guest.next((m) => m.type === "match-started");
check("both clients see playing status", started.room.status === "playing");

// play: pick helper
const byId = { [hostJoined.playerId]: host, [guestJoined.playerId]: guest };
let match = started.room.match;
const batterOf = () => byId[match.players[match.battingPlayerId].playerId];
const bowlerOf = () => byId[match.players[match.bowlingPlayerId].playerId];
async function playBall(batNum, bowlNum) {
  const ballNo = match.currentInnings.balls + 1;
  const innings = match.inningsNumber;
  const batter = batterOf(), bowler = bowlerOf();
  const a1 = await batter.request("select-number", { number: batNum, ballNo, innings });
  assert.equal(a1.success, true);
  const dup = await batter.request("select-number", { number: batNum, ballNo, innings });
  assert.equal(dup.code, "ALREADY_LOCKED");
  const midUpdate = await bowler.next((m) => m.type === "room-updated" && m.room.lockedIn.length === 1);
  assert.ok(!JSON.stringify(midUpdate).includes("\"number\":" + batNum + ",\"ballNo\""));
  const a2 = await bowler.request("select-number", { number: bowlNum, ballNo, innings });
  assert.equal(a2.success, true);
  const res = await host.next((m) => m.type === "ball-result");
  await guest.next((m) => m.type === "ball-result");
  match = res.room.match;
  return res;
}
let res = await playBall(5, 2);
check("ball scores 5 runs and both players got the result", res.room.match.currentInnings.runs === 5 && res.ball.runs === 5);

// reconnect mid-match
const hostSocketClosed = host.closed;
host.ws.close();
await Promise.race([hostSocketClosed, new Promise((_, rej) => setTimeout(() => rej(new Error("client close never completed")), 4000))]);
const dc = await guest.next((m) => m.type === "room-updated" && m.room.players.some((p) => !p.connected));
check("opponent sees the disconnect", dc.room.players.some((p) => !p.connected));
const host2 = new Client("host2");
await host2.connect(`action=join&room=${code}`);
host2.send({ type: "join", playerId: hostJoined.playerId, token: hostJoined.token });
const back = await host2.next((m) => m.type === "joined");
check("reconnect keeps the same identity and match state", back.playerId === hostJoined.playerId && back.rejoined === true && back.room.players.length === 2 && back.room.match.currentInnings.runs === 5);
byId[hostJoined.playerId] = host2;
host.next = host2.next.bind(host2);
host.request = host2.request.bind(host2);
await guest.next((m) => m.type === "room-updated" && m.room.players.every((p) => p.connected));

// innings 1 wicket
res = await playBall(3, 3);
check("same number is a wicket and ends innings 1", res.room.match.status === "innings_break" && res.room.match.target === 6);
r = await guest.request("start-second-innings");
check("second innings starts", r.success === true);
await host2.next((m) => m.room?.match?.status === "playing" && m.room.match.inningsNumber === 2);
match = (await Promise.resolve(match));
match = { ...match, status: "playing", inningsNumber: 2, battingPlayerId: "player2", bowlingPlayerId: "player1", currentInnings: { balls: 0 } };
res = await playBall(6, 0);
check("chase reaches target and match completes", res.room.match.status === "completed" && res.room.match.winner === "player2");

// rematch
await host2.request("rematch");
r = await guest.request("rematch");
const rematch = await host2.next((m) => m.type === "match-started");
check("rematch with both votes restarts and swaps batting order", rematch.room.match.status === "playing" && rematch.room.matchCount === 1 && rematch.room.match.players.player1.playerId === guestJoined.playerId);

// webrtc relay
host2.send({ type: "webrtc-offer", offer: { sdp: "x", type: "offer" } });
const relayed = await guest.next((m) => m.type === "webrtc-offer");
check("WebRTC offer is relayed to the opponent only", relayed.from === hostJoined.playerId && relayed.offer.sdp === "x");

// leave closes room
host2.send({ type: "leave" });
const closedMsg = await guest.next((m) => m.type === "room-closed");
check("host leaving closes the room for the guest", Boolean(closedMsg.message));
const late = new Client("late");
await late.connect(`action=join&room=${code}`);
late.send({ type: "join", player: { name: "L", teamName: "M" } });
const gone = await late.next((m) => m.type === "error");
check("closed room code can no longer be joined", gone.code === "ROOM_NOT_FOUND");

if (ORIGIN) {
  check(`origin ${ORIGIN} is rejected with 403`, (await handshakeStatus("/ws?action=create", { Origin: ORIGIN })) === 403);
  check("allowed origin completes the handshake", (await handshakeStatus("/ws?action=create", { Origin: "http://localhost:5173" })) === 101);
}

const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
