import 'react-native-gesture-handler/jestSetup';
import { withTiming } from 'react-native-reanimated';

jest.mock('react-native-gesture-handler', () => ({
  ...jest.requireActual('react-native-gesture-handler'),
  GestureDetector: 'SheetGesture',
}));

// 保留动画完成回调，让测试决定退场完成、被中断或在重开之后才结束。
jest.mock('react-native-worklets', () => ({ scheduleOnRN: (fn: () => void) => fn() }));
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: {
    View: 'AnimatedSheetView',
    createAnimatedComponent: (component: unknown) => component,
  },
  ReduceMotion: { Always: 'always', Never: 'never', System: 'system' },
  Easing: jest.requireActual('react-native').Easing,
  isSharedValue: () => false,
  useAnimatedRef: () => jest.requireActual('react').useRef(null),
  useScrollOffset: jest.fn(() => jest.requireActual('react').useRef({ value: 0 }).current),
  useSharedValue: (value: number) => jest.requireActual('react').useRef({ value }).current,
  // 读取样式时使用最新共享值，模拟不触发 React 重渲染的 UI 线程更新。
  useAnimatedStyle: (read: () => object) =>
    new Proxy(read(), {
      get: (_, key) => Reflect.get(read(), key),
    }),
  withTiming: jest.fn((value: number) => value),
}));

export const timing = jest.mocked(withTiming);

export function exitCallback() {
  const callback = timing.mock.calls.find(([, , done]) => done)?.[2];
  if (!callback) {
    throw new Error('未启动底部面板退场动画');
  }
  return callback;
}
