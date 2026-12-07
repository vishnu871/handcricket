// Hand gesture detection for hand cricket (numbers 0 to 6).
//
// Gesture to number mapping (the usual hand cricket signs):
//   fist                              -> 0
//   1 to 4 fingers up, thumb folded   -> 1 to 4
//   four fingers up plus thumb out    -> 5  (open hand)
//   thumb out, four fingers folded    -> 6  (thumbs up)
//
// classifyHand() is pure and unit tested. The MediaPipe loader below needs a browser,
// a camera and network access to the model files.

const WRIST = 0;
const THUMB_IP = 3;
const THUMB_TIP = 4;
const INDEX_MCP = 5;
const PINKY_MCP = 17;
// [tip, pip] landmark indexes for index, middle, ring and pinky fingers.
const FINGERS = [
  [8, 6],
  [12, 10],
  [16, 14],
  [20, 18],
];

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
}

// landmarks: the 21 MediaPipe hand landmarks ({x, y, z} each). Returns 0-6 or null.
export function classifyHand(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length < 21) return null;

  // A finger is up when its tip is farther from the wrist than its middle joint.
  // This works for any hand rotation, unlike comparing y coordinates.
  const raised = FINGERS.filter(
    ([tip, pip]) => distance(landmarks[tip], landmarks[WRIST]) > distance(landmarks[pip], landmarks[WRIST]) * 1.05,
  ).length;

  // The thumb is out when its tip is clearly away from the base of the pinky.
  const thumbOut =
    distance(landmarks[THUMB_TIP], landmarks[PINKY_MCP]) >
    distance(landmarks[THUMB_IP], landmarks[PINKY_MCP]) * 1.1 &&
    distance(landmarks[THUMB_TIP], landmarks[INDEX_MCP]) > distance(landmarks[INDEX_MCP], landmarks[PINKY_MCP]) * 0.55;

  if (raised === 0) return thumbOut ? 6 : 0;
  if (raised === 4) return thumbOut ? 5 : 4;
  return raised; // 1 to 3 fingers (the thumb is ignored)
}

// Only report a number once it has been seen on several frames in a row.
export function createStabilizer(requiredFrames = 8) {
  let candidate = null;
  let count = 0;
  return {
    push(value) {
      if (value === null || value === undefined) {
        candidate = null;
        count = 0;
        return null;
      }
      if (value === candidate) {
        count += 1;
      } else {
        candidate = value;
        count = 1;
      }
      return count >= requiredFrames ? candidate : null;
    },
    reset() {
      candidate = null;
      count = 0;
    },
  };
}

const MEDIAPIPE_WASM_URL =
  import.meta.env?.VITE_MEDIAPIPE_WASM_URL ||
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm";
const HAND_MODEL_URL =
  import.meta.env?.VITE_HAND_MODEL_URL ||
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

// Starts detecting on a <video> element. Callbacks:
//   onGesture(number | null)  - stable detected number, or null when no clear hand
//   onStatus("loading" | "ready" | "error", message?)
// Returns { stop }. Manual number buttons must always remain available as a fallback.
export function createHandDetector({ onGesture, onStatus }) {
  let stopped = false;
  let landmarker = null;
  let frameRequest = null;
  const stabilizer = createStabilizer();

  async function start(video) {
    onStatus?.("loading");
    try {
      const { FilesetResolver, HandLandmarker } = await import("@mediapipe/tasks-vision");
      const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
      if (stopped) return;

      const options = (delegate) => ({
        baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate },
        runningMode: "VIDEO",
        numHands: 1,
      });
      try {
        landmarker = await HandLandmarker.createFromOptions(fileset, options("GPU"));
      } catch {
        landmarker = await HandLandmarker.createFromOptions(fileset, options("CPU"));
      }
      if (stopped) {
        landmarker.close();
        return;
      }
      onStatus?.("ready");

      let lastVideoTime = -1;
      const loop = () => {
        if (stopped) return;
        if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
          lastVideoTime = video.currentTime;
          const result = landmarker.detectForVideo(video, performance.now());
          const hand = result.landmarks?.[0];
          onGesture?.(stabilizer.push(hand ? classifyHand(hand) : null));
        }
        frameRequest = window.requestAnimationFrame(loop);
      };
      loop();
    } catch (error) {
      console.error("Hand detection failed to start:", error);
      onStatus?.("error", "Camera gestures are unavailable. Use the number buttons instead.");
    }
  }

  return {
    start,
    stop() {
      stopped = true;
      if (frameRequest) window.cancelAnimationFrame(frameRequest);
      landmarker?.close();
      landmarker = null;
      stabilizer.reset();
    },
  };
}
