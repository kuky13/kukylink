package solutions.kuky.kukylink.priv

import android.net.LocalServerSocket
import android.net.LocalSocket
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.DataOutputStream
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * Kukylink's own privileged helper (the same idea as Shizuku, built in): the app starts this class with
 * `app_process` through its own wireless-debugging (ADB) connection, so it runs with the ADB "shell" identity
 * (uid 2000). It is not root: what ADB cannot do stays closed.
 *
 * It listens on a local socket and answers only the Kukylink app: the peer must have the app's uid (checked by the
 * kernel's socket credentials) AND send the random token the app generated when it started this process.
 * Requests are one JSON line each: ping, run, list, read, op, screencap, input, uidump, stop.
 */
object Servidor {
    const val SOCKET = "solutions.kuky.kukylink.priv"
    const val VERSION = 1

    @JvmStatic
    fun main(args: Array<String>) {
        val appUid = args.getOrNull(0)?.toIntOrNull() ?: return
        val token = args.getOrNull(1)?.takeIf { it.length >= 32 } ?: return
        if (android.os.Process.myUid() != 2000) return
        val server = runCatching { LocalServerSocket(SOCKET) }.getOrNull() ?: return // another copy is running
        System.err.println("kukylink priv: pronto")
        while (true) {
            val s = runCatching { server.accept() }.getOrNull() ?: continue
            thread(isDaemon = true) { runCatching { serve(s, appUid, token) }; runCatching { s.close() } }
        }
    }

    private fun serve(s: LocalSocket, appUid: Int, token: String) {
        if (s.peerCredentials.uid != appUid) return
        s.soTimeout = 650_000
        val input = BufferedInputStream(s.inputStream)
        val out = DataOutputStream(s.outputStream)
        while (true) {
            val line = readLine(input) ?: return
            val req = runCatching { JSONObject(line) }.getOrNull() ?: return
            if (req.optString("token") != token) return
            val reply = try { handle(req, out) } catch (e: Exception) { JSONObject().put("error", e.message ?: "erro") }
            if (reply != null) { out.write((reply.toString() + "\n").toByteArray()); out.flush() }
        }
    }

    private fun readLine(i: BufferedInputStream): String? {
        val b = java.io.ByteArrayOutputStream()
        while (true) {
            val c = i.read()
            if (c < 0) return null
            if (c == '\n'.code) return b.toString("UTF-8")
            if (b.size() > 1_000_000) return null
            b.write(c)
        }
    }

    /** Returns the JSON reply, or null when it already wrote a binary answer. */
    private fun handle(r: JSONObject, out: DataOutputStream): JSONObject? = when (r.optString("op")) {
        "ping" -> JSONObject().put("uid", android.os.Process.myUid()).put("version", VERSION)
        "run" -> run(r.optString("command"), r.optString("folder", "/sdcard"), r.optInt("timeout", 120))
        "list" -> list(r.optString("path"))
        "op" -> JSONObject().put("error", op(r.optString("action"), r.optString("a"), r.optString("b")))
        "read" -> { sendFile(File(r.optString("path")), out); null }
        "screencap" -> { sendBytes(exec(listOf("/system/bin/screencap", "-p"), 20), out); null }
        "input" -> {
            // only the fixed `input` tool, argument by argument (no shell)
            val a = r.optJSONArray("args") ?: JSONArray()
            val argv = listOf("/system/bin/input") + (0 until a.length()).map { a.getString(it) }
            require(argv.size in 2..8 && argv.drop(1).all { it.length < 2000 && '\u0000' !in it }) { "argumentos inválidos" }
            exec(argv, 15); JSONObject().put("error", "")
        }
        "uidump" -> {
            exec(listOf("/system/bin/uiautomator", "dump", "/data/local/tmp/kukylink-ui.xml"), 15)
            val f = File("/data/local/tmp/kukylink-ui.xml")
            JSONObject().put("xml", if (f.exists()) f.readText().also { f.delete() } else "")
        }
        "stop" -> { kotlin.system.exitProcess(0) }
        else -> JSONObject().put("error", "pedido desconhecido")
    }

    private fun exec(argv: List<String>, timeoutS: Long): ByteArray {
        val p: Process = ProcessBuilder(argv).start()
        val buf = java.io.ByteArrayOutputStream()
        thread(isDaemon = true) { runCatching { p.errorStream.use { e -> val sink = ByteArray(4096); while (e.read(sink) >= 0) Unit } } }
        val t = thread(isDaemon = true) { runCatching { p.inputStream.use { i -> i.copyTo(buf) } } }
        if (!p.waitFor(timeoutS, TimeUnit.SECONDS)) p.destroyForcibly()
        t.join(2000)
        return buf.toByteArray()
    }

