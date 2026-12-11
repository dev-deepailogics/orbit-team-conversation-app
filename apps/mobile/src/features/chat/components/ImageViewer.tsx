import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { GestureDetector, GestureHandlerRootView, useTapGesture } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Attachment } from '@orbit/types';
import { Download, X } from '@/components/icons';
import { Text } from '@/components/ui/text';
import { useTheme } from '@/lib/theme';
import { downloadFile } from '../download';
import { closeGallery, useFilePreviewStore } from '../filePreview';
import { useSwipeToClose } from '../hooks/useSwipeToClose';
import { fileUrl, isVideo } from '../utils';
import { AuthedVideo } from './AuthedVideo';
import { ZoomableImage } from './ZoomableImage';

const BAR_HEIGHT = 56;
const FILL = { flex: 1 };

interface VideoPageProps {
  item: Attachment;
  active: boolean;
  width: number;
  height: number;
  onTap: () => void;
  onControlsChange: (visible: boolean) => void;
}

function VideoPage({ item, active, width, height, onTap, onControlsChange }: VideoPageProps) {
  const insets = useSafeAreaInsets();
  // iOS doesn't report the player's controls showing/hiding, so a tap toggles the viewer's bar alongside them.
  // cancelsTouchesInView: false lets the tap still reach the player's own buttons.
  const tap = useTapGesture({
    enabled: Platform.OS === 'ios',
    cancelsTouchesInView: false,
    onActivate: () => {
      'worklet';
      scheduleOnRN(onTap);
    },
  });
  // Below the top bar, so the bar doesn't cover the player's own controls.
  return (
    <GestureDetector gesture={tap}>
      <View style={{ width, height, paddingTop: insets.top + BAR_HEIGHT, paddingBottom: insets.bottom }}>
        <AuthedVideo item={item} paused={!active} onControlsChange={onControlsChange} />
      </View>
    </GestureDetector>
  );
}

// Full-screen, swipeable viewer for images and videos (Slack's photo viewer), mounted once in App.tsx and opened with
// openGallery(). Tap shows/hides the controls, pinch/double-tap zooms, swipe down closes.
export function ImageViewer() {
  const gallery = useFilePreviewStore(s => s.gallery);
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  // Insets from the app's provider: a native SafeAreaView inside a Modal reads 0 on iOS, leaving Close under the notch.
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useState(0);
  const [chrome, setChrome] = useState(true);
  const [zoomed, setZoomed] = useState(false);
  const [saving, setSaving] = useState(false);
  const swipe = useSwipeToClose(closeGallery, !zoomed);
  const { reset } = swipe;

  useEffect(() => {
    if (!gallery) return;
    setIndex(gallery.index);
    setChrome(true);
    setZoomed(false);
    reset();
  }, [gallery, reset]);

  const toggleChrome = useCallback(() => setChrome(c => !c), []);

  const images = gallery?.images ?? [];
  const current = images[index];

  const save = async () => {
    if (!current || saving) return;
    setSaving(true);
    await downloadFile(current); // never rejects; shows its own errors
    setSaving(false);
  };

  return (
    <Modal
      visible={!!gallery}
      transparent
      animationType="fade"
      onRequestClose={closeGallery}
      statusBarTranslucent
      supportedOrientations={['portrait', 'landscape']}
    >
      {/* A Modal is its own root: gestures inside need their own root view. */}
      <GestureHandlerRootView style={FILL}>
        <StatusBar barStyle="light-content" hidden={!chrome} />
        {/* Fades as the content is dragged down, revealing the chat underneath. */}
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }, swipe.backdropStyle]} />
        <GestureDetector gesture={swipe.gesture}>
          <Animated.View style={[FILL, swipe.contentStyle]}>
            {gallery && (
              <FlatList
                data={images}
                keyExtractor={a => a.id}
                horizontal
                pagingEnabled
                scrollEnabled={!zoomed}
                showsHorizontalScrollIndicator={false}
                initialScrollIndex={gallery.index}
                getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
                onMomentumScrollEnd={e => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
                extraData={index}
                renderItem={({ item, index: i }) =>
                  isVideo(item.fileType) ? (
                    <VideoPage
                      item={item}
                      active={i === index}
                      width={width}
                      height={height}
                      onTap={toggleChrome}
                      onControlsChange={setChrome}
                    />
                  ) : (
                    <ZoomableImage
                      uri={fileUrl(item)}
                      width={width}
                      height={height}
                      label={item.fileName}
                      onTap={toggleChrome}
                      onZoomChange={setZoomed}
                    />
                  )
                }
              />
            )}
          </Animated.View>
        </GestureDetector>

        {chrome && (
          <View
            className="absolute left-0 right-0 top-0 flex-row items-center gap-2 bg-overlay/40 px-2"
            style={{
              paddingTop: insets.top,
              paddingLeft: insets.left + 8,
              paddingRight: insets.right + 8,
              minHeight: insets.top + BAR_HEIGHT,
            }}
          >
            <Pressable
              onPress={closeGallery}
              hitSlop={8}
              className="h-11 w-11 items-center justify-center"
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <X size={24} color={colors.overlayForeground} />
            </Pressable>
            <View className="flex-1 items-center">
              <Text className="font-bold text-overlay-foreground" numberOfLines={1}>
                {current?.fileName}
              </Text>
              {images.length > 1 && (
                <Text className="text-xs text-overlay-foreground">
                  {index + 1} of {images.length}
                </Text>
              )}
            </View>
            <Pressable
              onPress={save}
              disabled={saving}
              hitSlop={8}
              className="h-11 w-11 items-center justify-center"
              accessibilityRole="button"
              accessibilityLabel="Download"
            >
              {saving ? (
                <ActivityIndicator color={colors.overlayForeground} />
              ) : (
                <Download size={22} color={colors.overlayForeground} />
              )}
            </Pressable>
          </View>
        )}
      </GestureHandlerRootView>
    </Modal>
  );
}
