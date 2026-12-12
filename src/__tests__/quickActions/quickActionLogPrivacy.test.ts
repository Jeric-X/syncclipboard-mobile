import { AppRegistry } from 'react-native';

it('快捷入口启动与更新时仍传递原始分享参数，日志只记录入口名称', () => {
  const run = jest.fn();
  const output = jest.spyOn(console, 'log').mockImplementation(() => {});
  const params = { rootTag: 7, initialProps: { shareData: { text: 'private-share-marker' } } };
  try {
    AppRegistry.registerRunnable('quickAction', run);
    AppRegistry.runApplication('quickAction', params);
    AppRegistry.setSurfaceProps('quickAction', params);
    expect(run.mock.calls.map(([props]) => props)).toEqual([params, params]);
    expect(output).toHaveBeenCalledWith('Running "quickAction"');
    expect(output).toHaveBeenCalledWith('Updating props for Surface "quickAction"');
    expect(JSON.stringify(output.mock.calls)).not.toContain('private-share-marker');
  } finally {
    output.mockRestore();
  }
});
