import { EventEmitter } from 'node:events';
import { nativeCalculateFileHash } from 'native-util';

jest.unmock('native-util');
jest.mock('expo-modules-core', () => ({
  requireNativeModule: () => ({
    startCalculateFileHash: (uri: string) => uri,
    waitForJob: (jobId: string) => Promise.resolve(jobId),
    addListener: (name: string, listener: (event: unknown) => void) => {
      mockEvents.on(name, listener);
      return { remove: () => mockEvents.off(name, listener) };
    },
  }),
}));

const mockEvents = new EventEmitter();

it('routes only identified progress to the matching concurrent file hash', async () => {
  const largeProgress = jest.fn();
  const smallProgress = jest.fn();
  const large = nativeCalculateFileHash('large', undefined, largeProgress);
  const small = nativeCalculateFileHash('small', undefined, smallProgress);

  mockEvents.emit('onHashProgress', { jobId: 'large', progress: 0.25 });
  mockEvents.emit('onHashProgress', { progress: 0.5 });
  mockEvents.emit('onHashProgress', { jobId: 'small', progress: 1 });
  await Promise.all([large, small]);

  expect(largeProgress.mock.calls).toEqual([[0.25]]);
  expect(smallProgress.mock.calls).toEqual([[1]]);
});
