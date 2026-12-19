# The native core calls nothing back; keep the JNI entry object.
-keep class solutions.kuky.kukylink.Core { *; }
-keep class solutions.kuky.kukylink.Diagnostics { *; }
-keep class solutions.kuky.kukylink.IDiagnostics** { *; }
-keep class solutions.kuky.kukylink.AdbShell { *; }
-keep class solutions.kuky.kukylink.IAdbShell** { *; }
