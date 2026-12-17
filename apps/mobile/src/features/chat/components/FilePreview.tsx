import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  View,
} from 'react-native';
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fs, open } from 'react-native-blob-util';
import Pdf from 'react-native-pdf';
import type { Attachment } from '@orbit/types';
import { Download, ExternalLink, X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useTheme } from '@/lib/theme';
import { cacheFile, downloadFile } from '../download';
import { closeFilePreview, useFilePreviewStore } from '../filePreview';
import { useSwipeToClose } from '../hooks/useSwipeToClose';
import { extension, fileIcon, formatBytes, previewKind, TEXT_PREVIEW_MAX_BYTES, type PreviewKind } from '../utils';
import { AuthedVideo } from './AuthedVideo';

const FILL = { flex: 1 };
const MONO = {
  fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
  fontSize: 13,
  lineHeight: 19,
};

type CacheState = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  progress: number;
  path?: string;
  error?: string;
};

// The file in the app's cache (see cacheFile): fetched once, shared by the preview, "Open with…" and Download.
function useCachedFile(file: Attachment) {
  const [state, setState] = useState<CacheState>({
    status: 'idle',
    progress: 0,
  });
  const alive = useRef(true);
  const pending = useRef<Promise<string> | null>(null);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const load = useCallback(() => {
    if (!pending.current) {
      setState({ status: 'loading', progress: 0 });
      pending.current = cacheFile(file, progress => alive.current && setState(s => ({ ...s, progress }))).then(
        path => {
          if (alive.current) setState({ status: 'ready', progress: 1, path });
          return path;
        },
        (e: Error) => {
          pending.current = null; // so Retry fetches again
          if (alive.current)
            setState({
              status: 'error',
              progress: 0,
              error: e?.message || 'Could not load the file.',
            });
          throw e;
        },
      );
    }
    return pending.current;
  }, [file]);

  return { ...state, load, alive };
}

// Full-screen file preview (Slack's file viewer): close, name, Download; swipe down to close. PDF, text and audio
// render in-app (photos and videos go to ImageViewer); Office/iWork files open in iOS's previewer (Quick Look).
// Android has no viewer for those, so it offers "Open with…" (Word, Google Docs, WPS…).
export function FilePreview() {
  const file = useFilePreviewStore(s => s.file);
  return (
    <Modal
      visible={!!file}
      transparent
      animationType="slide"
      onRequestClose={closeFilePreview}
      statusBarTranslucent
      supportedOrientations={['portrait', 'landscape']}
    >
      {/* A Modal is its own root: gestures inside need their own root view. */}
      <GestureHandlerRootView style={FILL}>
        {file && <PreviewContent key={file.id} file={file} />}
      </GestureHandlerRootView>
    </Modal>
  );
}

function PreviewContent({ file }: { file: Attachment }) {
  const { colors, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const kind = previewKind(file.fileType, file.fileName);
  const [saving, setSaving] = useState(false);
  const [pages, setPages] = useState<{ page: number; total: number } | null>(null);
  const swipe = useSwipeToClose(closeFilePreview);
  // PDFs and text scroll vertically, so only the header drags the preview down; elsewhere the whole sheet does.
  const bodyScrolls = kind === 'pdf' || kind === 'text';

  const save = async () => {
    if (saving) return;
    setSaving(true);
    await downloadFile(file); // never rejects; shows its own errors
    setSaving(false);
  };

  const details = [
    extension(file.fileName),
    formatBytes(file.fileSize),
    pages && `Page ${pages.page} of ${pages.total}`,
  ]
    .filter(Boolean)
    .join(' · ');

  const header = (
    <View className="h-14 flex-row items-center gap-1 border-b border-border px-1">
      <Pressable
        onPress={closeFilePreview}
        hitSlop={8}
        className="h-11 w-11 items-center justify-center rounded-full active:bg-muted"
        accessibilityRole="button"
        accessibilityLabel="Close"
      >
        <X size={24} color={colors.foreground} />
      </Pressable>
      <View className="flex-1">
        <Text className="font-bold" numberOfLines={1}>
          {file.fileName}
        </Text>
        <Text className="text-xs text-muted-foreground" numberOfLines={1}>
          {details}
        </Text>
      </View>
      <Pressable
        onPress={save}
        disabled={saving}
        hitSlop={8}
        className="h-11 w-11 items-center justify-center rounded-full active:bg-muted"
        accessibilityRole="button"
        accessibilityLabel={`Download ${file.fileName}`}
      >
        {saving ? <ActivityIndicator color={colors.foreground} /> : <Download size={22} color={colors.foreground} />}
      </Pressable>
    </View>
  );

  const sheet = (
    <Animated.View
      style={[
        FILL,
        {
          backgroundColor: colors.background,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
        swipe.contentStyle,
      ]}
    >
      <StatusBar barStyle={scheme === 'dark' ? 'light-content' : 'dark-content'} />
      {bodyScrolls ? <GestureDetector gesture={swipe.gesture}>{header}</GestureDetector> : header}
      <View className="flex-1">
        <PreviewBody file={file} kind={kind} onSave={save} saving={saving} onPages={setPages} />
      </View>
    </Animated.View>
  );

  return (
    <>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }, swipe.backdropStyle]} />
      {bodyScrolls ? sheet : <GestureDetector gesture={swipe.gesture}>{sheet}</GestureDetector>}
    </>
  );
}

interface BodyProps {
  file: Attachment;
  kind: PreviewKind;
  saving: boolean;
  onSave: () => void;
  onPages: (p: { page: number; total: number }) => void;
}

