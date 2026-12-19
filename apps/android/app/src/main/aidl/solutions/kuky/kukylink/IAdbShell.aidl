package solutions.kuky.kukylink;
interface IAdbShell {
    void destroy() = 16777114;
    /** Runs one command line in folder with the shell (ADB) identity. Returns output, then a line "\u0000EXIT <code> <pwd>". */
    String run(String command, String folder, int timeoutSeconds) = 1;
}
