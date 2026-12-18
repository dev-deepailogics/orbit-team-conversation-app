import { memo, useCallback, useMemo } from 'react';
import { Alert, Linking, Platform, Text } from 'react-native';
import Markdown, { type ASTNode, type RenderRules } from 'react-native-markdown-display';
import { FONTS, MONO, perScheme, useTheme, type Scheme } from '@/lib/theme';
import { useOpenDirectMessage } from '@/features/workspaces/hooks/useOpenChannel';
import { isSafeHref } from '../link';
import { CHANNEL_MENTION, formatMentions, mentionTarget, type MentionMember } from '../mentions';

const mono = Platform.select({ ios: MONO, default: 'monospace' });
// Slack's message typography. Keys are react-native-markdown-display's rule names.
const styles = perScheme(c => {
  const heading = {
    color: c.foreground,
    fontFamily: FONTS.bold,
    marginTop: 4,
    marginBottom: 4,
  };
  const codeBlock = {
    backgroundColor: c.codeBg,
    borderColor: c.border,
    borderWidth: 1,
    borderRadius: 8,
    color: c.foreground,
    fontFamily: mono,
    fontSize: 13,
    lineHeight: 19,
    padding: 10,
  };

  return {
    body: {
      color: c.foreground,
      fontFamily: FONTS.regular,
      fontSize: 15,
      lineHeight: 22,
    },
    paragraph: { marginTop: 0, marginBottom: 2 },
    strong: { fontFamily: FONTS.bold },
    em: { fontFamily: FONTS.italic },
    link: { color: c.link, textDecorationLine: 'none' as const },
    heading1: { ...heading, fontSize: 22, lineHeight: 28 },
    heading2: { ...heading, fontSize: 18, lineHeight: 24 },
    heading3: { ...heading, fontSize: 16, lineHeight: 22 },
    bullet_list: { marginBottom: 2 },
    ordered_list: { marginBottom: 2 },
    blockquote: {
      backgroundColor: 'transparent',
      borderLeftColor: c.border,
      borderLeftWidth: 4,
      paddingHorizontal: 10,
      marginLeft: 0,
      marginBottom: 2,
    },
    code_inline: {
      backgroundColor: c.codeBg,
      borderColor: c.border,
      borderWidth: 1,
      color: c.destructive,
      fontFamily: mono,
      fontSize: 13,
      borderRadius: 4,
    },
    code_block: codeBlock,
    fence: { ...codeBlock, marginBottom: 4 },
    s: { textDecorationLine: 'line-through' as const },
  };
});

// Slack's mention chips: others in the accent colours, you and @channel highlighted.
const mentionStyles = perScheme(c => ({
  other: { color: c.accentForeground, backgroundColor: c.accent, fontFamily: FONTS.semibold },
  self: { color: c.highlightForeground, backgroundColor: c.highlight, fontFamily: FONTS.bold },
}));

// The plain text under a node (a link's label).
const textOf = (node: ASTNode): string => node.content || (node.children ?? []).map(textOf).join('');

// Returning false stops the library opening the URL itself.
const handleLinkPress = (url: string) => {
  if (isSafeHref(url))
    Linking.openURL(url).catch(() => Alert.alert('Cannot open link', url));
  return false;
};

// Links render as usual; mention:// links (from formatMentions) render as Slack's mention chips, which open a DM.
function makeRules(scheme: Scheme, me: string | undefined, onMention: (username: string) => void): RenderRules {
  return {
    link: (node, children, _parents, s) => {
      const href = node.attributes.href as string | undefined;
      const who = mentionTarget(href);
      if (who === null) {
        return (
          <Text key={node.key} style={s.link} onPress={() => href && handleLinkPress(href)}>
            {children}
          </Text>
        );
      }
      const everyone = who.toLowerCase() === CHANNEL_MENTION.username;
      const self = everyone || (!!me && who.toLowerCase() === me.toLowerCase());
      return (
        <Text
          key={node.key}
          style={mentionStyles[scheme][self ? 'self' : 'other']}
          onPress={everyone ? undefined : () => onMention(who)}
          accessibilityRole={everyone ? undefined : 'link'}
          accessibilityLabel={`Mention ${textOf(node)}`}
        >
          {` ${textOf(node)} `}
        </Text>
      );
    },
  };
}

interface Props {
  content: string;
  // Channel members, so "@Full Name" mentions are shown in full (see mentionMembersOf).
  mentionMembers?: MentionMember[];
  // The signed-in user's username: mentions of them are highlighted.
  me?: string;
}

export const MarkdownText = memo(function MarkdownTextView({ content, mentionMembers, me }: Props) {
  const { scheme } = useTheme();
  const markdown = useMemo(() => formatMentions(content, mentionMembers), [content, mentionMembers]);
  const openDM = useOpenDirectMessage();
  // ponytail: Slack opens a profile card first; mobile has no profile screen, so a mention goes straight to the DM.
  const onMention = useCallback(
    (username: string) => {
      const id = mentionMembers?.find(m => m.username.toLowerCase() === username.toLowerCase())?.id;
      if (id) openDM(id);
    },
    [mentionMembers, openDM],
  );
  const rules = useMemo(() => makeRules(scheme, me, onMention), [scheme, me, onMention]);

  return (
    <Markdown style={styles[scheme]} rules={rules} onLinkPress={handleLinkPress}>
      {markdown}
    </Markdown>
  );
});