    private fun sendBytes(b: ByteArray, out: DataOutputStream) {
        out.write((JSONObject().put("size", b.size).toString() + "\n").toByteArray())
        out.write(b); out.flush()
    }

    private fun sendFile(f: File, out: DataOutputStream) {
        if (!f.isFile || !f.canRead()) {
            out.write((JSONObject().put("error", if (f.exists()) "Sem permissão para ler, nem com ADB." else "Arquivo não encontrado.").toString() + "\n").toByteArray())
            out.flush(); return
        }
        out.write((JSONObject().put("size", f.length()).toString() + "\n").toByteArray())
        f.inputStream().use { it.copyTo(out, 65536) }
        out.flush()
    }

    /** Same contract as the terminal: output, exit code and the folder after the command. */
    private fun run(command: String, folder: String, timeoutSeconds: Int): JSONObject {
        if (command.isBlank() || command.length > 4096 || command.any { it == '\n' || it == '\r' || it == '\u0000' })
            return JSONObject().put("out", "Comando inválido.").put("code", 2).put("folder", folder)
        val quoted = "'" + folder.replace("'", "'\\''") + "'"
        val script = "cd $quoted 2>/dev/null || cd /sdcard\n$command\nkl_code=\$?\nprintf '\\n\\000EXIT %s %s' \"\$kl_code\" \"\$(pwd)\"\n"
        val p = ProcessBuilder("/system/bin/sh", "-c", script).redirectErrorStream(true).start()
        val out = StringBuilder()
        val reader = thread(isDaemon = true) {
            runCatching {
                p.inputStream.bufferedReader().use { r ->
                    val buf = CharArray(4096)
                    while (true) { val n = r.read(buf); if (n < 0) break; synchronized(out) { if (out.length < 200_000) out.append(buf, 0, n) } }
                }
            }
        }
        if (!p.waitFor(timeoutSeconds.coerceIn(1, 600).toLong(), TimeUnit.SECONDS)) {
            p.destroyForcibly(); reader.join(1000)
            return JSONObject().put("out", synchronized(out) { out.toString() } + "\nTempo esgotado (${timeoutSeconds}s). O comando foi encerrado.").put("code", 124).put("folder", folder)
        }
        reader.join(2000)
        val raw = synchronized(out) { out.toString() }
        val i = raw.lastIndexOf("\u0000EXIT ")
        if (i < 0) return JSONObject().put("out", raw).put("code", -1).put("folder", folder)
        val parts = raw.substring(i + 6).trim().split(" ", limit = 2)
        return JSONObject().put("out", raw.substring(0, i).trimEnd('\n')).put("code", parts[0].toIntOrNull() ?: -1)
            .put("folder", parts.getOrNull(1)?.ifBlank { null } ?: folder)
    }

    private fun list(path: String): JSONObject {
        val dir = File(path)
        val files = dir.listFiles() ?: return JSONObject().put("error", if (dir.exists()) "Sem permissão para ver esta pasta, nem com ADB." else "Pasta não encontrada.")
        val arr = JSONArray()
        for (f in files.sortedWith(compareBy({ !it.isDirectory }, { it.name.lowercase() }))) arr.put(JSONObject()
            .put("name", f.name).put("path", f.path).put("dir", f.isDirectory).put("size", if (f.isDirectory) 0 else f.length()).put("modified", f.lastModified()))
        return JSONObject().put("entries", arr)
    }

    private fun validName(b: String) = b.isNotBlank() && '/' !in b && b != "." && b != ".."

    /** delete / rename (b = new name) / mkdir (b = name) / copy (a into folder b). "" or an error message. */
    private fun op(action: String, a: String, b: String): String = try {
        val src = File(a)
        when (action) {
            "delete" -> if (src.deleteRecursively()) "" else "Não foi possível apagar."
            "rename" -> { require(validName(b)) { "Nome inválido." }; val t = File(src.parentFile, b); require(!t.exists()) { "Já existe um item com esse nome." }; if (src.renameTo(t)) "" else "Não foi possível renomear." }
            "mkdir" -> { require(validName(b)) { "Nome inválido." }; if (File(src, b).mkdir()) "" else "Não foi possível criar a pasta." }
            "copy" -> { val t = File(b, src.name); require(!t.exists()) { "Já existe ${src.name} no destino." }; src.copyRecursively(t); "" }
            else -> "Ação desconhecida."
        }
    } catch (e: Exception) { e.message ?: "Erro." }
}
