import test from "node:test";
import assert from "node:assert/strict";
import {
  createRoom, joinRoom, setReady, startMatch, selectNumber, startSecondInningsAction,
  voteRematch, leaveRoom, markDisconnected, snapshot, sweep, nextDeadline,
  generateRoomCode, normalizeRoomCode, DEFAULT_LIMITS,
} from "../src/roomLogic.js";
import { isOriginAllowed, parseAllowedOrigins } from "../src/index.js";

let counter = 0;
const id = () => `id-${++counter}`;
const tok = () => `tok-${++counter}`;
const A = { name: "Asha", teamName: "Lions" };
const B = { name: "Asha", teamName: "Lions" }; // same name and team on purpose

function lobby() {
  const room = createRoom("ABC234", 0);
  const a = joinRoom(room, { player: A }, 1, id, tok).player;
  const b = joinRoom(room, { player: B }, 2, id, tok).player;
  return { room, a, b };
}
function started() {
  const ctx = lobby();
  setReady(ctx.room, ctx.a.id, true, 3);
  setReady(ctx.room, ctx.b.id, true, 3);
  assert.ok(startMatch(ctx.room, ctx.a.id, 4).ok);
  return ctx;
}
function play(room, a, b, batNum, bowlNum) {
  const m = room.match;
  const batter = m.players[m.battingPlayerId].playerId;
  const first = batter === a.id ? [a, batNum] : [b, batNum];
  const second = batter === a.id ? [b, bowlNum] : [a, bowlNum];
  selectNumber(room, first[0].id, { number: first[1] }, 5);
  return selectNumber(room, second[0].id, { number: second[1] }, 5);
}

test("room codes are 6 chars and normalize", () => {
  for (let i = 0; i < 50; i += 1) assert.match(generateRoomCode(), /^[A-Z2-9]{6}$/);
  assert.equal(normalizeRoomCode(" abc234 "), "ABC234");
  assert.equal(normalizeRoomCode("abc"), null);
  assert.equal(normalizeRoomCode(null), null);
});

test("two players join with distinct ids even with identical name and team", () => {
  const { room, a, b } = lobby();
  assert.notEqual(a.id, b.id);
  assert.equal(room.hostId, a.id);
  assert.equal(snapshot(room).status, "lobby");
});

test("a third player is rejected", () => {
  const { room } = lobby();
  const r = joinRoom(room, { player: { name: "Cy", teamName: "Owls" } }, 5, id, tok);
  assert.equal(r.ok, false);
  assert.equal(r.code, "ROOM_FULL");
  assert.equal(room.players.length, 2);
});

test("invalid player details are rejected", () => {
  const room = createRoom("ABC234", 0);
  assert.equal(joinRoom(room, { player: { name: "", teamName: "x" } }, 1, id, tok).code, "INVALID_PLAYER");
  assert.equal(joinRoom(room, { player: { name: "x".repeat(31), teamName: "x" } }, 1, id, tok).code, "INVALID_PLAYER");
});

test("reconnect with token restores the same player without duplicating", () => {
  const { room, a } = lobby();
  markDisconnected(room, a.id, 10);
  assert.equal(room.players.find((p) => p.id === a.id).connected, false);
  const r = joinRoom(room, { playerId: a.id, token: a.token }, 11, id, tok);
  assert.ok(r.ok && r.rejoined);
  assert.equal(room.players.length, 2);
  assert.equal(room.players.find((p) => p.id === a.id).connected, true);
});

test("wrong token cannot take over a seat", () => {
  const { room, a } = lobby();
  markDisconnected(room, a.id, 10);
  const r = joinRoom(room, { playerId: a.id, token: "nope", player: { name: "Eve", teamName: "Fox" } }, 11, id, tok);
  assert.equal(r.ok, false);
  assert.equal(r.code, "ROOM_FULL");
});

test("snapshot never exposes tokens or hidden picks", () => {
  const { room, a } = started();
  selectNumber(room, a.id, { number: 3 }, 6);
  const json = JSON.stringify(snapshot(room));
  assert.ok(!json.includes("tok-"));
  assert.ok(!json.includes("\"picks\""));
  assert.deepEqual(snapshot(room).lockedIn, [a.id]);
});

test("match cannot start unless both are ready; only host can start", () => {
  const { room, a, b } = lobby();
  assert.equal(startMatch(room, a.id, 3).code, "NOT_READY");
  setReady(room, a.id, true, 3);
  assert.equal(startMatch(room, a.id, 3).code, "NOT_READY");
  setReady(room, b.id, true, 3);
  assert.equal(snapshot(room).status, "ready");
  assert.equal(startMatch(room, b.id, 4).code, "NOT_HOST");
  assert.ok(startMatch(room, a.id, 4).ok);
  assert.equal(snapshot(room).status, "playing");
});

test("ready needs an opponent", () => {
  const room = createRoom("ABC234", 0);
  const a = joinRoom(room, { player: A }, 1, id, tok).player;
  assert.equal(setReady(room, a.id, true, 2).code, "WAITING_FOR_OPPONENT");
});

