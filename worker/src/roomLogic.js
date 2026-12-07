// Pure room and match logic. No Cloudflare APIs here, so it can be unit tested in Node.
// The hand cricket rules live in the existing client engine and are reused unchanged.
import {
  HAND_VALUES,
  createInitialMatch,
  playBall,
  startSecondInnings as engineStartSecondInnings,
} from "../../client/src/services/game/handCricketEngine.js";

export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_CODE_LENGTH = 6;
export const MAX_PLAYERS = 2;
export const MAX_NAME_LENGTH = 30;

export const DEFAULT_LIMITS = {
  staleMs: 30 * 60 * 1000, // empty room with no activity is deleted
  lobbyGraceMs: 60 * 1000, // disconnected player in the lobby loses the slot
  matchGraceMs: 5 * 60 * 1000, // disconnected player during a match: room closes
};

export function generateRoomCode(randomInt = defaultRandomInt) {
  let code = "";
  for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
    code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
  }
  return code;
}

function defaultRandomInt(max) {
  const buffer = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buffer);
  return buffer[0] % max;
}

export function normalizeRoomCode(value) {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z0-9]{6}$/.test(code) ? code : null;
}

export function createRoom(code, now) {
  return {
    code,
    createdAt: now,
    lastActivity: now,
    hostId: null,
    players: [],
    match: null,
    picks: {},
    matchCount: 0,
    rematchVotes: [],
    closed: false,
  };
}

function fail(code, message) {
  return { ok: false, code, message };
}

function cleanName(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH) return null;
  return trimmed;
}

export function touch(room, now) {
  room.lastActivity = now;
}

export function findPlayer(room, playerId) {
  return room.players.find((player) => player.id === playerId) || null;
}

export function joinRoom(room, request, now, makeId, makeToken) {
  if (room.closed) return fail("ROOM_CLOSED", "This room has been closed.");

  // Reconnect with a stable identity (never matched by name or team).
  if (request.playerId && request.token) {
    const existing = findPlayer(room, request.playerId);
    if (existing && existing.token === request.token) {
      existing.connected = true;
      existing.disconnectedAt = null;
      touch(room, now);
      return { ok: true, player: existing, rejoined: true };
    }
  }

  const name = cleanName(request.player?.name);
  const teamName = cleanName(request.player?.teamName);
  if (!name || !teamName) {
    return fail("INVALID_PLAYER", `Enter a player name and team name (1-${MAX_NAME_LENGTH} characters).`);
  }

  if (room.players.length >= MAX_PLAYERS) {
    return fail("ROOM_FULL", "This room is full.");
  }

  const player = {
    id: makeId(),
    token: makeToken(),
    name,
    teamName,
    ready: false,
    connected: true,
    disconnectedAt: null,
  };
  room.players.push(player);
  if (!room.hostId) room.hostId = player.id;
  touch(room, now);
  return { ok: true, player, rejoined: false };
}

export function markDisconnected(room, playerId, now) {
  const player = findPlayer(room, playerId);
  if (!player) return;
  player.connected = false;
  player.disconnectedAt = now;
  touch(room, now);
}

function resetMatch(room) {
  room.match = null;
  room.picks = {};
  room.rematchVotes = [];
  room.players.forEach((player) => {
    player.ready = false;
  });
}

// Explicit leave. Host leaving closes the room. A guest leaving frees the slot.
export function leaveRoom(room, playerId, now) {
  const player = findPlayer(room, playerId);
  if (!player) return fail("NOT_IN_ROOM", "You are not in this room.");

  if (room.hostId === playerId) {
    room.closed = true;
    return { ok: true, closed: true, message: "The host left, so the room was closed." };
  }

  room.players = room.players.filter((item) => item.id !== playerId);
  resetMatch(room);
  touch(room, now);
  return { ok: true, closed: false, removedId: playerId };
}

export function setReady(room, playerId, ready, now) {
  const player = findPlayer(room, playerId);
  if (!player) return fail("NOT_IN_ROOM", "You are not in this room.");
  if (room.match) return fail("MATCH_ACTIVE", "A match is already in progress.");
  if (room.players.length < MAX_PLAYERS) {
    return fail("WAITING_FOR_OPPONENT", "Your opponent needs to join first.");
  }
  player.ready = Boolean(ready);
  touch(room, now);
  return { ok: true };
}

function bothReady(room) {
  return (
    room.players.length === MAX_PLAYERS &&
    room.players.every((player) => player.ready && player.connected)
  );
}

function buildMatch(room) {
  // Alternate who bats first on each match. The engine always starts player1 as batsman.
  const [first, second] = room.players;
  const order = room.matchCount % 2 === 0 ? [first, second] : [second, first];
  const toEngine = (player) => ({
    playerId: player.id,
    name: player.name,
    team: player.teamName,
  });
  return createInitialMatch({
    player1: toEngine(order[0]),
    player2: toEngine(order[1]),
  });
}

export function startMatch(room, playerId, now) {
  if (!findPlayer(room, playerId)) return fail("NOT_IN_ROOM", "You are not in this room.");
  if (room.hostId !== playerId) return fail("NOT_HOST", "Only the host can start the match.");
  if (room.match) return fail("MATCH_ACTIVE", "A match is already in progress.");
  if (!bothReady(room)) {
    return fail("NOT_READY", "Both players must be connected and ready before the match can start.");
  }
  room.match = buildMatch(room);
  room.picks = {};
  room.rematchVotes = [];
  touch(room, now);
  return { ok: true };
}

