import { memo, useEffect, useState } from "react";
import Pet, { Mood } from "./Pet";

const EYES_MS = 11_000;
const CLOCK_MS = 4_500;
const SWAP_MS = 420; // eyes close / digits rise

/**
 * The idle notch: big eyes that wander, taking turns with the clock. When it is the clock's turn
 * the eyes squeeze shut and sink, then the digits rise one by one; going back, the digits drop
 * away and the eyes pop open. Nothing animates between swaps.
 */
function IdleFace({ clock, mood, swap = true }: { clock: string; mood: Mood; swap?: boolean }) {
  const [phase, setPhase] = useState<"eyes" | "toClock" | "clock" | "toEyes">("eyes");

  useEffect(() => {
    if (!swap) {
      setPhase("eyes");
      return;
    }
    const wait = { eyes: EYES_MS, toClock: SWAP_MS, clock: CLOCK_MS, toEyes: SWAP_MS }[phase];
    const next = { eyes: "toClock", toClock: "clock", clock: "toEyes", toEyes: "eyes" } as const;
    const id = window.setTimeout(() => setPhase(next[phase]), wait);
    return () => clearTimeout(id);
  }, [phase, swap]);

  const showClock = phase === "toClock" || phase === "clock";
  return (
    <span className={`idle-face phase-${phase}`} aria-label={clock}>
      <span className="face-eyes" aria-hidden>
        <Pet mood={showClock ? "sleepy" : mood} big />
      </span>
      <span className="face-clock mono" aria-hidden={!showClock}>
        {clock.split("").map((ch, i) => (
          <span key={i} className={ch === ":" ? "colon" : "digit"} style={{ transitionDelay: `${showClock ? 90 + i * 55 : i * 25}ms` }}>
            {ch}
          </span>
        ))}
      </span>
    </span>
  );
}

export default memo(IdleFace);
