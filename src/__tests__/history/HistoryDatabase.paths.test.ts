import { HistoryDatabase } from '@/storage/HistoryDatabase';
import { createHistoryItem } from '@/types/clipboard';
import { createHistorySqlite } from '../../../test/helpers/historySqlite';

const androidRoot = 'file:///data/user/0/com.jericx.syncclipboardmobile/files/clipboards/history';
const iosRoot = 'file:///var/mobile/Containers/Data/Application/OLD/Documents/clipboards/history';
let mockRoot = androidRoot;

jest.mock('expo-modules-core', () => ({ requireNativeModule: jest.fn() }));
jest.mock('@/utils/fileStorage', () => ({
  get HISTORY_BASE_DIR() {
    return { uri: mockRoot };
  },
}));

function image(hash: string, fileUri?: string) {
  return createHistoryItem({
    type: 'Image',
    profileHash: hash,
    text: hash,
    hasData: true,
    timestamp: 100,
    fileUri,
  });
}

test.each([androidRoot, iosRoot])('v1 混合路径按需读写，未改动的旧记录不写回：%s', async (root) => {
  mockRoot = root + '/';
  const { connection, raw } = await createHistorySqlite();
  try {
    const untouched = image('a', root + '/Image-a/old.png');
    const edited = image('b', root + '/Image-b/edit.png');
    const relative = 'Image-c/' + encodeURIComponent('图 1%#?.png');
    const savedRelative = image('c', relative);
    const stale = image('d', 'file:///old-container/Documents/clipboards/history/Image-d/old.png');
    const content = image('e', 'content://media/external/images/74');
    const outside = image('f', root + '-other/Image-f/external.png');
    const absent = image('g');
    const dotPath = image('i', root + '/Image-i/./photo.png');
    const imageWithoutPath = image('j');
    const malformed = { ...imageWithoutPath, fileUri: 7 };
    const stored = [
      untouched,
      edited,
      savedRelative,
      stale,
      content,
      outside,
      absent,
      dotPath,
      malformed,
    ];
    raw.exec(`
      CREATE TABLE history_records (profile_hash TEXT PRIMARY KEY, payload TEXT);
      CREATE TABLE history_meta (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO history_meta VALUES ('schema_version','1'),('last_sync_time','123');
    `);
    for (const item of stored) {
      raw.run('INSERT INTO history_records VALUES (?,?)', [item.profileHash, JSON.stringify(item)]);
    }
    const legacy = jest.fn(async () => []);
    const database = new HistoryDatabase(async () => connection, legacy);
    const atRest = () =>
      connection.getAllAsync<{ uri: string | null }>(
        "SELECT json_extract(payload, '$.fileUri') AS uri FROM history_records ORDER BY profile_hash"
      );
    const before = await atRest();
    const items = await database.load();
    items.sort((left, right) => left.profileHash.localeCompare(right.profileHash));
    const runtime = { ...savedRelative, fileUri: root + '/' + relative };
    expect(items).toEqual([
      untouched,
      edited,
      runtime,
      stale,
      content,
      outside,
      absent,
      dotPath,
      imageWithoutPath,
    ]);
    expect(await atRest()).toEqual(before);
    const added = image('h', root + '/Image-h/new.png');
    await database.save([
      ...items.map((row) =>
        row.profileHash === edited.profileHash ? { ...row, starred: true } : row
      ),
      added,
    ]);
    expect((await atRest()).map((row) => row.uri)).toEqual([
      untouched.fileUri,
      'Image-b/edit.png',
      relative,
      stale.fileUri,
      content.fileUri,
      outside.fileUri,
      null,
      'Image-h/new.png',
      dotPath.fileUri,
      7,
    ]);
    expect(added.fileUri).toBe(root + '/Image-h/new.png');
    expect(await database.getLastSyncTime()).toBe(123);
    expect(raw.exec("SELECT value FROM history_meta WHERE key='schema_version'")[0].values).toEqual(
      [['1']]
    );
    mockRoot = 'file:///relocated/Documents/clipboards/history';
    const restarted = await new HistoryDatabase(async () => connection, legacy).load();
    restarted.sort((left, right) => left.profileHash.localeCompare(right.profileHash));
    expect(restarted.map((row) => row.fileUri)).toEqual([
      untouched.fileUri,
      mockRoot + '/Image-b/edit.png',
      mockRoot + '/' + relative,
      stale.fileUri,
      content.fileUri,
      outside.fileUri,
      undefined,
      mockRoot + '/Image-h/new.png',
      dotPath.fileUri,
      undefined,
    ]);
    expect(restarted[1].starred).toBe(true);
    expect(legacy).not.toHaveBeenCalled();
  } finally {
    raw.close();
  }
});

test('首次导入旧存储时也将自管路径写成相对路径', async () => {
  mockRoot = androidRoot;
  const { connection, raw } = await createHistorySqlite();
  try {
    const item = image('a', androidRoot + '/Image-a/sample.png');
    const database = new HistoryDatabase(
      async () => connection,
      async () => [item]
    );
    expect(await database.load()).toEqual([item]);
    expect(
      raw.exec("SELECT json_extract(payload, '$.fileUri') FROM history_records")[0].values
    ).toEqual([['Image-a/sample.png']]);
  } finally {
    raw.close();
  }
});

test('原生文件路径按段编码，业务层读取完整 URI', async () => {
  mockRoot = androidRoot;
  const { connection, raw } = await createHistorySqlite();
  try {
    const database = new HistoryDatabase(
      async () => connection,
      async () => []
    );
    await database.load();
    const item = image('a', androidRoot.slice('file://'.length) + '/Image-a/图 #%.png');
    await database.save([item]);
    const relative = 'Image-a/' + encodeURIComponent('图 #%.png');
    expect(
      raw.exec("SELECT json_extract(payload, '$.fileUri') FROM history_records")[0].values
    ).toEqual([[relative]]);
    expect(await database.load()).toEqual([{ ...item, fileUri: androidRoot + '/' + relative }]);
  } finally {
    raw.close();
  }
});

test('不可编码的原生路径原样保留，不安全的相对路径不会拼进历史目录', async () => {
  mockRoot = androidRoot;
  const { connection, raw } = await createHistorySqlite();
  try {
    const malformed = image('a', androidRoot.slice(7) + '/Image-a/\ud800');
    const unsafe = image('b', '../outside');
    const separator = image('c', 'Image-c/..\\outside');
    const encoded = image('d', 'Image-d/name%5Cpart.png');
    const records = [malformed, unsafe, separator, encoded];
    const database = new HistoryDatabase(
      async () => connection,
      async () => records
    );
    const loaded = await database.load();
    const paths = Object.fromEntries(loaded.map((item) => [item.profileHash, item.fileUri]));
    expect(paths).toEqual({
      a: malformed.fileUri,
      b: undefined,
      c: undefined,
      d: androidRoot + '/' + encoded.fileUri,
    });
  } finally {
    raw.close();
  }
});