function PreviewBody({ file, kind, saving, onSave, onPages }: BodyProps) {
  const { colors } = useTheme();
  const cached = useCachedFile(file);
  const { load, alive } = cached;
  const [text, setText] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);

  const textTooBig = kind === 'text' && file.fileSize > TEXT_PREVIEW_MAX_BYTES;
  // Quick Look shows Office/iWork files on iOS, so open it straight away (like Slack). Android leaves the app to open
  // them, so it waits for a tap.
  const autoQuickLook = kind === 'document' && Platform.OS === 'ios';

  useEffect(() => {
    const ignore = () => {}; // shown through cached.status
    if (kind === 'pdf') load().catch(ignore);
    if (kind === 'text' && !textTooBig) {
      load()
        .then(path => fs.readFile(path, 'utf8'))
        .then(
          t => alive.current && setText(t),
          () => alive.current && setRenderError("This file can't be shown as text."),
        );
    }
    if (autoQuickLook) {
      load()
        .then(path => (alive.current ? open.file(path) : undefined))
        .catch(ignore);
    }
  }, [kind, textTooBig, autoQuickLook, load, alive]);

  const openExternally = async () => {
    try {
      const path = await load();
      if (Platform.OS === 'ios') await open.file(path);
      else
        await open.chooser(path, {
          mime: file.fileType || '*/*',
          title: 'Open with',
        });
    } catch (e) {
      if ((e as { code?: string })?.code === 'ENOAPP') {
        Alert.alert(
          'No app can open this file',
          'Download it instead, or install an app that opens this type of file.',
        );
      }
      // Other failures are shown on the card through cached.status.
    }
  };

  if (kind === 'audio') {
    return (
      <View className="flex-1 bg-overlay">
        <AuthedVideo item={file} paused={false} />
      </View>
    );
  }

  const loading = cached.status === 'loading' || (cached.status === 'idle' && (kind === 'pdf' || autoQuickLook));
  if (loading && kind !== 'document' && kind !== 'other') {
    return <Loading progress={cached.progress} />;
  }

  if (kind === 'pdf' && cached.path && !renderError) {
    return (
      <Pdf
        // react-native-pdf decodeURIComponent()s the path, so encode it (a % in a file name would break it).
        source={{ uri: `file://${encodeURI(cached.path)}` }}
        style={[FILL, { backgroundColor: colors.muted }]}
        trustAllCerts={false}
        onLoadComplete={total => onPages({ page: 1, total })}
        onPageChanged={(page, total) => onPages({ page, total })}
        onError={() => setRenderError("This PDF can't be shown.")}
      />
    );
  }
  if (kind === 'text' && !textTooBig && !renderError && cached.status !== 'error') {
    if (text === null) return <Loading progress={cached.progress} />;
    return (
      <ScrollView className="flex-1" contentContainerClassName="p-4">
        <Text selectable style={MONO}>
          {text}
        </Text>
      </ScrollView>
    );
  }

  // Everything else (and any preview that failed): a file card, like Slack's.
  const Icon = fileIcon(file.fileType);
  const canOpen = kind === 'document' || kind === 'other' || textTooBig || !!renderError;
  const note =
    cached.status === 'error'
      ? cached.error
      : renderError ??
        (textTooBig
          ? 'This file is too large to preview.'
          : kind === 'document' && Platform.OS === 'android'
          ? 'Open it in Word, Google Docs or another app, or download it.'
          : kind === 'other'
          ? 'No preview available for this type of file.'
          : null);

  return (
    <View className="flex-1 items-center justify-center gap-3 px-8">
      <View className="h-20 w-20 items-center justify-center rounded-2xl bg-muted">
        <Icon size={40} color={colors.destructive} />
      </View>
      <Text className="text-center text-lg font-bold" numberOfLines={3}>
        {file.fileName}
      </Text>
      <Text className="text-sm text-muted-foreground">
        {[extension(file.fileName) || 'File', formatBytes(file.fileSize)].join(' · ')}
      </Text>
      {!!note && <Text className="text-center text-sm text-muted-foreground">{note}</Text>}

      <View className="mt-2 w-full max-w-xs gap-2">
        {cached.status === 'loading' ? (
          <Loading progress={cached.progress} inline />
        ) : (
          canOpen && (
            <Button onPress={openExternally} className="flex-row gap-2">
              <ExternalLink size={18} color={colors.primaryForeground} />
              <Text>{Platform.OS === 'ios' ? 'Open preview' : 'Open with…'}</Text>
            </Button>
          )
        )}
        {cached.status === 'error' && kind === 'pdf' && (
          <Button variant="secondary" onPress={() => load().catch(() => {})}>
            <Text>Try again</Text>
          </Button>
        )}
        <Button variant="outline" onPress={onSave} disabled={saving} className="flex-row gap-2">
          <Download size={18} color={colors.foreground} />
          <Text>Download</Text>
        </Button>
      </View>
    </View>
  );
}

function Loading({ progress, inline }: { progress: number; inline?: boolean }) {
  const { colors } = useTheme();
  return (
    <View
      className={
        inline ? 'h-11 flex-row items-center justify-center gap-2' : 'flex-1 items-center justify-center gap-2'
      }
    >
      <ActivityIndicator color={colors.mutedForeground} />
      <Text className="text-sm text-muted-foreground">
        {progress > 0 ? `Loading… ${Math.round(progress * 100)}%` : 'Loading…'}
      </Text>
    </View>
  );
}
