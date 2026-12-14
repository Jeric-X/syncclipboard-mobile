module.exports = {
  preset: '@react-native/jest-preset',
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?)|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|@hugeicons/core-free-icons/.*|react-navigation|@react-navigation/.*|@unimodules/.*|unimodules|sentry-expo|native-base|react-native-svg|js-sha256)',
  ],
  moduleNameMapper: {
    // RN 预设按文件路径解析子模块，需在通配规则之前指定这个入口。
    '^react-native/unstable-internals-do-not-use$':
      require.resolve('react-native/unstable-internals-do-not-use'),
    '^@/(.*)$': '<rootDir>/src/$1',
    // Hugeicons 4.2.2 的单图标仅发布了 ESM 文件，未提供 exports 声明的 CJS 文件。
    '^@hugeicons/core-free-icons/([^/]+)$':
      '<rootDir>/node_modules/@hugeicons/core-free-icons/dist/esm/$1.js',
  },
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  testMatch: ['**/__tests__/**/*.[jt]s?(x)', '**/?(*.)+(spec|test).[tj]s?(x)'],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/src/__tests__/helpers/'],
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    '!src/__tests__/helpers/**',
    '!src/**/*.d.ts',
    '!src/**/index.ts',
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html'],
};
