import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Platform, Pressable, ScrollView, View } from 'react-native';
import { AtSign, Megaphone, Mic, Paperclip, SendHorizontal, X } from '@/components/icons';
import { Avatar } from '@/components/Avatar';
import {
  EnrichedTextInput,
  type EnrichedTextInputInstance,
  type OnChangeSelectionEvent,
  type OnChangeStateEvent,
} from 'react-native-enriched-html';
import { FormatToolbar, type Format } from '@/components/rich-text/FormatToolbar';
import { LinkSheet } from '@/components/rich-text/LinkSheet';
import { RICH_HTML_STYLE, RICH_INPUT_TEXT } from '@/components/rich-text/RichTextInput';
import { perScheme, useTheme } from '@/lib/theme';
import { Text } from '@/components/ui/text';
import { cn } from '@/lib/utils';
import { htmlToMarkdown } from '../htmlToMarkdown';
import { CHANNEL_MENTION, mentionLabel, mentionSuggestions, type MentionMember } from '../mentions';
import { useAttachments } from '../hooks/useAttachments';
import { canCompress } from '../services/compressMedia';
import { uploadFile, type StagedAttachment } from '../services/chatApi';
import { getErrorMessage } from '@/lib/api';
import type { VoiceClip } from '../hooks/useVoiceRecorder';
import { VOICE_MIME, voiceFileName } from '../voice';
import { formatBytes, isImage } from '../utils';
import { AttachSheet } from './AttachSheet';
import { ImageEditor } from './ImageEditor';
import { VoiceRecorderBar } from './VoiceRecorderBar';

interface Props {
  channelId: string;
  placeholder: string;
  // Receives the message as markdown (may be empty when only files are attached). Resolve true when sent, so the draft is only cleared on success.
  onSend: (markdown: string, attachments: StagedAttachment[]) => Promise<boolean>;
  onTyping?: (isTyping: boolean) => void;
  // Who can be @mentioned here (see mentionMembersOf); none turns mentions off. channelMention offers @channel first.
  mentionMembers?: MentionMember[];
  channelMention?: boolean;
  // Offer voice messages (off in anonymous conversations).
  voice?: boolean;
}

const NO_MEMBERS: MentionMember[] = [];

const TYPING_IDLE_MS = 3000;

// Keeps the editor mounted (and what's typed in it) while the voice recorder takes its place.
const HIDDEN = { display: 'none' as const };

const inputStyle = perScheme((_, scheme) => ({
  ...RICH_INPUT_TEXT[scheme],
  minHeight: 40,
  maxHeight: 160,
  paddingHorizontal: 16,
  paddingTop: 12,
  paddingBottom: 4,
}));

