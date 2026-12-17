/**
 * App Constants
 */

import * as Application from 'expo-application';
import { Platform } from 'react-native';

export const APP_NAME = 'SyncClipboard';
export const APP_VERSION = Application.nativeApplicationVersion ?? '1.0.0';

// App Store 归档时设置 EXPO_PUBLIC_DISTRIBUTION=appstore，普通 IPA 和 Android 保留内置更新。
const IS_APP_STORE = Platform.OS === 'ios' && process.env.EXPO_PUBLIC_DISTRIBUTION === 'appstore';
export const ENABLE_BUILTIN_UPDATE = !IS_APP_STORE;

// API Endpoints
export const API_ENDPOINTS = {
  SYNC: '/api/sync',
  PROFILE: '/api/profile',
  HISTORY: '/api/history',
  UPLOAD: '/api/upload',
  DOWNLOAD: '/api/download',
};

// Storage Keys
export const STORAGE_KEYS = {
  SETTINGS: '@settings',
  SERVER_CONFIG: '@server_config',
  CLIPBOARD_HISTORY: '@clipboard_history',
  LAST_SYNC_TIME: '@last_sync_time',
};

// Default Settings
export const DEFAULT_SETTINGS = {
  autoSync: true,
  syncInterval: 5000, // 5 seconds
  maxHistorySize: 100,
  theme: 'auto' as const,
};

// Supported Image MIME Types
export const IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/bmp',
  'image/webp',
];
