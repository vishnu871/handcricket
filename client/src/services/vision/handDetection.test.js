import test from "node:test";
import assert from "node:assert/strict";
import { classifyHand, createStabilizer } from "./handDetection.js";

// Build a synthetic upright right-hand landmark set. Wrist at the bottom (y=1).
function hand({ fingers = [false, false, false, false], thumb = false }) {
  const lm = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  lm[0] = { x: 0.5, y: 1.0, z: 0 };
  // finger columns: index, middle, ring, pinky
  const xs = [0.42, 0.5, 0.58, 0.66];
  const joints = [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
  joints.forEach(([mcp, pip, dip, tip], i) => {
    lm[mcp] = { x: xs[i], y: 0.7, z: 0 };
    lm[pip] = { x: xs[i], y: 0.55, z: 0 };
    if (fingers[i]) {
      lm[dip] = { x: xs[i], y: 0.4, z: 0 };
      lm[tip] = { x: xs[i], y: 0.25, z: 0 };
    } else {
      lm[dip] = { x: xs[i], y: 0.6, z: 0 };
      lm[tip] = { x: xs[i], y: 0.68, z: 0 };
    }
  });
  lm[1] = { x: 0.36, y: 0.9, z: 0 };
  lm[2] = { x: 0.32, y: 0.8, z: 0 };
  lm[3] = { x: 0.31, y: 0.72, z: 0 };
  lm[4] = thumb ? { x: 0.2, y: 0.6, z: 0 } : { x: 0.45, y: 0.78, z: 0 };
  return lm;
}

test("fist is 0", () => assert.equal(classifyHand(hand({})), 0));
test("one to four fingers", () => {
  assert.equal(classifyHand(hand({ fingers: [true, false, false, false] })), 1);
  assert.equal(classifyHand(hand({ fingers: [true, true, false, false] })), 2);
  assert.equal(classifyHand(hand({ fingers: [true, true, true, false] })), 3);
  assert.equal(classifyHand(hand({ fingers: [true, true, true, true] })), 4);
});
test("open hand is 5", () => assert.equal(classifyHand(hand({ fingers: [true, true, true, true], thumb: true })), 5));
test("thumbs up is 6", () => assert.equal(classifyHand(hand({ thumb: true })), 6));
test("rotation does not matter (hand turned sideways)", () => {
  const rotated = hand({ fingers: [true, true, false, false] }).map(({ x, y, z }) => ({ x: 1 - y, y: x, z }));
  assert.equal(classifyHand(rotated), 2);
});
test("bad input returns null", () => {
  assert.equal(classifyHand(null), null);
  assert.equal(classifyHand([]), null);
});
test("stabilizer needs consecutive identical frames", () => {
  const s = createStabilizer(3);
  assert.equal(s.push(2), null);
  assert.equal(s.push(2), null);
  assert.equal(s.push(2), 2);
  assert.equal(s.push(3), null);
  assert.equal(s.push(null), null);
  assert.equal(s.push(3), null);
});
