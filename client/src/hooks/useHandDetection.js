import { useEffect, useRef, useState } from "react";

import {
  createHandDetector,
  detectFromVideo,
} from "../services/vision/handDetection";

const DETECTION_INTERVAL = 90;
const STABLE_DETECTIONS_REQUIRED = 5;
const HAND_RELEASE_DELAY = 550;

export default function useHandDetection({
  videoElement,
  enabled = false,
  gesturePending = false,
  onGesture,
}) {
  const detectorRef = useRef(null);
  const callbackRef = useRef(onGesture);
  const pendingRef = useRef(gesturePending);

  const lastGestureRef = useRef(null);
  const stableCountRef = useRef(0);
  const armedRef = useRef(true);
  const noHandSinceRef = useRef(null);

  const [loading, setLoading] = useState(false);
  const [detectorReady, setDetectorReady] = useState(false);
  const [detectedGesture, setDetectedGesture] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    callbackRef.current = onGesture;
  }, [onGesture]);

  useEffect(() => {
    pendingRef.current = gesturePending;

    if (gesturePending) {
      armedRef.current = false;
    }
  }, [gesturePending]);

  useEffect(() => {
    if (!enabled || !videoElement) {
      setDetectorReady(false);
      setDetectedGesture(null);
      return undefined;
    }

    let cancelled = false;
    let createdDetector = null;

    async function initialize() {
      setLoading(true);
      setError("");

      try {
        createdDetector = await createHandDetector();

        if (cancelled) {
          createdDetector.close();
          return;
        }

        detectorRef.current = createdDetector;
        setDetectorReady(true);
      } catch (initializationError) {
        if (!cancelled) {
          console.error(
            "Hand detector initialization failed:",
            initializationError
          );

          setError(
            "Hand detection could not load. Check the internet connection and reload."
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    initialize();

    return () => {
      cancelled = true;

      if (createdDetector) {
        createdDetector.close();
      }

      if (detectorRef.current === createdDetector) {
        detectorRef.current = null;
      }

      setDetectorReady(false);
    };
  }, [enabled, videoElement]);

  useEffect(() => {
    if (
      !enabled ||
      !detectorReady ||
      !detectorRef.current ||
      !videoElement
    ) {
      return undefined;
    }

    let stopped = false;

    function resetTracking() {
      lastGestureRef.current = null;
      stableCountRef.current = 0;
      setDetectedGesture(null);
    }

    function processFrame() {
      if (stopped) return;

      try {
        const gesture = detectFromVideo(
          detectorRef.current,
          videoElement
        );

        if (gesture === null) {
          if (noHandSinceRef.current === null) {
            noHandSinceRef.current = performance.now();
          }

          const releasedFor =
            performance.now() - noHandSinceRef.current;

          if (releasedFor >= HAND_RELEASE_DELAY) {
            armedRef.current = true;
            resetTracking();
          }

          return;
        }

        noHandSinceRef.current = null;
        setDetectedGesture(gesture);

        if (gesture === lastGestureRef.current) {
          stableCountRef.current += 1;
        } else {
          lastGestureRef.current = gesture;
          stableCountRef.current = 1;
        }

        if (
          stableCountRef.current >= STABLE_DETECTIONS_REQUIRED &&
          armedRef.current &&
          !pendingRef.current
        ) {
          armedRef.current = false;
          callbackRef.current?.(gesture);
        }
      } catch (detectionError) {
        console.error(
          "Hand detection frame failed:",
          detectionError
        );

        setError("Hand detection encountered an error.");
      }
    }

    const timer = window.setInterval(
      processFrame,
      DETECTION_INTERVAL
    );

    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [enabled, detectorReady, videoElement]);

  useEffect(() => {
    if (!enabled) {
      armedRef.current = true;
      pendingRef.current = false;
      noHandSinceRef.current = null;
      lastGestureRef.current = null;
      stableCountRef.current = 0;

      setDetectedGesture(null);
      setError("");
    }
  }, [enabled]);

  return {
    loading,
    detectorReady,
    detectedGesture,
    error,
  };
}