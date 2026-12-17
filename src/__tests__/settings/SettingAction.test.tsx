import { render } from '@testing-library/react-native';
import { SettingAction } from '@/components/settings/SettingAction';
import { createTheme } from '@/theme';

let mockTheme = createTheme('light', 'light');
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: mockTheme }) }));

it.each(['light', 'dark'] as const)('设置中的清理按钮沿用主要按钮配色（%s）', async (mode) => {
  mockTheme = createTheme(mode, mode, 'deepBlue');
  const button = () => <SettingAction buttonText="清理" onPress={jest.fn()} />;
  const screen = await render(button());
  const verify = () => {
    const { localActionFill, localActionText } = mockTheme.colors;
    const label = screen.getByText('清理');
    expect(label.parent).toHaveStyle({
      backgroundColor: localActionFill,
      borderColor: localActionFill,
    });
    expect(label).toHaveStyle({ color: localActionText });
  };
  verify();
  mockTheme = createTheme(mode, mode, 'deepBlue', {
    [mode]: { localActionFill: '#FFECC0', localActionText: '#513E12' },
  });
  await screen.rerender(button());
  verify();
});
