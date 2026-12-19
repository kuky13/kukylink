package solutions.kuky.kukylink

import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.IBinder
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import rikka.shizuku.Shizuku
import java.util.concurrent.TimeUnit

/**
 * Runs inside the Shizuku process with the ADB (shell, uid 2000) identity. It only runs what the terminal screen sends
 * after the person confirmed that exact command; the AI and the Kukylink agent never reach this service.
 */
class AdbShell : IAdbShell.Stub() {
    override fun destroy() { kotlin.system.exitProcess(0) }
    override fun run(command: String, folder: String, timeoutSeconds: Int): String {
        if (android.os.Process.myUid() != 2000) return "Use o Shizuku iniciado por ADB (o modo root não é usado).\n\u0000EXIT 126 $folder"
        if (command.isBlank() || command.length > 4096 || command.any { it == '\n' || it == '\r' || it == '\u0000' }) return "Comando inválido.\n\u0000EXIT 2 $folder"
        val quoted = "'" + folder.replace("'", "'\\''") + "'"
        // the marker comes after the command so a `cd` inside it moves the terminal folder too
        val script = "cd $quoted 2>/dev/null || cd /sdcard\n$command\nkl_code=\$?\nprintf '\\n\\000EXIT %s %s' \"\$kl_code\" \"\$(pwd)\"\n"
        val p = ProcessBuilder("/system/bin/sh", "-c", script).redirectErrorStream(true).start()
        val out = StringBuilder()
        val reader = Thread {
            runCatching {
                p.inputStream.bufferedReader().use { r ->
                    val buf = CharArray(4096)
                    while (true) { val n = r.read(buf); if (n < 0) break; synchronized(out) { if (out.length < 200_000) out.append(buf, 0, n) } }
                }
            }
        }.apply { isDaemon = true; start() }
        val done = p.waitFor(timeoutSeconds.coerceIn(1, 600).toLong(), TimeUnit.SECONDS)
        if (!done) { p.destroyForcibly(); reader.join(1000); return synchronized(out) { out.toString() } + "\nTempo esgotado (${timeoutSeconds}s). O comando foi encerrado.\n\u0000EXIT 124 $folder" }
        reader.join(2000)
        return synchronized(out) { out.toString() }
    }
}

/** Client side: binds the Shizuku user service once per terminal session. */
class AdbSession(private val ctx: Context) : AutoCloseable {
    private val args = Shizuku.UserServiceArgs(ComponentName(ctx, AdbShell::class.java))
        .daemon(false).tag("kukylink.adbshell").version(1).processNameSuffix("adbshell")
    private var conn: ServiceConnection? = null
    private var remote: IAdbShell? = null

    private suspend fun service(): IAdbShell {
        remote?.let { if (it.asBinder().isBinderAlive) return it }
        val binder = CompletableDeferred<IBinder>()
        val c = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, service: IBinder) { binder.complete(service) }
            override fun onServiceDisconnected(name: ComponentName) { remote = null }
        }
        conn = c
        Shizuku.bindUserService(args, c)
        return IAdbShell.Stub.asInterface(withTimeout(12000) { binder.await() }).also { remote = it }
    }

    /** Returns (output, exit code, folder after the command). */
    suspend fun run(command: String, folder: String, timeoutSeconds: Int = 120): Triple<String, Int, String> {
        val raw = withContext(Dispatchers.IO) { service().run(command, folder, timeoutSeconds) }
        val i = raw.lastIndexOf("\u0000EXIT ")
        if (i < 0) return Triple(raw, -1, folder)
        val parts = raw.substring(i + 6).trim().split(" ", limit = 2)
        return Triple(raw.substring(0, i).trimEnd('\n'), parts[0].toIntOrNull() ?: -1, parts.getOrNull(1)?.ifBlank { null } ?: folder)
    }

    override fun close() {
        conn?.let { runCatching { Shizuku.unbindUserService(args, it, true) } }
        conn = null; remote = null
    }

    companion object {
        const val PERMISSION_CODE = 331
        /** "adb" ready, "ask" needs permission, "old", "other" (root or unknown), "offline". */
        fun status(): String = runCatching {
            when {
                !Shizuku.pingBinder() -> "offline"
                Shizuku.getVersion() < 13 -> "old"
                Shizuku.checkSelfPermission() != PackageManager.PERMISSION_GRANTED -> "ask"
                Shizuku.getUid() != 2000 -> "other"
                else -> "adb"
            }
        }.getOrDefault("offline")
    }
}
