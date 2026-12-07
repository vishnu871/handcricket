import test from "node:test";
import assert from "node:assert/strict";
import {
  HAND_VALUES, createInitialMatch, playBall, startSecondInnings, getOvers, getBallResult,
} from "./handCricketEngine.js";

const players = {
  player1: { name: "A", team: "T1" },
  player2: { name: "B", team: "T2" },
};

test("numbers are 0 to 6", () => {
  assert.deepEqual(HAND_VALUES, [0, 1, 2, 3, 4, 5, 6]);
});

test("matching numbers are a wicket, different numbers score the batter's number", () => {
  let m = createInitialMatch(players);
  m = playBall(m, 5, 2);
  assert.equal(m.currentInnings.runs, 5);
  assert.equal(m.currentInnings.wickets, 0);
  assert.equal(getBallResult(m.lastBall), 5);
  m = playBall(m, 3, 3);
  assert.equal(m.status, "innings_break");
  assert.equal(getBallResult(m.lastBall), "wicket");
});

test("target is first innings runs + 1 and roles swap", () => {
  let m = createInitialMatch(players);
  m = playBall(m, 6, 1);
  m = playBall(m, 2, 2);
  assert.equal(m.target, 7);
  m = startSecondInnings(m);
  assert.equal(m.battingPlayerId, "player2");
  assert.equal(m.inningsNumber, 2);
});

test("chasing the target wins; falling short loses; equal is a tie", () => {
  const run = (second) => {
    let m = createInitialMatch(players);
    m = playBall(m, 4, 0);
    m = playBall(m, 1, 1);
    m = startSecondInnings(m);
    for (const [bat, bowl] of second) m = playBall(m, bat, bowl);
    return m;
  };
  assert.equal(run([[5, 0]]).winner, "player2");
  assert.equal(run([[2, 0], [3, 3]]).winner, "player1");
  const tie = run([[4, 0], [2, 2]]);
  assert.equal(tie.winner, null);
  assert.equal(tie.resultMessage, "The match is tied!");
});

test("invalid input and finished matches are rejected", () => {
  const m = createInitialMatch(players);
  assert.throws(() => playBall(m, 7, 1));
  assert.throws(() => playBall(m, -1, 1));
  assert.throws(() => playBall(m, 1.5, 1));
  assert.throws(() => createInitialMatch({ player1: players.player1 }));
  assert.throws(() => startSecondInnings(m));
});

test("overs formatting", () => {
  assert.equal(getOvers(0), "0.0");
  assert.equal(getOvers(7), "1.1");
});
