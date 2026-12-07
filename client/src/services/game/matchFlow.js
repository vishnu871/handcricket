
const MATCH_EVENTS = new Set([
  "match-started",
  "match-updated",
  "gesture-submitted",
  "delivery-result",
  "innings-completed",
  "match-completed",
]);

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function extractMatchState(payload) {
  if (!isObject(payload)) return null;

  if (isObject(payload.match)) return payload.match;

  if (isObject(payload.room?.match)) {
    return payload.room.match;
  }

  // Some Worker events send the match state directly.
  if (
    payload.currentInnings ||
    payload.innings ||
    payload.status === "playing" ||
    payload.status === "completed"
  ) {
    return payload;
  }

  return null;
}

export function createMatchFlow({
  send,
  onMatchState = () => {},
  onEvent = () => {},
  onError = () => {},
}) {
  if (typeof send !== "function") {
    throw new Error("Match flow requires a send(event, payload) function.");
  }

  let matchState = null;
  let gesturePending = false;
  let destroyed = false;

  function updateMatchState(payload) {
    const nextState = extractMatchState(payload);

    if (nextState) {
      matchState = nextState;
      onMatchState(matchState);
    }

    return nextState;
  }

  function sendEvent(event, payload = {}) {
    if (destroyed) {
      onError("Match flow is no longer active.");
      return false;
    }

    try {
      send(event, payload);
      return true;
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "Unable to send match event."
      );
      return false;
    }
  }

  function startMatch() {
    return sendEvent("start-match");
  }

  function submitGesture(gesture) {
    const value = Number(gesture);

    if (!Number.isInteger(value) || value < 0 || value > 6) {
      onError("Detected gesture must be a number from 0 to 6.");
      return false;
    }

    if (gesturePending) {
      return false;
    }

    if (matchState && matchState.status !== "playing") {
      onError("There is no active match.");
      return false;
    }

    gesturePending = true;

    const sent = sendEvent("submit-gesture", {
      gesture: value,
    });

    if (!sent) {
      gesturePending = false;
    }

    return sent;
  }

  function handlePacket(packet) {
    if (destroyed || !isObject(packet)) return;

    // Handle request acknowledgements and server-side errors.
    if (packet.type === "ack") {
      const response = packet.response;

      if (response && response.success === false) {
        gesturePending = false;
        onError(response.message || "The match request failed.");
      }

      return;
    }

    if (packet.type === "error") {
      gesturePending = false;
      onError(packet.message || "The game server returned an error.");
      return;
    }

    if (packet.type !== "event" || !MATCH_EVENTS.has(packet.event)) {
      return;
    }

    const { event, payload = {} } = packet;

    switch (event) {
      case "match-started":
      case "match-updated":
      case "delivery-result":
      case "innings-completed":
      case "match-completed":
        updateMatchState(payload);
        break;

      case "gesture-submitted":
        // The opponent has submitted their gesture.
        break;

      default:
        break;
    }

    if (
      event === "delivery-result" ||
      event === "innings-completed" ||
      event === "match-completed"
    ) {
      gesturePending = false;
    }

    if (event === "match-completed") {
      gesturePending = false;
    }

    onEvent(event, payload);
  }

  function resetPendingGesture() {
    gesturePending = false;
  }

  function getState() {
    return {
      matchState,
      gesturePending,
    };
  }

  function destroy() {
    destroyed = true;
    gesturePending = false;
    matchState = null;
  }

  return {
    startMatch,
    submitGesture,
    handlePacket,
    resetPendingGesture,
    getState,
    destroy,
  };
}
