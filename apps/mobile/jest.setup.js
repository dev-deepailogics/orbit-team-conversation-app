/* eslint-env jest */
// Reanimated/Worklets need their native modules under Jest.
jest.mock('react-native-worklets', () => require('react-native-worklets/src/mock'));
// ponytail: reanimated/mock still runs the native initializer and crashes with this RN/Jest preset;
// this covers only the APIs the app uses. Switch back to require('react-native-reanimated/mock') once that's fixed.
jest.mock('react-native-reanimated', () => {
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: { View, createAnimatedComponent: component => component },
    useSharedValue: value => ({ value }),
    useAnimatedStyle: () => ({}),
    interpolate: () => 0,
    withSpring: value => value,
    withTiming: value => value,
    withSequence: (...steps) => steps[steps.length - 1],
  };
});
