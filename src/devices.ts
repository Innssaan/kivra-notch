import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { inTauri } from "./settings";

export type Controller = {
  id: string;
  name: string;
  connection: "usb" | "bluetooth" | "wireless";
  percent: number | null;
  level: "empty" | "low" | "medium" | "full" | null;
  charging: boolean;
};

/** Connected game controllers with battery, refreshed by the Rust scanner (every 20 s). */
export function useControllers(): Controller[] {
  const [list, setList] = useState<Controller[]>([]);
  useEffect(() => {
    if (!inTauri) return;
    const load = () => invoke<Controller[]>("devices_list").then(setList).catch(() => {});
    load();
    const un = listen("devices-changed", load);
    return () => void un.then((f) => f());
  }, []);
  return list;
}

const LEVEL_PCT = { empty: 5, low: 25, medium: 60, full: 100 } as const;
/** Fill fraction for the battery bar (Xbox pads only report a level). */
export const batteryFraction = (c: Controller) => (c.percent ?? (c.level ? LEVEL_PCT[c.level] : 0)) / 100;
