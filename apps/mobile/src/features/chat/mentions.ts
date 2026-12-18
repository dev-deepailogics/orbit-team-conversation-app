// @mentions, kept identical to web (apps/web/src/components/chat/RichTextEditor.tsx and MarkdownRenderer.tsx) and the
// server's matcher (apps/server/src/services/mentionParser.ts): a message carries plain "@Display Name" or "@username";
// the server notifies whoever it names. Nothing else marks a mention.

import type { Channel } from '@orbit/types';

export interface MentionMember {
  id?: string;
  username: string;
  displayName?: string | null;
  avatarUrl?: string | null;
}

/** `@channel` notifies everyone in the channel (offered first in channels, not in DMs). */
export const CHANNEL_MENTION: MentionMember = { id: '__channel__', username: 'channel', displayName: 'Notify everyone in this channel' };

const MAX_SUGGESTIONS = 8;

/**
 * Text written after "@" for a picked member: their display name (what people read), else the username. Names that
 * would break the markdown link web renders ([ ] ( ) @) or the editor's unescaped HTML attribute (" < > &) keep the
 * username, which the server always matches.
 */
export function mentionLabel(m: MentionMember): string {
  const display = m.displayName?.trim();
  return m !== CHANNEL_MENTION && display && !/[[\]()@"<>&]/.test(display) ? display : m.username;
}

/** Suggestions for the text typed after "@": names starting with it first, then names containing it. */
export function mentionSuggestions(members: MentionMember[], query: string, includeChannel: boolean): MentionMember[] {
  const q = query.trim().toLowerCase();
  const options = includeChannel && members.length > 0 ? [CHANNEL_MENTION, ...members] : members;
  const fields = (m: MentionMember) => [m.username.toLowerCase(), (m.displayName ?? '').toLowerCase()];
  const starts = options.filter(m => fields(m).some(f => f.startsWith(q) || f.split(/\s+/).some(w => w.startsWith(q))));
  const contains = options.filter(m => !starts.includes(m) && fields(m).some(f => f.includes(q)));
  return [...starts, ...contains].slice(0, MAX_SUGGESTIONS);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// `@Full Name` of known members, longest first so "@Alex Morgan" wins over "@Alex". Cached per members array (the
// store hands out the same array until the channel changes), so each message doesn't rebuild it.
const patternCache = new WeakMap<MentionMember[], { re: RegExp; byName: Map<string, string> } | null>();

function fullNamePattern(members: MentionMember[]) {
  if (patternCache.has(members)) return patternCache.get(members)!;
  const byName = new Map<string, string>();
  const usernames = new Set(members.map(m => m.username.toLowerCase()));
  for (const m of members) {
    const name = m.displayName?.trim();
    if (!name || /[[\]()@]/.test(name)) continue;
    // One-word names that are someone's username: the @username rule already links those.
    if (!/\s/.test(name) && usernames.has(name.toLowerCase())) continue;
    if (!byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), m.username);
  }
  const alternatives = [...byName.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp);
  const pattern = alternatives.length ? { re: new RegExp(`(^|[\\s(])@(${alternatives.join('|')})(?![\\w])`, 'gi'), byName } : null;
  patternCache.set(members, pattern);
  return pattern;
}

/** Turns @mentions into `[@Name](mention://username)` links for rendering, leaving code untouched. */
export function formatMentions(text: string, members: MentionMember[] = []): string {
  if (!text || !text.includes('@')) return text;
  const fullName = fullNamePattern(members);
  return text
    .split(/(```[\s\S]*?```|`[^`]*`)/g)
    .map(part => {
      if (part.startsWith('`')) return part;
      let out = part;
      if (fullName) {
        out = out.replace(fullName.re, (_m, lead: string, name: string) => `${lead}[@${name}](mention://${fullName.byName.get(name.toLowerCase())})`);
      }
      // Plain @username (not already inside a link made above: those are preceded by "["), shown as the person's name.
      return out.replace(/(^|[\s(])@([a-zA-Z0-9_.-]+)/g, (_m, lead: string, username: string) => {
        const name = displayNameOf(members, username);
        return `${lead}[@${name ?? username}](mention://${username})`;
      });
    })
    .join('');
}

// A member's display name, unless it would break the markdown link it's put in.
function displayNameOf(members: MentionMember[], username: string): string | undefined {
  const name = members.find(m => m.username.toLowerCase() === username.toLowerCase())?.displayName?.trim();
  return name && !/[[\]()@]/.test(name) ? name : undefined;
}

/** The username a `mention://` link points at, or null for any other link. */
export const mentionTarget = (href: string | undefined): string | null =>
  href?.startsWith('mention://') ? decodeURIComponent(href.slice('mention://'.length)) : null;

// One converted list per members array (the store keeps it until it changes), so every message shares it and its name
// pattern.
type Membership = { user?: { id: string; username: string; displayName?: string | null; avatarUrl?: string | null } | null };
const membersCache = new WeakMap<Membership[], MentionMember[]>();
const NO_MEMBERS: MentionMember[] = [];

/** Channel or workspace members as mention candidates. */
export function toMentionMembers(members: Membership[] | undefined): MentionMember[] {
  if (!members) return NO_MEMBERS;
  let list = membersCache.get(members);
  if (!list) {
    list = members.flatMap(m => (m.user ? [{ id: m.user.id, username: m.user.username, displayName: m.user.displayName, avatarUrl: m.user.avatarUrl }] : []));
    membersCache.set(members, list);
  }
  return list;
}

/** A channel's members as mention candidates. None in anonymous channels: a mention would unmask who's who. */
export const mentionMembersOf = (channel: Channel | undefined): MentionMember[] =>
  channel?.isAnonymous ? NO_MEMBERS : toMentionMembers(channel?.members);

/**
 * Who a message's mentions can name: everyone in the workspace (a DM can mention someone outside it). None in anonymous
 * channels, as above.
 */
export const mentionDirectoryOf = (channel: Channel | undefined, workspaceMembers: Membership[] | undefined) =>
  channel?.isAnonymous ? NO_MEMBERS : toMentionMembers(workspaceMembers);
