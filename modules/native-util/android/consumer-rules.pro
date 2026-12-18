# SystemActions.resetSharingState looks up this field by name on the ExpoSharing instance.
-keepclassmembers class expo.modules.sharing.SharingModule {
    expo.modules.kotlin.Promise pendingPromise;
}

# MultiActivityReactHost switches windows without replaying ReactContext.onHostResume.
-keepclassmembers class com.facebook.react.bridge.ReactContext {
    java.lang.ref.WeakReference mCurrentActivity;
}
