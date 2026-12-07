import {
  DEFAULT_LIMITS,
  createRoom,
  findPlayer,
  joinRoom,
  leaveRoom,
  markDisconnected,
  nextDeadline,
  selectNumber,
  setReady,
  snapshot,
  startMatch,
  startSecondInningsAction,
  sweep,
  voteRematch,
} from "./roomLogic.js";

const MAX_MESSAGE_BYTES = 16 * 1024;
const RELAY_TYPES = new Set(["webrtc-offer", "webrtc-answer", "webrtc-ice-candidate"]);

function limitsFromEnv(env) {
  const minutes = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed * 60 * 1000 : fallback;
  };
  return {
    staleMs: minutes(env.STALE_ROOM_MINUTES, DEFAULT_LIMITS.staleMs),
    lobbyGraceMs: minutes(env.LOBBY_GRACE_MINUTES, DEFAULT_LIMITS.lobbyGraceMs),
    matchGraceMs: minutes(env.MATCH_GRACE_MINUTES, DEFAULT_LIMITS.matchGraceMs),
  };
}

// One Durable Object per room code. It owns the authoritative room and match state.
export class RoomCoordinator {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.limits = limitsFromEnv(env);
    this.room = null;
    this.sockets = new Map(); // WebSocket -> playerId (null until joined)
    this.state.blockConcurrencyWhile(async () => {
      this.room = (await this.state.storage.get("room")) || null;
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const action = url.searchParams.get("action");
    const code = url.searchParams.get("room");

    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket upgrade.", { status: 426 });
    }

    if (action === "create") {
      if (this.room) {
        return new Response(JSON.stringify({ error: "code-in-use" }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        });
      }
      this.room = createRoom(code, Date.now());
      await this.persist();
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    this.sockets.set(server, null);

    server.addEventListener("message", (event) => {
      this.handleMessage(server, event.data).catch((error) => {
        console.error("message handler failed", error);
        this.send(server, { type: "error", code: "SERVER_ERROR", message: "Something went wrong." });
      });
    });
    server.addEventListener("close", () => this.handleClose(server));
    server.addEventListener("error", () => this.handleClose(server));

    if (!this.room) {
      this.send(server, { type: "error", code: "ROOM_NOT_FOUND", message: "Room not found. Check the code and try again." });
      server.close(4404, "room-not-found");
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  send(socket, payload) {
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      // Socket already closed. Cleanup happens in the close handler.
    }
  }

  broadcast(payload, exceptSocket = null) {
    for (const [socket, playerId] of this.sockets) {
      if (playerId && socket !== exceptSocket) this.send(socket, payload);
    }
  }

  broadcastRoom(type = "room-updated", extra = {}) {
    this.broadcast({ type, room: snapshot(this.room), ...extra });
  }

  ack(socket, reqId, result) {
    if (reqId === undefined) return;
    this.send(socket, {
      type: "ack",
      reqId,
      success: result.ok,
      code: result.ok ? undefined : result.code,
      message: result.ok ? undefined : result.message,
    });
  }

  async persist() {
    if (!this.room) return;
    await this.state.storage.put("room", this.room);
    const deadline = nextDeadline(this.room, this.limits);
    if (deadline) await this.state.storage.setAlarm(Math.max(deadline, Date.now() + 1000));
  }

  async handleMessage(socket, raw) {
    if (typeof raw !== "string" || raw.length > MAX_MESSAGE_BYTES) {
      this.send(socket, { type: "error", code: "BAD_MESSAGE", message: "Invalid message." });
      return;
    }

    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      this.send(socket, { type: "error", code: "BAD_MESSAGE", message: "Invalid message." });
      return;
    }
    if (!message || typeof message.type !== "string") {
      this.send(socket, { type: "error", code: "BAD_MESSAGE", message: "Invalid message." });
      return;
    }

    if (message.type === "ping") {
      this.send(socket, { type: "pong" });
      return;
    }

    if (!this.room) {
      this.send(socket, { type: "error", code: "ROOM_NOT_FOUND", message: "Room not found." });
      return;
    }

    const now = Date.now();
    const playerId = this.sockets.get(socket);

    if (message.type === "join") {
      if (playerId) {
        this.send(socket, { type: "error", code: "ALREADY_JOINED", message: "Already joined." });
        return;
      }
      const result = joinRoom(this.room, message, now, () => crypto.randomUUID(), () => crypto.randomUUID());
      if (!result.ok) {
        this.send(socket, { type: "error", code: result.code, message: result.message });
        socket.close(4403, "join-rejected");
        return;
      }

      // A reconnect replaces any older socket of the same player.
      for (const [other, otherId] of this.sockets) {
        if (otherId === result.player.id && other !== socket) {
          this.sockets.set(other, null);
          try {
            other.close(4409, "replaced");
          } catch {
            // ignore
          }
        }
      }
      this.sockets.set(socket, result.player.id);
      await this.persist();

      this.send(socket, {
        type: "joined",
        playerId: result.player.id,
        token: result.player.token,
        rejoined: result.rejoined,
        room: snapshot(this.room),
      });
      this.broadcast(
        { type: "room-updated", room: snapshot(this.room) },
        socket,
      );
      if (result.rejoined) {
        this.broadcast({ type: "notice", message: `${result.player.name} reconnected.` }, socket);
      }
      return;
    }

    if (!playerId) {
      this.send(socket, { type: "error", code: "NOT_JOINED", message: "Join the room first." });
      return;
    }

    if (RELAY_TYPES.has(message.type)) {
      const payload = { type: message.type, from: playerId };
      if (message.offer) payload.offer = message.offer;
      if (message.answer) payload.answer = message.answer;
      if (message.candidate) payload.candidate = message.candidate;
      this.broadcast(payload, socket);
      return;
    }

    switch (message.type) {
      case "ready": {
        const result = setReady(this.room, playerId, message.ready !== false, now);
        this.ack(socket, message.reqId, result);
        if (result.ok) {
          await this.persist();
          this.broadcastRoom(this.roomIsReady() ? "room-ready" : "room-updated");
        }
        return;
      }
      case "start-match": {
        const result = startMatch(this.room, playerId, now);
        this.ack(socket, message.reqId, result);
        if (result.ok) {
          await this.persist();
          this.broadcastRoom("match-started");
        }
        return;
      }
      case "select-number": {
        const result = selectNumber(this.room, playerId, message, now);
        this.ack(socket, message.reqId, result);
        if (result.ok) {
          await this.persist();
          if (result.resolved) {
            this.broadcastRoom("ball-result", { ball: result.ball });
          } else {
            this.broadcastRoom("room-updated");
          }
        }
        return;
      }
      case "start-second-innings": {
        const result = startSecondInningsAction(this.room, playerId, now);
        this.ack(socket, message.reqId, result);
        if (result.ok && result.changed) {
          await this.persist();
          this.broadcastRoom();
        }
        return;
      }
      case "rematch": {
        const result = voteRematch(this.room, playerId, now);
        this.ack(socket, message.reqId, result);
        if (result.ok) {
          await this.persist();
          this.broadcastRoom(result.started ? "match-started" : "room-updated");
        }
        return;
      }
      case "leave": {
        await this.handleLeave(socket, playerId, now);
        return;
      }
      default:
        this.send(socket, { type: "error", code: "UNKNOWN_TYPE", message: "Unknown message type." });
    }
  }

  roomIsReady() {
    return snapshot(this.room).status === "ready";
  }

  async handleLeave(socket, playerId, now) {
    const leaver = findPlayer(this.room, playerId);
    const result = leaveRoom(this.room, playerId, now);
    if (!result.ok) return;

    this.sockets.set(socket, null);
    if (result.closed) {
      this.broadcast({ type: "room-closed", message: result.message });
      await this.deleteRoom();
      return;
    }
    await this.persist();
    this.broadcast({ type: "opponent-left", name: leaver?.name });
    this.broadcastRoom();
    try {
      socket.close(1000, "left");
    } catch {
      // ignore
    }
  }

  handleClose(socket) {
    try {
      socket.close(1000, "closing"); // complete the close handshake
    } catch {
      // already closed
    }
    const playerId = this.sockets.get(socket);
    this.sockets.delete(socket);
    if (!playerId || !this.room) return;

    // Ignore the close of a socket that has already been replaced by a reconnect.
    const stillConnected = [...this.sockets.values()].includes(playerId);
    if (stillConnected) return;

    markDisconnected(this.room, playerId, Date.now());
    this.state.waitUntil(this.persist());
    this.broadcastRoom();
    const player = findPlayer(this.room, playerId);
    this.broadcast({ type: "notice", message: `${player?.name || "Your opponent"} disconnected.` });
  }

  async deleteRoom() {
    this.room = null;
    await this.state.storage.deleteAlarm();
    await this.state.storage.deleteAll();
    for (const socket of this.sockets.keys()) {
      try {
        socket.close(1000, "room-closed");
      } catch {
        // ignore
      }
    }
    this.sockets.clear();
  }

  async alarm() {
    if (!this.room) return;
    const result = sweep(this.room, Date.now(), this.limits);

    if (result.delete) {
      if (result.reason) this.broadcast({ type: "room-closed", message: result.reason });
      await this.deleteRoom();
      return;
    }
    if (result.removed.length > 0) {
      this.broadcast({ type: "notice", message: "Your opponent did not return and was removed from the room." });
      this.broadcastRoom();
    }
    await this.persist();
  }
}
