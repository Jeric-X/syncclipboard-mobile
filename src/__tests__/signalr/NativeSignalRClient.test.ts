import { EventEmitter } from 'events';
import { Platform } from 'react-native';
import { requireNativeModule } from 'expo-modules-core';
import {
  createSignalRClient,
  getSignalRClient,
  resetSignalRClient,
} from '../../../modules/signalr-client/src';

jest.mock('expo-modules-core', () => ({ requireNativeModule: jest.fn() }));

class MockConnection extends EventEmitter {
  connect = jest.fn();
  getState = jest.fn(() => 'CONNECTED');
  release = jest.fn();
}

const server = { type: 'syncclipboard', url: 'https://sync.example', username: 'A' } as const;
const createConnection = jest.fn(() => new MockConnection());

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'android');
  createConnection.mockClear();
  jest.mocked(requireNativeModule).mockReturnValue({ Connection: createConnection });
});

afterEach(() => {
  resetSignalRClient();
  jest.restoreAllMocks();
});

it('routes clipboard, history and connection state to their originating account at the same URL', async () => {
  const a = getSignalRClient();
  const b = createSignalRClient();
  const callbacks = [a, b].map((client) => {
    const profile = jest.fn();
    const history = jest.fn();
    const state = jest.fn();
    client.onRemoteClipboardChanged(profile);
    client.onRemoteHistoryChanged(history);
    client.onConnectionStateChanged(state);
    return { profile, history, state };
  });

  await a.connect(server);
  await b.connect({ ...server, username: 'B' });
  const [first, second] = createConnection.mock.results.map(({ value }) => value);
  expect(createConnection.mock.calls).toEqual([
    [server.url, 'A', ''],
    [server.url, 'B', ''],
  ]);

  first.emit('onProfileChanged', { text: 'A' });
  first.emit('onHistoryChanged', { hash: 'A' });
  first.emit('onStateChanged', { state: 'DISCONNECTED' });
  expect(callbacks[0].profile).toHaveBeenCalledWith({ text: 'A' });
  expect(callbacks[0].history).toHaveBeenCalledWith({ hash: 'A' });
  expect(callbacks[0].state).toHaveBeenCalledWith('DISCONNECTED');
  Object.values(callbacks[1]).forEach((callback) => expect(callback).not.toHaveBeenCalled());

  await a.disconnect();
  expect(first.release).toHaveBeenCalledTimes(1);
  expect(second.release).not.toHaveBeenCalled();
  expect(a.isConnected()).toBe(false);
  expect(b.isConnected()).toBe(true);
  second.emit('onProfileChanged', { text: 'B' });
  expect(callbacks[1].profile).toHaveBeenCalledWith({ text: 'B' });
  await b.disconnect();
});

it.each(['android', 'ios'] as const)(
  '%s releases the old channel on credential change and keeps subscriptions across reconnects',
  async (platform) => {
    jest.replaceProperty(Platform, 'OS', platform);
    const client = getSignalRClient();
    const profile = jest.fn();
    client.onRemoteClipboardChanged(profile);
    await client.connect(server);
    await client.connect({ ...server });
    expect(createConnection).toHaveBeenCalledTimes(1);
    const first = createConnection.mock.results[0].value;
    const [queued] = first.listeners('onProfileChanged');

    await client.connect({ ...server, password: 'changed' });
    expect(first.release).toHaveBeenCalledTimes(1);
    queued.call(first, { text: 'old' });
    expect(profile).not.toHaveBeenCalled();
    const second = createConnection.mock.results[1].value;
    second.emit('onProfileChanged', { text: 'new' });
    expect(profile).toHaveBeenCalledWith({ text: 'new' });
    await client.disconnect();
    await client.disconnect();
    expect(second.release).toHaveBeenCalledTimes(1);
  }
);

it('stops dispatching an old event when a subscriber replaces the connection', async () => {
  const client = createSignalRClient();
  const nextAccount = jest.fn();
  client.onRemoteClipboardChanged(() => {
    void client.connect({ ...server, username: 'B' });
    client.onRemoteClipboardChanged(nextAccount);
  });
  await client.connect(server);
  const first = createConnection.mock.results[0].value;
  first.emit('onProfileChanged', { text: 'old' });
  expect(nextAccount).not.toHaveBeenCalled();
  await client.disconnect();
});

it('connects anonymously with null credentials from imported settings', async () => {
  const client = createSignalRClient();
  await client.connect(
    JSON.parse(
      '{"type":"syncclipboard","url":"https://sync.example","username":null,"password":null}'
    )
  );
  await client.connect({ type: 'syncclipboard', url: server.url });
  expect(createConnection.mock.calls).toEqual([[server.url, '', '']]);
  await client.disconnect();
});
