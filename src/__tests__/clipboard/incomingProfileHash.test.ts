import { dtoToHistoryItem, profileDtoToContent } from '@/utils/clipboard/convert';

it.each(['AbCd09', 'abcd09', 'ABCD09'])('接收两类 DTO 时把哈希 %s 统一为大写', (hash) => {
  const profile = { type: 'Image' as const, text: 'Cover.png', hasData: true, hash };
  expect(profileDtoToContent({ ...profile, dataName: 'Cover.png' })).toMatchObject({
    profileHash: 'ABCD09',
    fileName: 'Cover.png',
  });
  expect(dtoToHistoryItem(profile)).toMatchObject({ profileHash: 'ABCD09', dataName: 'Cover.png' });
});

it('远端剪贴板缺少可选哈希时沿用原有行为', () => {
  expect(
    profileDtoToContent({ type: 'Text', text: 'test', hasData: false }).profileHash
  ).toBeUndefined();
});
