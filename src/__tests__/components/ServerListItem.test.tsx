import { render } from '@testing-library/react-native';
import { ServerListItem } from '@/components/ServerListItem';
import { createTheme } from '@/theme';
import { hostNode } from '../helpers/renderer';

let mockTheme = createTheme('light', 'light', 'teal');
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: mockTheme }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('react-native-feather', () => ({ User: 'UserIcon' }));

it('服务器卡片的用户图标随主题更新，用户名不带表情符号', async () => {
  const card = () => (
    <ServerListItem
      config={{ type: 'webdav', url: 'https://example.com', username: 'alex' }}
      isActive
      onPress={jest.fn()}
      onEdit={jest.fn()}
      onDelete={jest.fn()}
    />
  );
  const screen = await render(card());
  expect(screen.getByText('alex')).toBeOnTheScreen();
  expect(hostNode(screen, 'UserIcon').props.stroke).toBe(mockTheme.colors.primary);
  mockTheme = createTheme('dark', 'dark', 'rose');
  await screen.rerender(card());
  expect(hostNode(screen, 'UserIcon').props.stroke).toBe(mockTheme.colors.primary);
});