export function selectNumber(room, playerId, message, now) {
  if (!findPlayer(room, playerId)) return fail("NOT_IN_ROOM", "You are not in this room.");
  const match = room.match;
  if (!match) return fail("NO_MATCH", "The match has not started.");
  if (match.status !== "playing") {
    return fail("NOT_PLAYING", "The match is not accepting deliveries right now.");
  }

  const number = message?.number;
  if (!Number.isInteger(number) || !HAND_VALUES.includes(number)) {
    return fail("INVALID_NUMBER", "Choose a whole number from 0 to 6.");
  }

  const expectedBall = match.currentInnings.balls + 1;
  if (message.ballNo !== undefined && message.ballNo !== expectedBall) {
    return fail("STALE_BALL", "That delivery has already been played.");
  }
  if (message.innings !== undefined && message.innings !== match.inningsNumber) {
    return fail("STALE_BALL", "That innings has already finished.");
  }

  if (room.picks[playerId] !== undefined) {
    return fail("ALREADY_LOCKED", "You have already locked in your number for this ball.");
  }

  room.picks[playerId] = number;
  touch(room, now);

  const batterId = match.players[match.battingPlayerId].playerId;
  const bowlerId = match.players[match.bowlingPlayerId].playerId;
  if (room.picks[batterId] === undefined || room.picks[bowlerId] === undefined) {
    return { ok: true, resolved: false };
  }

  const batNumber = room.picks[batterId];
  const bowlNumber = room.picks[bowlerId];
  room.picks = {};
  try {
    room.match = playBall(match, batNumber, bowlNumber);
  } catch (error) {
    return fail("ENGINE_ERROR", error.message);
  }
  return { ok: true, resolved: true, ball: room.match.lastBall };
}

export function startSecondInningsAction(room, playerId, now) {
  if (!findPlayer(room, playerId)) return fail("NOT_IN_ROOM", "You are not in this room.");
  const match = room.match;
  if (!match) return fail("NO_MATCH", "The match has not started.");
  if (match.status !== "innings_break") {
    // Both players may press the button. A second press after it started is harmless.
    if (match.inningsNumber === 2) return { ok: true, changed: false };
    return fail("NOT_INNINGS_BREAK", "The first innings has not finished.");
  }
  room.match = engineStartSecondInnings(match);
  room.picks = {};
  touch(room, now);
  return { ok: true, changed: true };
}

export function voteRematch(room, playerId, now) {
  if (!findPlayer(room, playerId)) return fail("NOT_IN_ROOM", "You are not in this room.");
  if (!room.match || room.match.status !== "completed") {
    return fail("NOT_COMPLETED", "A rematch is only available after the match ends.");
  }
  if (!room.rematchVotes.includes(playerId)) room.rematchVotes.push(playerId);
  touch(room, now);

  if (room.rematchVotes.length < MAX_PLAYERS) return { ok: true, started: false };

  room.matchCount += 1;
  room.match = buildMatch(room);
  room.picks = {};
  room.rematchVotes = [];
  return { ok: true, started: true };
}

export function publicStatus(room) {
  if (room.match) return room.match.status === "completed" ? "completed" : "playing";
  if (room.players.length < MAX_PLAYERS) return "waiting";
  return bothReady(room) ? "ready" : "lobby";
}

// What clients may see. Never includes tokens or a pick that is not yet revealed.
export function snapshot(room) {
  return {
    roomCode: room.code,
    hostPlayerId: room.hostId,
    status: publicStatus(room),
    players: room.players.map((player) => ({
      id: player.id,
      name: player.name,
      teamName: player.teamName,
      ready: player.ready,
      connected: player.connected,
    })),
    match: room.match,
    lockedIn: Object.keys(room.picks),
    rematchVotes: room.rematchVotes,
    matchCount: room.matchCount,
  };
}

// Periodic cleanup. Returns what changed so the caller can notify and persist.
export function sweep(room, now, limits = DEFAULT_LIMITS) {
  const result = { closed: false, removed: [], reason: null, delete: false };
  if (room.closed) {
    result.delete = true;
    return result;
  }

  for (const player of [...room.players]) {
    if (player.connected || player.disconnectedAt == null) continue;
    const away = now - player.disconnectedAt;
    const limit = room.match ? limits.matchGraceMs : limits.lobbyGraceMs;
    if (away < limit) continue;

    if (room.hostId === player.id || room.match) {
      room.closed = true;
      result.closed = true;
      result.reason = room.match
        ? "A player did not return in time, so the match was ended."
        : "The host did not return in time, so the room was closed.";
      result.delete = true;
      return result;
    }
    room.players = room.players.filter((item) => item.id !== player.id);
    resetMatch(room);
    result.removed.push(player.id);
  }

  const anyConnected = room.players.some((player) => player.connected);
  if (!anyConnected && now - room.lastActivity >= limits.staleMs) {
    room.closed = true;
    result.closed = true;
    result.reason = "The room expired.";
    result.delete = true;
  }
  return result;
}

// Earliest time sweep() has something to do, or null.
export function nextDeadline(room, limits = DEFAULT_LIMITS) {
  if (room.closed) return null;
  let next = room.lastActivity + limits.staleMs;
  for (const player of room.players) {
    if (!player.connected && player.disconnectedAt != null) {
      const limit = room.match ? limits.matchGraceMs : limits.lobbyGraceMs;
      next = Math.min(next, player.disconnectedAt + limit);
    }
  }
  return next;
}
