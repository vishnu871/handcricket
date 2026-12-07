import { useEffect, useRef, useState } from "react";
import { Hand, ScanLine } from "lucide-react";
import { createHandDetector } from "../../../services/vision/handDetection";
import "./HandGesturePanel.css";

// Optional camera gestures. It only suggests a number; the player still locks it in,
// and the manual 0-6 buttons are always available.
export default function HandGesturePanel({ stream, disabled, onGesture }) {
  const videoRef = useRef(null);
  const onGestureRef = useRef(onGesture);
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState("off");
  const [message, setMessage] = useState("");
  const [detected, setDetected] = useState(null);

  useEffect(() => {
    onGestureRef.current = onGesture;
  }, [onGesture]);

  useEffect(() => {
    if (!enabled || !stream || !videoRef.current) return undefined;

    const video = videoRef.current;
    video.srcObject = stream;
    video.play().catch(() => {});

    const detector = createHandDetector({
      onGesture: (value) => {
        setDetected(value);
        if (value !== null) onGestureRef.current?.(value);
      },
      onStatus: (nextStatus, nextMessage) => {
        setStatus(nextStatus);
        setMessage(nextMessage || "");
        if (nextStatus === "error") setEnabled(false);
      },
    });
    detector.start(video);

    return () => {
      detector.stop();
      setDetected(null);
    };
  }, [enabled, stream]);

  if (!stream) {
    return (
      <div className="hand-gesture-panel hand-gesture-unavailable">
        <Hand size={18} />
        <span>Turn on your camera in the camera step to use hand gestures. The number buttons always work.</span>
      </div>
    );
  }

  return (
    <div className="hand-gesture-panel">
      <div className="hand-gesture-header">
        <div>
          <strong>CAMERA GESTURES</strong>
          <span>Show 0 to 5 fingers. Thumbs up is 6.</span>
        </div>
        <button
          type="button"
          className={enabled ? "active" : ""}
          onClick={() => setEnabled((value) => !value)}
          disabled={disabled}
        >
          <ScanLine size={16} />
          {enabled ? "TURN OFF" : "TURN ON"}
        </button>
      </div>

      {enabled && (
        <div className="hand-gesture-body">
          <video ref={videoRef} autoPlay muted playsInline />
          <div className="hand-gesture-readout">
            {status === "loading" && <span>Loading hand detection...</span>}
            {status === "ready" && (
              <span>{detected === null ? "Show your hand to the camera." : `Detected: ${detected}`}</span>
            )}
          </div>
        </div>
      )}
      {message && <p className="hand-gesture-error">{message}</p>}
    </div>
  );
}
