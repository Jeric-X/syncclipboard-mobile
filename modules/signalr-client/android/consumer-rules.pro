# SignalR 8 uses Gson reflection for the JSON handshake and outgoing hub messages.
-keepclassmembers class com.microsoft.signalr.HandshakeRequestMessage {
    <fields>;
}
-keep,allowobfuscation class com.microsoft.signalr.HandshakeResponseMessage {
    public <init>();
}
-keepclassmembers class com.microsoft.signalr.HandshakeResponseMessage {
    java.lang.String error;
}
-keepclassmembers class * extends com.microsoft.signalr.HubMessage {
    !static <fields>;
}
