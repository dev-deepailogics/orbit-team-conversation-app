import { Image } from 'react-native';
import {
  GestureDetector,
  useExclusiveGestures,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;

interface Props {
  uri: string;
  width: number;
  height: number;
  label: string;
  onTap: () => void;
  onZoomChange: (zoomed: boolean) => void;
}

/**
 * An image page in the media viewer: pinch or double-tap to zoom, drag to look around while zoomed, single tap to
 * show/hide the viewer's controls. Zoomed in, it tells the viewer (onZoomChange) so paging and swipe-to-close pause.
 * ponytail: pinch zooms around the centre, not the fingers' focal point; add focal tracking if it feels off.
 */
export function ZoomableImage({ uri, width, height, label, onTap, onZoomChange }: Props) {
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const savedX = useSharedValue(0);
  const savedY = useSharedValue(0);
  const zoomed = useSharedValue(false);

  // How far the zoomed image can move before its edge leaves the screen's edge.
  const clampX = (v: number, s: number) => {
    'worklet';
    const max = (width * (s - 1)) / 2;
    return Math.min(max, Math.max(-max, v));
  };
  const clampY = (v: number, s: number) => {
    'worklet';
    const max = (height * (s - 1)) / 2;
    return Math.min(max, Math.max(-max, v));
  };
  const zoomTo = (s: number, nx: number, ny: number) => {
    'worklet';
    scale.value = withTiming(s);
    x.value = withTiming(nx);
    y.value = withTiming(ny);
    savedScale.value = s;
    savedX.value = nx;
    savedY.value = ny;
    zoomed.value = s > 1;
    scheduleOnRN(onZoomChange, s > 1);
  };

  const pinch = usePinchGesture({
    onUpdate: e => {
      'worklet';
      scale.value = Math.min(MAX_SCALE, Math.max(1, savedScale.value * e.scale));
      x.value = clampX(savedX.value, scale.value);
      y.value = clampY(savedY.value, scale.value);
    },
    onDeactivate: () => {
      'worklet';
      if (scale.value < 1.05) zoomTo(1, 0, 0);
      else zoomTo(scale.value, x.value, y.value);
    },
  });

  // Only while zoomed; at 1x, drags fall through to paging and swipe-to-close.
  const pan = usePanGesture({
    enabled: zoomed,
    maxPointers: 1,
    onBegin: () => {
      'worklet';
      savedX.value = x.value;
      savedY.value = y.value;
    },
    onUpdate: e => {
      'worklet';
      x.value = clampX(savedX.value + e.translationX, scale.value);
      y.value = clampY(savedY.value + e.translationY, scale.value);
    },
    onDeactivate: () => {
      'worklet';
      savedX.value = x.value;
      savedY.value = y.value;
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    onActivate: e => {
      'worklet';
      if (savedScale.value > 1) return zoomTo(1, 0, 0);
      // Zoom in on the tapped point: keep it under the finger.
      const s = DOUBLE_TAP_SCALE;
      zoomTo(s, clampX((width / 2 - e.x) * (s - 1), s), clampY((height / 2 - e.y) * (s - 1), s));
    },
  });

  const singleTap = useTapGesture({
    numberOfTaps: 1,
    onActivate: () => {
      'worklet';
      scheduleOnRN(onTap);
    },
  });

  const gesture = useSimultaneousGestures(pinch, pan, useExclusiveGestures(doubleTap, singleTap));

  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }));

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={[{ width, height }, style]}>
        <Image source={{ uri }} style={{ width, height }} resizeMode="contain" accessibilityLabel={label} />
      </Animated.View>
    </GestureDetector>
  );
}
