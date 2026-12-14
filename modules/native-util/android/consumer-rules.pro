# SystemActions.resetSharingState looks up this field by name on the ExpoSharing instance.
-keepclassmembers class expo.modules.sharing.SharingModule {
    expo.modules.kotlin.Promise pendingPromise;
}
