import { memo, useEffect, useState } from "react";

export type Mood = "idle" | "music" | "excited" | "sleepy" | "focus";

/**
 * Two little eyes that live in the compact notch. They blink, glance around, bob to music,
 * squint happily now and then, widen when the cursor comes close and get drowsy late at night.
 * A handful of state changes per few seconds drive CSS transitions on transform only. The eyes
 * are plain elements on their own GPU layers, so blinking, glancing and bobbing glide at the
 * display's refresh rate without repainting (an SVG eye with a glow filter re-rasterizes).
 */
function Pet({ mood, big = false }: { mood: Mood; big?: boolean }) {
  const [blink, setBlink] = useState(false);
  const [look, setLook] = useState(0); // -1 left, 0 center, 1 right
  const [happy, setHappy] = useState(false);

  // Blink at a natural, uneven rhythm; sometimes a double blink.
  useEffect(() => {
    let alive = true;
    let timer = 0;
    const next = () => {
      const wait = mood === "sleepy" ? 1800 + Math.random() * 2500 : 2200 + Math.random() * 4200;
      timer = window.setTimeout(() => {
        if (!alive) return;
        setBlink(true);
        window.setTimeout(() => alive && setBlink(false), mood === "sleepy" ? 380 : 130);
        if (Math.random() < 0.2) {
          window.setTimeout(() => alive && setBlink(true), 260);
          window.setTimeout(() => alive && setBlink(false), 390);
        }
        next();
      }, wait);
    };
    next();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [mood]);

  // Glance around now and then; stay centered when excited or drowsy. The big eyes roam further,
  // sometimes looking up or down too.
  useEffect(() => {
    if (mood === "excited" || mood === "sleepy") return setLook(0);
    const id = window.setInterval(() => {
      const r = Math.random();
      setLook(r < 0.22 ? -1 : r < 0.44 ? 1 : big && r < 0.56 ? 2 : big && r < 0.66 ? 3 : 0);
    }, (big ? 2200 : 3200) + Math.random() * 1800);
    return () => clearInterval(id);
  }, [mood, big]);

  // Enjoying the music: a happy squint every few seconds.
  useEffect(() => {
    if (mood !== "music") return setHappy(false);
    const id = window.setInterval(() => {
      setHappy(true);
      window.setTimeout(() => setHappy(false), 1300);
    }, 7000);
    return () => clearInterval(id);
  }, [mood]);

  const cls = ["pet", big && "pet-big", `pet-${mood}`, look === 2 && "look-u", look === 3 && "look-d", blink && "blink", happy && "happy", look < 0 && "look-l", look > 0 && "look-r"].filter(Boolean).join(" ");
  return (
    <span className={cls} aria-hidden>
      <span className="pet-bob">
        {happy ? (
          <svg className="pet-happy" width={big ? 50 : 24} height={big ? 30 : 16} viewBox="0 0 24 16">
            <path d="M3.5 10 Q6.5 5 9.5 10" />
            <path d="M14.5 10 Q17.5 5 20.5 10" />
          </svg>
        ) : (
          <span className="pet-eyes">
            <i className="eye" />
            <i className="eye" />
          </span>
        )}
      </span>
    </span>
  );
}

export default memo(Pet);
