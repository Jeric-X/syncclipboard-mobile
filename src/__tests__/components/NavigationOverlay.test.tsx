import { render, within } from '@testing-library/react-native';
import { Text } from 'react-native';
import { NavigationOverlay, NavigationOverlayHost } from '@/components/NavigationOverlay';

it('退场立即释放导航，旧预览的更新和卸载不会覆盖新预览', async () => {
  const close = jest.fn();
  const overlay = (old: 'open' | 'closing' | null, reopen = false) => (
    <NavigationOverlayHost>
      <Text>navigation</Text>
      {old && (
        <NavigationOverlay onRequestClose={close} allowBackgroundInteraction={old === 'closing'}>
          <Text>A</Text>
        </NavigationOverlay>
      )}
      {reopen && (
        <NavigationOverlay onRequestClose={close}>
          <Text>B</Text>
        </NavigationOverlay>
      )}
    </NavigationOverlayHost>
  );
  const tree = await render(overlay('open'));
  const layer = () =>
    tree.container.queryAll((node) => node.props.accessibilityViewIsModal !== undefined)[0];
  expect(layer().props.pointerEvents).toBe('auto');
  await tree.rerender(overlay('closing'));
  expect(layer().props.pointerEvents).toBe('none');
  expect(layer().props.accessibilityElementsHidden).toBe(true);
  await tree.rerender(overlay('closing', true));
  await tree.rerender(overlay(null, true));
  expect(layer().props.pointerEvents).toBe('auto');
  expect(within(layer()).getByText('B')).toBeVisible();
});
