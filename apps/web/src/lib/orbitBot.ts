import type { Message } from "@orbit/types";

/** The workspace's built-in bot (apps/server/src/services/systemBot.ts) — board activity and mention notes. */
export const ORBIT_BOT_NAME = "Orbit Bot";

/** Orbit Bot's posts live in their own "Orbit Bot" tab of a conversation, not among the people's messages. */
export const isOrbitBotMessage = (m: Pick<Message, "bot" | "parentMessageId">): boolean =>
  !m.parentMessageId && m.bot?.name === ORBIT_BOT_NAME;

/** Which tab a conversation is showing. */
export type ChatView = "messages" | "whiteboard" | "bot";
