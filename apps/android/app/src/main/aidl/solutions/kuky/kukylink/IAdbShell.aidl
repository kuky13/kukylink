package solutions.kuky.kukylink;

interface IAdbShell {
    void destroy() = 16777114;
    String run(String command, String folder, int timeoutSeconds) = 1;
    // File access with the shell (ADB) identity, for the Shizuku file browser.
    String list(String path) = 2;
    ParcelFileDescriptor openRead(String path) = 3;
    String op(String action, String a, String b) = 4;
}
