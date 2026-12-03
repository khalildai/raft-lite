import type { RaftLiteStore } from "../db/store.ts";
import { MAX_AGENT_HOPS, type AgentRecord, type MessageRecord, type WakeRequest } from "../shared/types.ts";

const ASCII_HANDLE_CHAR_RE = /[a-zA-Z0-9_-]/;
const ASCII_PREFIX_WORD_RE = /[a-zA-Z0-9_]/;

/**
 * Finds all member agents explicitly `@mentioned` in `content`.
 * Supports both ASCII handles (`@ajie`, case-insensitive, handle-boundary aware so `@ajie-2`
 * does not falsely match `@ajie`) and Unicode/Chinese display names (`@阿杰`, including
 * natural Chinese prose without spaces such as `请@阿杰看看`).
 */
function findMentionedMembers(content: string, members: AgentRecord[]): AgentRecord[] {
  if (!content.includes("@") || members.length === 0) {
    return [];
  }

  const lowerContent = content.toLowerCase();
  const matchedIds = new Set<string>();

  for (let i = 0; i < content.length; i++) {
    if (content[i] !== "@") continue;

    // Ignore email-like tokens such as `dev@ajie.com`
    if (i > 0 && ASCII_PREFIX_WORD_RE.test(content[i - 1]!)) {
      continue;
    }

    const restLower = lowerContent.slice(i + 1);
    if (!restLower) continue;

    let bestMatchLen = 0;
    let bestAgents: AgentRecord[] = [];

    for (const member of members) {
      const candidates = [member.handle.toLowerCase()];
      const trimmedName = member.name.trim().toLowerCase();
      if (trimmedName && trimmedName !== member.handle.toLowerCase()) {
        candidates.push(trimmedName);
      }

      for (const token of candidates) {
        if (!token || !restLower.startsWith(token)) continue;

        const nextChar = content[i + 1 + token.length];
        // Ensure handle/ASCII tokens don't match prefixes of longer handles/numbers (e.g. `@ajie-2` or `@阿杰2`)
        if (nextChar !== undefined && ASCII_HANDLE_CHAR_RE.test(nextChar)) {
          continue;
        }

        if (token.length > bestMatchLen) {
          bestMatchLen = token.length;
          bestAgents = [member];
        } else if (token.length === bestMatchLen && !bestAgents.includes(member)) {
          bestAgents.push(member);
        }
      }
    }

    for (const agent of bestAgents) {
      matchedIds.add(agent.id);
    }
  }

  return members.filter((m) => matchedIds.has(m.id));
}

export function computeWakeTargets(params: {
  store: RaftLiteStore;
  channelId: string;
  message: MessageRecord;
}): WakeRequest[] {
  const { store, channelId, message } = params;

  if (message.senderKind === "system") {
    return [];
  }

  const trimmed = message.content.trim();
  if (message.senderKind === "human" && trimmed.startsWith("/note")) {
    return [];
  }

  if (message.senderKind === "agent" && message.hops >= MAX_AGENT_HOPS) {
    return [];
  }

  const members = store
    .listChannelAgents(channelId)
    .filter(
      (agent) =>
        !(message.senderKind === "agent" && agent.id === message.senderId) &&
        agent.id !== message.senderId,
    );

  // The Chief Assistant (@assistant / @助手) is reachable on-demand via explicit @mention
  // in ANY channel without needing to be added as a permanent broadcast member.
  const assistant = store.getAssistantAgent(false);
  const mentionablePool = [...members];
  if (
    assistant &&
    assistant.id !== message.senderId &&
    !mentionablePool.some((m) => m.id === assistant.id)
  ) {
    mentionablePool.push(assistant);
  }

  if (mentionablePool.length === 0) {
    return [];
  }

  const mentioned = findMentionedMembers(message.content, mentionablePool);

  let targets: AgentRecord[] = [];
  if (mentioned.length > 0) {
    targets = mentioned;
    for (const target of targets) {
      if (
        assistant &&
        target.id === assistant.id &&
        !members.some((m) => m.id === assistant.id) &&
        !store.hasAgentReadCursor(channelId, assistant.id)
      ) {
        store.advanceAgentReadCursor(channelId, assistant.id, Math.max(0, message.seq - 10));
      }
    }
  } else if (message.senderKind === "human") {
    targets = members;
  } else {
    // Agent message without explicit @mention does not wake anyone
    return [];
  }

  if (targets.length === 0) {
    return [];
  }

  return targets.map((agent) => ({
    agentId: agent.id,
    channelId,
    triggerSeq: message.seq,
    triggerHops: message.hops,
  }));
}
