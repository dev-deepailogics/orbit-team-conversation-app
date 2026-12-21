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
// Native-only (Nitro/JSI): no module under Jest. Tests never compress or draw, so empty stubs are enough.
jest.mock('react-native-compressor', () => ({ Image: { compress: jest.fn() }, Video: { compress: jest.fn() } }));
// Skia's own jestSetup loads CanvasKit (wasm), far more than tests that never open the image editor need.
jest.mock('@shopify/react-native-skia', () => ({}));
// Nitro module with no native side under Jest; tests never record.
jest.mock('react-native-nitro-sound', () => ({ createSound: jest.fn() }));
