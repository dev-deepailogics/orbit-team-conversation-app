import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import Pdf from 'react-native-pdf';
import type { Attachment } from '@orbit/types';
import { useTheme } from '@/lib/theme';
import { cacheFile } from '../download';

// Bigger PDFs just show the file card: a thumbnail would fetch the whole file while scrolling the chat.
export const PDF_THUMBNAIL_MAX_BYTES = 10 * 1024 * 1024;

const PAGE = { alignSelf: 'stretch', flex: 1 } as const;

/**
 * The first page of a PDF, as the top of its file card in chat (Slack's PDF preview). Fetched into the same cache the
 * preview uses, so opening it afterwards is instant. Renders nothing if the PDF can't be loaded.
 * ponytail: renders the page on the device; a server-made thumbnail image would save the download on big chats.
 */
export function PdfThumbnail({ file }: { file: Attachment }) {
  const { colors } = useTheme();
  const [path, setPath] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    cacheFile(file).then(
      p => alive && setPath(p),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [file]);

  if (failed) return null;
  return (
    // Not touchable: taps go to the card, which opens the preview.
    <View className="h-40 items-center justify-center border-b border-border bg-muted" pointerEvents="none">
      {path ? (
        <Pdf
          // react-native-pdf decodeURIComponent()s the path, so encode it.
          source={{ uri: `file://${encodeURI(path)}` }}
          singlePage
          fitPolicy={0}
          trustAllCerts={false}
          style={[PAGE, { backgroundColor: colors.muted }]}
          onError={() => setFailed(true)}
        />
      ) : (
        <ActivityIndicator color={colors.mutedForeground} />
      )}
    </View>
  );
}
