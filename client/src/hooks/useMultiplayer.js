import { useCallback, useEffect, useRef, useState } from "react";

// Native WebSocket client for the Cloudflare Worker (RoomCoordinator Durable Object).
// VITE_WS_URL example: wss://hand-cricket-multiplayer.<account>.workers.dev
const RAW_WS_URL = import.meta.env.VITE_WS_URL || "ws://localhost:8787";
const WS_BASE = RAW_WS_URL.replace(/\/+$/, "").replace(/\/ws$/, "");
const HTTP_BASE = WS_BASE.replace(/^ws/, "http");

const SESSION_KEY = "hand-cricket-session";
const REQUEST_TIMEOUT_MS = 10000;
const HEALTH_INTERVAL_MS = 15000;
const MAX_RECONNECT_ATTEMPTS = 6;

const RTC_CONFIGURATION = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

function loadSession() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveSession(session) {
  try {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage can be unavailable (private mode). Reconnect then only works while connected.
  }
}

function clearSession() {
  try {
    window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

export default function useMultiplayer() {
  const socketRef = useRef(null);
  const intentionalCloseRef = useRef(false);
  const pendingJoinRef = useRef(null);
  const pendingRequestsRef = useRef(new Map());
  const requestCounterRef = useRef(0);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef(null);
  const sessionRef = useRef(null);

  const peerRef = useRef(null);
  const localStreamRef = useRef(null);
  const pendingOfferRef = useRef(null);
  const pendingIceRef = useRef([]);

  const myPlayerIdRef = useRef(null);
  const roomRef = useRef(null);

  const [serverOnline, setServerOnline] = useState(false);
  const [socketOpen, setSocketOpen] = useState(false);
  const [room, setRoom] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [peerStatus, setPeerStatus] = useState("disconnected");
  const [ballEvent, setBallEvent] = useState(null);

  // Before a room exists there is no socket, so "connected" means the server answers /health.
  const connected = room ? socketOpen : serverOnline;

  const updateRoom = useCallback((snapshot) => {
    if (!snapshot) return;
    const updatedRoom = { ...snapshot, myPlayerId: myPlayerIdRef.current };
    roomRef.current = updatedRoom;
    setRoom(updatedRoom);
  }, []);

  /* ---------- WebRTC (signaling goes through the room socket) ---------- */

  const sendMessage = useCallback((type, payload = {}) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ type, ...payload }));
    return true;
  }, []);

  const closePeerConnection = useCallback(() => {
    if (peerRef.current) {
      peerRef.current.onicecandidate = null;
      peerRef.current.ontrack = null;
      peerRef.current.onconnectionstatechange = null;
      peerRef.current.close();
      peerRef.current = null;
    }
    pendingOfferRef.current = null;
    pendingIceRef.current = [];
    setRemoteStream(null);
    setPeerStatus("disconnected");
  }, []);

  const addPendingIceCandidates = useCallback(async (peer) => {
    const candidates = [...pendingIceRef.current];
    pendingIceRef.current = [];
    for (const candidate of candidates) {
      try {
        await peer.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (candidateError) {
        console.warn("Unable to add queued ICE candidate:", candidateError);
      }
    }
  }, []);

  const createPeerConnection = useCallback(() => {
    if (peerRef.current) return peerRef.current;

    const peer = new RTCPeerConnection(RTC_CONFIGURATION);
    peerRef.current = peer;

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        peer.addTrack(track, localStreamRef.current);
      });
    }

    peer.ontrack = (event) => {
      const incomingStream = event.streams?.[0];
      if (incomingStream) {
        setRemoteStream(incomingStream);
      } else {
        setRemoteStream((currentStream) => {
          const stream = currentStream || new MediaStream();
          if (!stream.getTracks().some((track) => track.id === event.track.id)) {
            stream.addTrack(event.track);
          }
          return stream;
        });
      }
    };

    peer.onicecandidate = (event) => {
      if (event.candidate) {
        sendMessage("webrtc-ice-candidate", { candidate: event.candidate });
      }
    };

    peer.onconnectionstatechange = () => {
      const state = peer.connectionState;
      if (state === "connected") setPeerStatus("connected");
      else if (state === "connecting") setPeerStatus("connecting");
      else if (state === "failed") setPeerStatus("failed");
      else if (state === "disconnected" || state === "closed") setPeerStatus("disconnected");
    };

    setPeerStatus("connecting");
    return peer;
  }, [sendMessage]);

  const handleIncomingOffer = useCallback(async (offer) => {
    if (!localStreamRef.current) {
      pendingOfferRef.current = offer;
      return;
    }
    try {
      const peer = createPeerConnection();
      await peer.setRemoteDescription(new RTCSessionDescription(offer));
      await addPendingIceCandidates(peer);
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      sendMessage("webrtc-answer", { answer: peer.localDescription });
    } catch (peerError) {
      console.error("WebRTC offer handling failed:", peerError);
      setPeerStatus("failed");
      setError("Unable to establish the video connection. Please retry.");
    }
  }, [addPendingIceCandidates, createPeerConnection, sendMessage]);

  const handleIncomingAnswer = useCallback(async (answer) => {
    const peer = peerRef.current;
    if (!peer || peer.signalingState !== "have-local-offer") return;
    try {
      await peer.setRemoteDescription(new RTCSessionDescription(answer));
      await addPendingIceCandidates(peer);
    } catch (peerError) {
      console.error("WebRTC answer handling failed:", peerError);
      setPeerStatus("failed");
      setError("Unable to complete the video connection.");
    }
  }, [addPendingIceCandidates]);

  const handleIncomingIce = useCallback(async (candidate) => {
    const peer = peerRef.current;
    if (!peer || !peer.remoteDescription) {
      pendingIceRef.current.push(candidate);
      return;
    }
    try {
      await peer.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (peerError) {
      console.warn("Unable to add ICE candidate:", peerError);
    }
  }, []);

  /* ---------- Socket handling ---------- */

  const resetRoomState = useCallback(() => {
    closePeerConnection();
    roomRef.current = null;
    myPlayerIdRef.current = null;
    sessionRef.current = null;
    clearSession();
    setRoom(null);
    setBallEvent(null);
  }, [closePeerConnection]);

  const handleServerMessage = useCallback((message) => {
    switch (message.type) {
      case "joined": {
        myPlayerIdRef.current = message.playerId;
        sessionRef.current = {
          roomCode: message.room.roomCode,
          playerId: message.playerId,
          token: message.token,
        };
        saveSession(sessionRef.current);
        reconnectAttemptsRef.current = 0;
        updateRoom(message.room);
        setError("");
        if (message.rejoined) setNotice("Reconnected to the room.");
        pendingJoinRef.current?.resolve(roomRef.current);
        pendingJoinRef.current = null;
        break;
      }
      case "error": {
        if (pendingJoinRef.current) {
          pendingJoinRef.current.reject(new Error(message.message || "Unable to join the room."));
          pendingJoinRef.current = null;
        } else {
          setError(message.message || "Something went wrong.");
        }
        break;
      }
      case "ack": {
        const pending = pendingRequestsRef.current.get(message.reqId);
        if (pending) {
          pendingRequestsRef.current.delete(message.reqId);
          window.clearTimeout(pending.timer);
          if (message.success) pending.resolve(message);
          else pending.reject(new Error(message.message || "Request failed."));
        }
        break;
      }
      case "room-updated":
        updateRoom(message.room);
        break;
      case "room-ready":
        updateRoom(message.room);
        setNotice("Both players are ready.");
        break;
      case "match-started":
        updateRoom(message.room);
        setBallEvent(null);
        setNotice("");
        break;
      case "ball-result": {
        updateRoom(message.room);
        const ball = message.ball;
        if (ball) {
          setBallEvent({
            id: `${message.room.match?.inningsNumber}-${ball.ballNumber}-${ball.over}-${Date.now()}`,
            result: ball.wicket ? "wicket" : ball.runs,
          });
        }
        break;
      }
      case "notice":
        setNotice(message.message || "");
        break;
      case "opponent-left":
        closePeerConnection();
        setNotice("Your opponent has left the room.");
        break;
      case "room-closed": {
        const closedMessage = message.message || "The room has been closed.";
        intentionalCloseRef.current = true;
        socketRef.current?.close();
        resetRoomState();
        setNotice(closedMessage);
        break;
      }
      case "webrtc-offer":
        if (message.offer) handleIncomingOffer(message.offer);
        break;
      case "webrtc-answer":
        if (message.answer) handleIncomingAnswer(message.answer);
        break;
      case "webrtc-ice-candidate":
        if (message.candidate) handleIncomingIce(message.candidate);
        break;
      default:
        break;
    }
  }, [
    closePeerConnection,
    handleIncomingAnswer,
    handleIncomingIce,
    handleIncomingOffer,
    resetRoomState,
    updateRoom,
  ]);

  const closeSocket = useCallback(() => {
    window.clearTimeout(reconnectTimerRef.current);
    const socket = socketRef.current;
    if (socket) {
      intentionalCloseRef.current = true;
      socket.onclose = null;
      socket.onmessage = null;
      socket.onerror = null;
      try {
        socket.close();
      } catch {
        // ignore
      }
    }
    socketRef.current = null;
    setSocketOpen(false);
    pendingRequestsRef.current.forEach((pending) => {
      window.clearTimeout(pending.timer);
      pending.reject(new Error("Connection closed."));
    });
    pendingRequestsRef.current.clear();
  }, []);

  const scheduleReconnectRef = useRef(null);

  // Opens a socket to the room Durable Object and sends the join message.
  const openRoomSocket = useCallback((query, joinPayload) => {
    return new Promise((resolve, reject) => {
      closeSocket();
      intentionalCloseRef.current = false;

      let socket;
      try {
        socket = new WebSocket(`${WS_BASE}/ws?${query}`);
      } catch {
        reject(new Error("Unable to connect to the game server."));
        return;
      }
      socketRef.current = socket;

      const timeout = window.setTimeout(() => {
        if (pendingJoinRef.current) {
          pendingJoinRef.current = null;
          try {
            socket.close();
          } catch {
            // ignore
          }
          reject(new Error("The server did not respond. Please try again."));
        }
      }, REQUEST_TIMEOUT_MS);

      pendingJoinRef.current = {
        resolve: (value) => {
          window.clearTimeout(timeout);
          resolve(value);
        },
        reject: (reason) => {
          window.clearTimeout(timeout);
          reject(reason);
        },
      };

      socket.onopen = () => {
        setSocketOpen(true);
        socket.send(JSON.stringify({ type: "join", ...joinPayload }));
      };

      socket.onmessage = (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        handleServerMessage(message);
      };

      socket.onerror = () => {
        // onclose follows and handles the failure.
      };

      socket.onclose = () => {
        if (socketRef.current !== socket) return;
        setSocketOpen(false);

        if (pendingJoinRef.current) {
          pendingJoinRef.current.reject(new Error("Unable to connect to the game server."));
          pendingJoinRef.current = null;
          return;
        }
        if (intentionalCloseRef.current) return;
        if (sessionRef.current) scheduleReconnectRef.current?.();
      };
    });
  }, [closeSocket, handleServerMessage]);

  const reconnect = useCallback(async () => {
    const session = sessionRef.current;
    if (!session) return false;
    try {
      await openRoomSocket(`action=join&room=${session.roomCode}`, {
        playerId: session.playerId,
        token: session.token,
      });
      return true;
    } catch (reconnectError) {
      console.warn("Reconnect failed:", reconnectError);
      return false;
    }
  }, [openRoomSocket]);

  useEffect(() => {
    scheduleReconnectRef.current = () => {
      if (reconnectAttemptsRef.current >= MAX_RECONNECT_ATTEMPTS) {
        resetRoomState();
        setError("Lost connection to the room. Please create or join a room again.");
        return;
      }
      reconnectAttemptsRef.current += 1;
      const delay = Math.min(1000 * 2 ** (reconnectAttemptsRef.current - 1), 8000);
      setNotice("Connection lost. Reconnecting...");
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = window.setTimeout(async () => {
        const ok = await reconnect();
        if (!ok && sessionRef.current) scheduleReconnectRef.current?.();
      }, delay);
    };
  }, [reconnect, resetRoomState]);

  // Poll /health so the setup screen can show whether the server is reachable.
  useEffect(() => {
    let cancelled = false;

    const check = async () => {
      try {
        const response = await fetch(`${HTTP_BASE}/health`, { cache: "no-store" });
        const body = await response.json();
        if (!cancelled) setServerOnline(Boolean(body?.success));
      } catch {
        if (!cancelled) setServerOnline(false);
      }
    };

    check();
    const timer = window.setInterval(check, HEALTH_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // Resume the same seat after a page reload (same tab).
  useEffect(() => {
    const session = loadSession();
    if (session?.roomCode && session.playerId && session.token) {
      sessionRef.current = session;
      myPlayerIdRef.current = session.playerId;
      reconnect().then((ok) => {
        if (!ok) {
          resetRoomState();
        }
      });
    }

    return () => {
      closeSocket();
      closePeerConnection();
    };
    // Run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- Actions ---------- */

  const request = useCallback((type, payload = {}) => {
    return new Promise((resolve, reject) => {
      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        reject(new Error("Not connected to the game server."));
        return;
      }
      requestCounterRef.current += 1;
      const reqId = requestCounterRef.current;
      const timer = window.setTimeout(() => {
        pendingRequestsRef.current.delete(reqId);
        reject(new Error("The server did not respond. Please try again."));
      }, REQUEST_TIMEOUT_MS);
      pendingRequestsRef.current.set(reqId, { resolve, reject, timer });
      socket.send(JSON.stringify({ type, reqId, ...payload }));
    });
  }, []);

  const runAction = useCallback(async (action, { showLoading = true } = {}) => {
    if (showLoading) setLoading(true);
    setError("");
    try {
      return await action();
    } catch (requestError) {
      setError(requestError.message);
      return null;
    } finally {
      if (showLoading) setLoading(false);
    }
  }, []);

  const createRoom = useCallback((player) => {
    setNotice("");
    return runAction(() => openRoomSocket("action=create", { player }));
  }, [openRoomSocket, runAction]);

  const joinRoom = useCallback((roomCode, player) => {
    setNotice("");
    return runAction(() => openRoomSocket(`action=join&room=${roomCode}`, { player }));
  }, [openRoomSocket, runAction]);

  const markReady = useCallback((ready) => runAction(() => request("ready", { ready })), [request, runAction]);

  const startMatch = useCallback(() => runAction(() => request("start-match")), [request, runAction]);

  const selectNumber = useCallback((number) => {
    const match = roomRef.current?.match;
    if (!match) return Promise.resolve(null);
    return runAction(
      () =>
        request("select-number", {
          number,
          ballNo: match.currentInnings.balls + 1,
          innings: match.inningsNumber,
        }),
      { showLoading: false },
    );
  }, [request, runAction]);

  const startSecondInnings = useCallback(
    () => runAction(() => request("start-second-innings"), { showLoading: false }),
    [request, runAction],
  );

  const requestRematch = useCallback(
    () => runAction(() => request("rematch"), { showLoading: false }),
    [request, runAction],
  );

  const connectPeer = useCallback(async (stream) => {
    const currentRoom = roomRef.current;
    const socket = socketRef.current;

    if (!currentRoom || !socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error("Join a room and connect to the server first.");
    }
    if (!currentRoom.players || currentRoom.players.length !== 2) {
      throw new Error("Your opponent has not joined the room.");
    }

    closePeerConnection();
    localStreamRef.current = stream;
    setLocalStream(stream);

    const peer = createPeerConnection();

    // Only the host initiates the offer, avoiding offer collisions.
    if (currentRoom.myPlayerId === currentRoom.hostPlayerId) {
      try {
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        sendMessage("webrtc-offer", { offer: peer.localDescription });
      } catch (peerError) {
        closePeerConnection();
        throw peerError;
      }
    } else if (pendingOfferRef.current) {
      const offer = pendingOfferRef.current;
      pendingOfferRef.current = null;
      await handleIncomingOffer(offer);
    }

    return true;
  }, [closePeerConnection, createPeerConnection, handleIncomingOffer, sendMessage]);

  const disconnectPeer = useCallback(() => {
    localStreamRef.current = null;
    setLocalStream(null);
    closePeerConnection();
  }, [closePeerConnection]);

  const leaveRoom = useCallback(() => {
    sendMessage("leave");
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop());
    }
    localStreamRef.current = null;
    setLocalStream(null);
    closeSocket();
    resetRoomState();
    setError("");
    setNotice("");
  }, [closeSocket, resetRoomState, sendMessage]);

  return {
    connected,
    room,
    loading,
    error,
    notice,
    localStream,
    remoteStream,
    peerStatus,
    ballEvent,
    createRoom,
    joinRoom,
    markReady,
    startMatch,
    selectNumber,
    startSecondInnings,
    requestRematch,
    connectPeer,
    disconnectPeer,
    leaveRoom,
  };
}
