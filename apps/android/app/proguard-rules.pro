# The native core calls nothing back; keep the JNI entry object.
-keep class solutions.kuky.kukylink.Core { *; }
# The built-in ADB helper: started by name with app_process.
-keep class solutions.kuky.kukylink.priv.Servidor { *; }
# EasyDex: Rust finds these by name.
-keep class solutions.kuky.easydex.core.Native { native <methods>; }
-keep class solutions.kuky.easydex.core.NativeException { <init>(java.lang.String); }
