import type { RenderResult } from '@testing-library/react-native';
import type { TestInstance } from 'test-renderer';

/** 仅用于核对原生组件或 Jest 替身的参数和实例，界面交互优先使用无障碍查询。 */
export function hostNodes(view: RenderResult, type: string) {
  return view.container.queryAll((node) => node.type === type);
}

/** 需要单个实例时，重复挂载也应使测试失败。 */
export function hostNode(view: RenderResult, type: string): TestInstance {
  const matches = hostNodes(view, type);
  if (matches.length !== 1) {
    throw new Error(`期望恰好一个 ${type}，实际找到 ${matches.length} 个`);
  }
  return matches[0];
}
