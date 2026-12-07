import { useEffect, useRef } from "react";
import { Camera, UserRound } from "lucide-react";
import "./PlayerCamera.css";

// Shows a live video when a stream is provided. Without one it keeps the original placeholder.
export default function PlayerCamera({ player, role, stream = null, muted = false }) {
  const videoRef = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream || null;
    if (stream) video.play().catch(() => {});
  }, [stream]);

  return (
    <section className="player-camera">
      <div className="player-camera-preview">
        {stream ? (
          <video
            ref={videoRef}
            className="player-camera-video"
            autoPlay
            playsInline
            muted={muted}
          />
        ) : (
          <>
            <UserRound size={42} />
            <span>CAMERA PREVIEW</span>
            <small>Camera not connected</small>
          </>
        )}
      </div>

      <div className="player-camera-info">
        <div>
          <strong>{player}</strong>
          <span>{role}</span>
        </div>
        <Camera size={19} />
      </div>
    </section>
  );
}
