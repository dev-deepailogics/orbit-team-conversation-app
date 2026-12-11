import { useEffect, useState } from "react";
import type { Message } from "@orbit/types";

/** The workspace's built-in bot (apps/server/src/services/systemBot.ts): board activity, mention notes, welcomes. */
export const ORBIT_BOT_NAME = "Orbit Bot";

export const isOrbitBotMessage = (m: Pick<Message, "bot" | "parentMessageId">): boolean =>
  !m.parentMessageId && m.bot?.name === ORBIT_BOT_NAME;

/** Which tab a conversation is showing. */
export type ChatView = "messages" | "whiteboard" | "bot";

/**
 * Where Orbit Bot's posts appear, chosen by each person (saved on this device, like the time format):
 * "tab" (the default) keeps them in a separate "Orbit Bot" tab; "messages" shows them in the conversation as before.
 */
export type OrbitBotPlacement = "tab" | "messages";

const STORAGE_KEY = "orbit_bot_placement";
const CHANGE_EVENT = "orbit-bot-placement-change";
const DEFAULT_PLACEMENT: OrbitBotPlacement = "tab";

export function getOrbitBotPlacement(): OrbitBotPlacement {
  if (typeof window === "undefined") return DEFAULT_PLACEMENT;
  try {
    return localStorage.getItem(STORAGE_KEY) === "messages" ? "messages" : DEFAULT_PLACEMENT;
  } catch {
    return DEFAULT_PLACEMENT;
  }
}

export function setOrbitBotPlacement(placement: OrbitBotPlacement) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, placement);
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: placement }));
  } catch {
    // ignore
  }
}

export function useOrbitBotPlacement(): OrbitBotPlacement {
  const [placement, setPlacement] = useState<OrbitBotPlacement>(getOrbitBotPlacement);
  useEffect(() => {
    const sync = () => setPlacement(getOrbitBotPlacement());
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return placement;
}
