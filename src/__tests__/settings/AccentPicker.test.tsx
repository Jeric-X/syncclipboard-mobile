import { act, render } from '@testing-library/react-native';
import { AccentPicker } from '@/screens/settings/AccentPicker';
import { createTheme } from '@/theme';
import { hostNodes } from '../helpers/renderer';

const mockTheme = createTheme('light', 'light');
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: mockTheme, accent: '#FF0000' }),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/components/BottomSheetOverlay', () => ({ BottomSheetOverlay: 'Sheet' }));

it('调色盘和色相条拖出边界后沿边移动，重新进入时继续跟手', async () => {
  const screen = await render(<AccentPicker visible onClose={jest.fn()} />);
  const [plane, hue] = hostNodes(screen, 'View').filter((view) => view.props.onResponderGrant);
  const hex = () => screen.getByLabelText('HEX').props.value;
  const start = async (view: typeof plane) => {
    await act(async () => {
      view.props.onLayout({ nativeEvent: { layout: { width: 200, height: 100 } } });
    });
    await act(async () => {
      view.props.onResponderGrant({
        nativeEvent: { pageX: 120, pageY: 450, locationX: 100, locationY: 50 },
      });
    });
  };
  const move = async (view: typeof plane, pageX: number, pageY: number) => {
    await act(async () => {
      view.props.onResponderMove({ nativeEvent: { pageX, pageY, locationX: 0, locationY: 100 } });
    });
  };
  await start(plane);
  await move(plane, 120, 380);
  expect(hex()).toBe('FF8080');
  await move(plane, 260, 380);
  expect(hex()).toBe('FF0000');
  await move(plane, 220, 450);
  expect(hex()).toBe('800000');
  await start(hue);
  await move(hue, 120, 530);
  expect(hex()).toBe('008080');
  await move(hue, 10, 450);
  expect(hex()).toBe('800000');
});
