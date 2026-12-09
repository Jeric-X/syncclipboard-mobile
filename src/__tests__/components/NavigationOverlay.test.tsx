import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖未附带 renderer 类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { Text, View } from 'react-native';
import { NavigationOverlay, NavigationOverlayHost } from '@/components/NavigationOverlay';

it('退场立即释放导航，旧预览的更新和卸载不会覆盖新预览', () => {
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = globals.IS_REACT_ACT_ENVIRONMENT;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const close = jest.fn();
  const render = (old: 'open' | 'closing' | null, reopen = false) => (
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
  let tree: ReturnType<typeof TestRenderer.create>;
  try {
    act(() => {
      tree = TestRenderer.create(render('open'));
    });
    const layer = () =>
      tree.root
        .findAllByType(View)
        .find(
          (node: { props: { accessibilityViewIsModal?: boolean } }) =>
            node.props.accessibilityViewIsModal !== undefined
        );
    expect(layer().props.pointerEvents).toBe('auto');
    act(() => tree.update(render('closing')));
    expect(layer().props.pointerEvents).toBe('none');
    expect(layer().props.accessibilityElementsHidden).toBe(true);
    act(() => tree.update(render('closing', true)));
    act(() => tree.update(render(null, true)));
    expect(layer().props.pointerEvents).toBe('auto');
    expect(layer().findByType(Text).props.children).toBe('B');
  } finally {
    act(() => tree?.unmount());
    globals.IS_REACT_ACT_ENVIRONMENT = before;
  }
});
