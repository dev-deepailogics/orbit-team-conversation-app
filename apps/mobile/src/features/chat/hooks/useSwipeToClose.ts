import { useCallback } from 'react';
import { useWindowDimensions } from 'react-native';
import { usePanGesture } from 'react-native-gesture-handler';
import { interpolate, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

const CLOSE_DISTANCE = 120;
const CLOSE_VELOCITY = 800;

/**
 * Drag down to close (Slack's/Photos' viewer): the content follows the finger and the backdrop fades; let go past
 * CLOSE_DISTANCE (or flick) and it slides away and calls onClose, otherwise it springs back. Horizontal drags fail the
 * gesture so a paging list underneath still swipes.
 */
export function useSwipeToClose(onClose: () => void, enabled = true) {
  const { height } = useWindowDimensions();
  const y = useSharedValue(0);

  const gesture = usePanGesture({
    enabled,
    activeOffsetY: 12, // downward only
    failOffsetX: [-20, 20],
    onUpdate: e => {
      'worklet';
      y.value = Math.max(0, e.translationY);
    },
    onDeactivate: e => {
      'worklet';
      if (e.translationY > CLOSE_DISTANCE || e.velocityY > CLOSE_VELOCITY) {
        y.value = withTiming(height, { duration: 180 }, () => scheduleOnRN(onClose));
      } else {
        y.value = withSpring(0);
      }
    },
  });

  const contentStyle = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [0, height / 2], [1, 0], 'clamp') }));
  // Call when the viewer opens again: a closed viewer stays mounted with the content slid off screen.
  const reset = useCallback(() => {
    y.value = 0;
  }, [y]);

  return { gesture, contentStyle, backdropStyle, reset };
}
