import type { ElementType } from 'react';

/** Jest 用字符串替代原生组件，渲染器按该名称查找节点。 */
export function mockHost(name: string): ElementType {
  return name as ElementType;
}