test("server resolves a ball only when both have locked in; no double scoring", () => {
  const { room, a, b } = started();
  const m = room.match;
  const batter = m.players[m.battingPlayerId].playerId === a.id ? a : b;
  const bowler = batter === a ? b : a;
  let r = selectNumber(room, batter.id, { number: 4, ballNo: 1 }, 5);
  assert.deepEqual([r.ok, r.resolved], [true, false]);
  assert.equal(selectNumber(room, batter.id, { number: 5, ballNo: 1 }, 5).code, "ALREADY_LOCKED");
  r = selectNumber(room, bowler.id, { number: 2, ballNo: 1 }, 5);
  assert.ok(r.resolved);
  assert.equal(room.match.currentInnings.runs, 4);
  assert.equal(room.match.currentInnings.balls, 1);
  // replaying ball 1 is stale
  assert.equal(selectNumber(room, batter.id, { number: 1, ballNo: 1 }, 6).code, "STALE_BALL");
});

test("invalid numbers are rejected", () => {
  const { room, a } = started();
  for (const bad of [7, -1, 2.5, "3", null, undefined]) {
    assert.equal(selectNumber(room, a.id, { number: bad }, 5).code, "INVALID_NUMBER");
  }
});

test("full match: wicket ends innings 1, target runs+1, chase wins", () => {
  const { room, a, b } = started();
  play(room, a, b, 6, 1); // 6 runs
  play(room, a, b, 4, 2); // 4 runs, total 10
  const r = play(room, a, b, 3, 3); // wicket
  assert.ok(r.resolved);
  assert.equal(room.match.status, "innings_break");
  assert.equal(room.match.target, 11);
  assert.equal(selectNumber(room, a.id, { number: 1 }, 6).code, "NOT_PLAYING");

  assert.ok(startSecondInningsAction(room, a.id, 7).changed);
  assert.equal(startSecondInningsAction(room, b.id, 7).changed, false); // second press harmless
  play(room, a, b, 6, 0); // 6
  play(room, a, b, 5, 0); // 11 reaches target
  assert.equal(room.match.status, "completed");
  assert.equal(snapshot(room).status, "completed");
  assert.match(room.match.resultMessage, /wins the match/);
});

test("tie is supported", () => {
  const { room, a, b } = started();
  play(room, a, b, 5, 0);
  play(room, a, b, 2, 2); // wicket, target 6
  startSecondInningsAction(room, a.id, 7);
  play(room, a, b, 5, 0); // 5
  play(room, a, b, 1, 1); // wicket, 5 vs 5
  assert.equal(room.match.status, "completed");
  assert.equal(room.match.winner, null);
  assert.match(room.match.resultMessage, /tied/);
});

test("rematch needs both votes and swaps who bats first", () => {
  const { room, a, b } = started();
  const firstBatter = room.match.players.player1.playerId;
  play(room, a, b, 2, 2);
  startSecondInningsAction(room, a.id, 7);
  play(room, a, b, 3, 3);
  assert.equal(room.match.status, "completed");
  assert.equal(voteRematch(room, a.id, 8).started, false);
  assert.equal(voteRematch(room, a.id, 8).started, false); // duplicate vote ignored
  assert.equal(voteRematch(room, b.id, 9).started, true);
  assert.equal(room.match.status, "playing");
  assert.notEqual(room.match.players.player1.playerId, firstBatter);
});

test("rematch before the match ends is rejected", () => {
  const { room, a } = started();
  assert.equal(voteRematch(room, a.id, 8).code, "NOT_COMPLETED");
});

test("guest leaving frees the slot; host leaving closes the room", () => {
  const { room, a, b } = lobby();
  const r = leaveRoom(room, b.id, 5);
  assert.equal(r.closed, false);
  assert.equal(room.players.length, 1);
  assert.ok(joinRoom(room, { player: { name: "New", teamName: "Kites" } }, 6, id, tok).ok);
  assert.equal(leaveRoom(room, a.id, 7).closed, true);
  assert.equal(joinRoom(room, { player: A }, 8, id, tok).code, "ROOM_CLOSED");
});

test("sweep: lobby grace removes a lost guest, match grace closes room, stale rooms expire", () => {
  let { room, b } = lobby();
  markDisconnected(room, b.id, 1000);
  assert.deepEqual(sweep(room, 1000 + DEFAULT_LIMITS.lobbyGraceMs - 1).removed, []);
  assert.deepEqual(sweep(room, 1000 + DEFAULT_LIMITS.lobbyGraceMs).removed, [b.id]);
  assert.equal(room.players.length, 1);

  ({ room, b } = started());
  markDisconnected(room, b.id, 1000);
  assert.equal(sweep(room, 1000 + DEFAULT_LIMITS.matchGraceMs - 1).delete, false);
  assert.equal(sweep(room, 1000 + DEFAULT_LIMITS.matchGraceMs).delete, true);

  const lone = createRoom("ZZZ999", 0);
  const p = joinRoom(lone, { player: A }, 1, id, tok).player;
  markDisconnected(lone, p.id, 2);
  assert.equal(nextDeadline(lone) <= DEFAULT_LIMITS.staleMs + 2, true);
});

test("a connected room never expires as stale", () => {
  const { room } = lobby();
  assert.equal(sweep(room, DEFAULT_LIMITS.staleMs * 10).delete, false);
});

test("origin allowlist", () => {
  const allowed = parseAllowedOrigins("https://a.example, https://*.vercel.app");
  assert.equal(isOriginAllowed("https://a.example", allowed), true);
  assert.equal(isOriginAllowed("https://x-y.vercel.app", allowed), true);
  assert.equal(isOriginAllowed("https://evil.example", allowed), false);
  assert.equal(isOriginAllowed("https://vercel.app.evil.example", allowed), false);
  assert.equal(isOriginAllowed(null, allowed), false);
  assert.equal(isOriginAllowed("https://anything", ["*"]), true);
});