export function Composer({ channelId, placeholder, onSend, onTyping, mentionMembers = NO_MEMBERS, channelMention = false, voice = false }: Props) {
  const { colors, scheme } = useTheme();
  const editor = useRef<EnrichedTextInputInstance>(null);
  const [state, setState] = useState<OnChangeStateEvent>();
  const [selection, setSelection] = useState<OnChangeSelectionEvent>({
    start: 0,
    end: 0,
    text: '',
  });
  const [hasText, setHasText] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [showAttach, setShowAttach] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  // What's typed after "@" while the editor's mention flow is open (null: closed).
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const canMention = mentionMembers.length > 0;
  const suggestions = mentionQuery === null ? [] : mentionSuggestions(mentionMembers, mentionQuery, channelMention);
  const attachments = useAttachments(channelId);
  // Key of the photo open in the editor (looked up each render so HD changes show there too).
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const editing = attachments.files.find(f => f.key === editingKey) ?? null;
  // iOS can't present the picker until the sheet's modal has finished dismissing (see Sheet's onDismiss).
  const pendingPick = useRef<() => void>(undefined);
  const typing = useRef(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Read the latest callback in the unmount cleanup without re-running the effect.
  const onTypingRef = useRef(onTyping);
  onTypingRef.current = onTyping;

  const stopTyping = () => {
    clearTimeout(idleTimer.current);
    if (typing.current) {
      typing.current = false;
      onTypingRef.current?.(false);
    }
  };

  useEffect(() => stopTyping, []);

  const handleChangeText = (value: string) => {
    setHasText(!!value.trim());
    if (!value.trim()) return stopTyping();
    if (!typing.current) {
      typing.current = true;
      onTyping?.(true);
    }
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(stopTyping, TYPING_IDLE_MS);
  };

  const handleFormat = (format: Format) => {
    const e = editor.current;
    if (!e) return;
    const actions: Record<Format, () => void> = {
      bold: e.toggleBold,
      italic: e.toggleItalic,
      strike: e.toggleStrikeThrough,
      h1: e.toggleH1,
      h2: e.toggleH2,
      bullet: e.toggleUnorderedList,
      numbered: e.toggleOrderedList,
      quote: e.toggleBlockQuote,
      code: e.toggleInlineCode,
      codeblock: e.toggleCodeBlock,
      link: () => setShowLink(true),
    };
    actions[format]();
  };

  // Replaces the typed "@que" with a mention chip; it goes out as "@Name" (see htmlToMarkdown).
  const pickMention = (m: MentionMember) => {
    editor.current?.setMention('@', mentionLabel(m), { username: m.username });
    setMentionQuery(null);
  };

  const choosePicker = (launch: () => void) => {
    setShowAttach(false);
    if (Platform.OS === 'ios') pendingPick.current = launch;
    else launch();
  };

  const canSend = (hasText || attachments.files.length > 0) && !attachments.isUploading && !isSending;

  const handleSend = async () => {
    if (!canSend) return;
    const markdown = htmlToMarkdown((await editor.current?.getHTML()) ?? '');
    if (!markdown && !attachments.staged.length) return;
    stopTyping();
    setIsSending(true);
    const sent = await onSend(markdown, attachments.staged);
    setIsSending(false);
    if (sent) {
      editor.current?.setValue('');
      setHasText(false);
      setMentionQuery(null);
      attachments.clear();
    }
  };

  // A voice message goes out on its own (like web), leaving any typed text and picked files in the composer.
  const sendVoice = async (clip: VoiceClip) => {
    let staged: StagedAttachment;
    try {
      staged = await uploadFile(channelId, { uri: clip.uri, name: voiceFileName(new Date()), type: VOICE_MIME });
    } catch (err) {
      Alert.alert('Voice message not sent', getErrorMessage(err, 'Please try again.'));
      return false;
    }
    return onSend('', [{ ...staged, voice: { durationMs: Math.round(clip.durationMs), waveform: clip.waveform } }]);
  };

  return (
    // Slack's mobile composer: full-width field on top, formatting + send on the row beneath.
    <View className="border-t border-border bg-background">
      {voiceOpen && <VoiceRecorderBar onSend={sendVoice} onClose={() => setVoiceOpen(false)} />}
      <View style={voiceOpen ? HIDDEN : undefined}>
        {suggestions.length > 0 && (
          // At most 8 members, so a plain ScrollView. Taps must land while the keyboard is up.
          <ScrollView className="max-h-60 border-b border-border" keyboardShouldPersistTaps="always">
            {suggestions.map(m => {
              const everyone = m === CHANNEL_MENTION;
              return (
                <Pressable
                  key={m.id ?? m.username}
                  onPress={() => pickMention(m)}
                  className="min-h-[48px] flex-row items-center gap-3 px-4 py-1.5 active:bg-muted"
                  accessibilityRole="button"
                  accessibilityLabel={`Mention ${everyone ? 'everyone in this channel' : mentionLabel(m)}`}
                >
                  {everyone ? (
                    <View className="h-8 w-8 items-center justify-center rounded-lg bg-muted">
                      <Megaphone size={16} color={colors.mutedForeground} />
                    </View>
                  ) : (
                    <Avatar name={m.displayName || m.username} url={m.avatarUrl} className="h-8 w-8" />
                  )}
                  <View className="flex-1">
                    <Text className="font-bold" numberOfLines={1}>
                      {everyone ? '@channel' : m.displayName || m.username}
                    </Text>
                    <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                      {everyone ? m.displayName : `@${m.username}`}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        )}
        <EnrichedTextInput
          ref={editor}
          placeholder={placeholder}
          placeholderTextColor={colors.subtle}
          cursorColor={colors.link}
          selectionColor={colors.link}
          htmlStyle={RICH_HTML_STYLE[scheme]}
          style={inputStyle[scheme]}
          onChangeText={e => handleChangeText(e.nativeEvent.value)}
          onChangeState={e => setState(e.nativeEvent)}
          onChangeSelection={e => setSelection(e.nativeEvent)}
          // The editor saves pasted images to temp file:// paths; stage them like picked photos.
          onPasteImages={e =>
            attachments.add(
              e.nativeEvent.images.map(img => ({
                uri: img.uri,
                name: img.uri.split('/').pop() || 'pasted-image',
                type: img.type,
              })),
            )
          }
          mentionIndicators={canMention ? ['@'] : []}
          onStartMention={() => setMentionQuery('')}
          onChangeMention={e => setMentionQuery(e.text)}
          onEndMention={() => setMentionQuery(null)}
        />
        {attachments.files.length > 0 && (
          // A handful of local picks, not server data, so a plain ScrollView is fine.
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2 px-4 pb-1 pt-2" keyboardShouldPersistTaps="handled">
            {attachments.files.map(f => (
              <View key={f.key} className="h-16 justify-center overflow-hidden rounded-lg border border-border bg-muted">
                {isImage(f.type) ? (
                  <Pressable
                    onPress={() => setEditingKey(f.key)}
                    // GIFs would lose their animation once drawn on, so they open nothing.
                    disabled={!canCompress(f.type)}
                    accessibilityRole="button"
                    accessibilityLabel={`Edit ${f.name}`}
                  >
                    <Image source={{ uri: f.uri }} className="h-16 w-16" />
                  </Pressable>
                ) : (
                  <View className="w-36 flex-row items-center gap-1.5 px-2.5">
                    <Paperclip size={14} color={colors.mutedForeground} />
                    <Text className="shrink text-sm font-bold" numberOfLines={2}>
                      {f.name}
                    </Text>
                  </View>
                )}
                {/* Size as uploaded (after compression), so the saving is visible. */}
                {!!f.staged && (
                  <Text className="absolute bottom-0 left-0 right-0 bg-overlay/50 text-center text-2xs text-overlay-foreground">
                    {formatBytes(f.staged.fileSize)}
                  </Text>
                )}
                {!f.staged && (
                  <View className="absolute inset-0 items-center justify-center bg-background/60">
                    <ActivityIndicator color={colors.foreground} size="small" />
                  </View>
                )}
                {canCompress(f.type) && (
                  <Pressable
                    onPress={() => attachments.setHd(f.key, !f.hd)}
                    hitSlop={8}
                    className={cn('absolute left-1 top-1 h-5 justify-center rounded px-1', f.hd ? 'bg-primary' : 'bg-overlay/50')}
                    accessibilityRole="switch"
                    accessibilityLabel={`Send ${f.name} in HD`}
                    accessibilityState={{ checked: f.hd }}
                  >
                    <Text className={cn('text-2xs font-bold', f.hd ? 'text-primary-foreground' : 'text-overlay-foreground')}>HD</Text>
                  </Pressable>
                )}
                <Pressable
                  onPress={() => attachments.remove(f.key)}
                  hitSlop={10}
                  className="absolute right-1 top-1 h-5 w-5 items-center justify-center rounded-full bg-foreground"
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${f.name}`}
                >
                  <X size={12} color={colors.background} strokeWidth={3} />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        )}
        <View className="flex-row items-center gap-2 pb-1.5 pl-2 pr-3">
          <Pressable
            onPress={() => setShowAttach(true)}
            hitSlop={6}
            className="h-9 w-9 items-center justify-center rounded-lg active:bg-muted"
            accessibilityRole="button"
            accessibilityLabel="Attach files"
          >
            <Paperclip size={19} color={colors.mutedForeground} />
          </Pressable>
          {canMention && (
            <Pressable
              onPress={() => editor.current?.startMention('@')}
              hitSlop={6}
              className="h-9 w-9 items-center justify-center rounded-lg active:bg-muted"
              accessibilityRole="button"
              accessibilityLabel="Mention someone"
            >
              <AtSign size={19} color={colors.mutedForeground} />
            </Pressable>
          )}
          {voice && (
            <Pressable
              onPress={() => {
                stopTyping();
                setVoiceOpen(true);
              }}
              hitSlop={6}
              className="h-9 w-9 items-center justify-center rounded-lg active:bg-muted"
              accessibilityRole="button"
              accessibilityLabel="Record a voice message"
            >
              <Mic size={19} color={colors.mutedForeground} />
            </Pressable>
          )}
          <View className="flex-1">
            <FormatToolbar state={state} onPress={handleFormat} />
          </View>
          <Pressable
            onPress={handleSend}
            disabled={!canSend}
            hitSlop={6}
            className={cn('h-9 w-9 items-center justify-center rounded-lg', canSend && 'bg-primary active:bg-primary/90')}
            accessibilityRole="button"
            accessibilityLabel="Send message"
            accessibilityState={{ disabled: !canSend }}
          >
            {isSending ? (
              <ActivityIndicator color={colors.mutedForeground} size="small" />
            ) : (
              <SendHorizontal size={18} strokeWidth={2.25} color={canSend ? colors.primaryForeground : colors.subtle} />
            )}
          </Pressable>
        </View>
      </View>
      <AttachSheet
        visible={showAttach}
        onClose={() => setShowAttach(false)}
        onDismiss={() => {
          pendingPick.current?.();
          pendingPick.current = undefined;
        }}
        onPickMedia={() => choosePicker(attachments.pickMedia)}
        onPickFiles={() => choosePicker(attachments.pickFiles)}
      />
      <ImageEditor
        file={editing}
        hd={!!editing?.hd}
        onToggleHd={() => editing && attachments.setHd(editing.key, !editing.hd)}
        onClose={() => setEditingKey(null)}
        onSave={edited => editing && attachments.replace(editing.key, edited)}
      />
      <LinkSheet
        visible={showLink}
        hasSelection={selection.end > selection.start}
        onClose={() => {
          setShowLink(false);
          editor.current?.focus();
        }}
        onSubmit={(url, label) =>
          editor.current?.setLink(
            selection.start,
            selection.end,
            selection.text || label.trim() || url,
            url,
          )
        }
      />
    </View>
  );
}
