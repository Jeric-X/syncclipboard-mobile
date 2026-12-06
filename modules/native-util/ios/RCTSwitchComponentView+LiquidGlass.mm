#import <React/RCTSwitchComponentView.h>

@implementation RCTSwitchComponentView (SyncClipboardLiquidGlass)

// iOS 26 的开关复用后可能失去交互时的玻璃效果。见 react-native#54666。
+ (BOOL)shouldBeRecycled
{
  if (@available(iOS 26.0, *)) {
    return NO;
  }
  return YES;
}

@end
