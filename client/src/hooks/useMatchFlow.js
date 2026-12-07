
import { useCallback, useEffect, useRef, useState } from "react";
import { createMatchFlow } from "../services/game/matchFlow";

export default function useMatchFlow({ send, onEvent } = {}) {
  const flowRef = useRef(null);

  const [matchState, setMatchState] = useState(null);
  const [gesturePending, setGesturePending] = useState(false);
  const [lastEvent, setLastEvent] = useState(null);
  const [error, setError] = useState("");

  const handleMatchState = useCallback((state) => {
    setMatchState(state);
    setGesturePending(false);
  }, []);

  const handleMatchEvent = useCallback(
    (event, payload) => {
      setLastEvent({ event, payload });

      if (event === "delivery-result") {
        setGesturePending(false);
      }

      if (event === "innings-completed") {
        setGesturePending(false);
      }

      if (event === "match-completed") {
        setGesturePending(false);
      }

      onEvent?.(event, payload);
    },
    [onEvent]
  );

  const handleError = useCallback((message) => {
    setError(message);
    setGesturePending(false);
  }, []);

  useEffect(() => {
    if (typeof send !== "function") {
      flowRef.current = null;
      return undefined;
    }

    const flow = createMatchFlow({
      send,
      onMatchState: handleMatchState,
      onEvent: handleMatchEvent,
      onError: handleError,
    });

    flowRef.current = flow;

    return () => {
      flow.destroy();

      if (flowRef.current === flow) {
        flowRef.current = null;
      }
    };
  }, [send, handleMatchState, handleMatchEvent, handleError]);

  const startMatch = useCallback(() => {
    setError("");

    if (!flowRef.current) {
      setError("Game server connection is not ready.");
      return false;
    }

    return flowRef.current.startMatch();
  }, []);

  const submitGesture = useCallback((gesture) => {
    setError("");

    if (!flowRef.current) {
      setError("Game server connection is not ready.");
      return false;
    }

    const submitted = flowRef.current.submitGesture(gesture);

    if (submitted) {
      setGesturePending(true);
    }

    return submitted;
  }, []);

  const handlePacket = useCallback((packet) => {
    flowRef.current?.handlePacket(packet);
  }, []);

  const resetPendingGesture = useCallback(() => {
    flowRef.current?.resetPendingGesture();
    setGesturePending(false);
  }, []);

  const clearError = useCallback(() => {
    setError("");
  }, []);

  return {
    matchState,
    gesturePending,
    lastEvent,
    error,
    startMatch,
    submitGesture,
    handlePacket,
    resetPendingGesture,
    clearError,
  };
}
