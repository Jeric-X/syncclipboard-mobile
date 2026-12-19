import { ConfigPlugin } from 'expo/config-plugins';
/** 保留 Expo 的启动通知；已交给 initial 的主屏操作无需 UIKit 再次回调。 */
export declare function configureHomeShortcutLaunch(delegate: string): string;
declare const _default: ConfigPlugin<void>;
export default _default;
