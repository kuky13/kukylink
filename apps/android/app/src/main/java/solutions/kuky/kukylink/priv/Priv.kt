package solutions.kuky.kukylink.priv

import solutions.kuky.kukylink.diag.Diario

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.Build
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import solutions.kuky.easydex.core.Keys
import solutions.kuky.easydex.core.Native
import solutions.kuky.easydex.core.NativeException
import solutions.kuky.easydex.core.Ports
import java.io.BufferedInputStream
import java.io.DataInputStream
import java.io.File
import java.security.SecureRandom

/**
 * Kukylink's built-in ADB access, no Shizuku needed. Once, the person pairs the app with the phone's own wireless
 * debugging (code typed in a notification, like Shizuku does); after that the app connects to itself over ADB and
 * starts [Servidor] with the shell identity. After a reboot it only needs wireless debugging on again and one tap.
 * Uses the ADB client in Rust from EasyDex (libeasydex, arm64).
 */
object Priv {
    private const val PREFS = "priv"
    const val CHANNEL = "priv"
    const val NOTE = 7301
    const val KEY_CODE = "code"

    /** "nosupport", "pair" (never paired), "start" (paired, helper not running), "ready". */
    fun state(ctx: Context): String = when {
        !supported() -> "nosupport"
        ping(ctx) -> "ready"
        !paired(ctx) -> "pair"
        else -> "start"
    }

    fun supported() = Build.VERSION.SDK_INT >= 30 && Build.SUPPORTED_ABIS.contains("arm64-v8a")

    fun paired(ctx: Context) = ctx.getSharedPreferences(PREFS, 0).getBoolean("paired", false)

    private fun token(ctx: Context): String {
        val p = ctx.getSharedPreferences(PREFS, 0)
        p.getString("token", null)?.let { return it }
        val b = ByteArray(24).also { SecureRandom().nextBytes(it) }
        val t = b.joinToString("") { "%02x".format(it) }
        p.edit().putString("token", t).apply()
        return t
    }

    /** Pairs with the code shown in Wireless debugging > Pair device with pairing code. Blocks: off the main thread. */
    fun pair(ctx: Context, code: String, known: Int? = null): String = try { parear(ctx, code, known) } catch (t: Throwable) { Diario.erro("parear", t) }

    private fun parear(ctx: Context, code: String, known: Int?): String {
        if (!supported()) return "Este aparelho não é compatível (precisa de Android 11 ou mais novo, 64 bits)."
        val clean = code.filter { it.isDigit() }
        if (clean.length != 6) return "O código tem 6 números. Digite só os números que aparecem na janela."
        val port = known ?: Ports.find(ctx, Ports.PAIRING, 8_000)
            ?: return "A janela do código não está aberta. Na Depuração sem fio, toque em Parear dispositivo com código e digite o código novo."
        return try {
            Native.pair(port, clean, Keys.load(ctx))
            ctx.getSharedPreferences(PREFS, 0).edit().putBoolean("paired", true).apply()
            ""
        } catch (e: NativeException) { Diario.e("pareamento recusado: ${e.code}"); "Código errado ou vencido. Confira os 6 números que estão na janela agora e digite de novo." }
    }


    /** Starts the helper through the app's own ADB connection. "" when it is running. Blocks: off the main thread. */
    @Synchronized
    fun start(ctx: Context): String = try { iniciar(ctx) } catch (t: Throwable) { Diario.erro("iniciar o ajudante ADB", t) }

    private fun iniciar(ctx: Context): String {
        if (ping(ctx)) return ""
        if (!paired(ctx)) return "Pareie primeiro."
        val port = Ports.find(ctx, Ports.CONNECT, 10_000) ?: return "Ligue a Depuração sem fio (Opções do desenvolvedor) com o Wi-Fi conectado."
        val apk = ctx.applicationInfo.sourceDir
        val uid = android.os.Process.myUid()
        val cmd = "CLASSPATH='$apk' nohup setsid /system/bin/app_process /system/bin --nice-name=kukylink_priv " +
            "${Servidor::class.java.name} $uid ${token(ctx)} </dev/null >/dev/null 2>&1 & echo ok"
        try {
            Native.shell(port, Keys.load(ctx), cmd)
        } catch (e: NativeException) {
            Diario.e("ADB shell recusou: ${e.code}")
            if (e.code.contains("auth", true) || e.code.contains("rejected", true)) ctx.getSharedPreferences(PREFS, 0).edit().putBoolean("paired", false).apply()
            return "Não consegui conectar ao ADB do aparelho (${e.code}). Se continuar, pareie de novo."
        }
        repeat(30) { if (ping(ctx)) { Diario.i("ajudante ADB iniciado"); return "" }; Thread.sleep(200) }
        Diario.e("ajudante ADB não respondeu depois de iniciar")
        return "O ajudante não respondeu. Tente de novo."
    }

    /**
     * Turns on the screen-control accessibility service through the ADB helper (the person taps a button for it).
     * Also lifts Android's "restricted setting" block for apps installed outside the Play Store.
     */
    fun ligarAcessibilidade(ctx: Context): String {
        val pkg = ctx.packageName
        val comp = "$pkg/${solutions.kuky.kukylink.tela.TelaService::class.java.name}"
        val cmd = "appops set $pkg ACCESS_RESTRICTED_SETTINGS allow 2>/dev/null; cur=\$(settings get secure enabled_accessibility_services); " +
            "case \"\$cur\" in *'$comp'*) ;; null|'') settings put secure enabled_accessibility_services '$comp' ;; *) settings put secure enabled_accessibility_services \"\$cur:$comp\" ;; esac; " +
            "settings put secure accessibility_enabled 1"
        return runCatching {
            val r = call(ctx, JSONObject().put("op", "run").put("command", cmd).put("folder", "/sdcard").put("timeout", 20))
            if (r.optInt("code", 1) == 0) "" else "Não deu: " + r.optString("out").take(200)
        }.getOrElse { "O acesso ADB não está ativo." }
    }

    fun stop(ctx: Context) { runCatching { call(ctx, JSONObject().put("op", "stop")) } }

    fun ping(ctx: Context): Boolean = runCatching { call(ctx, JSONObject().put("op", "ping")).optInt("uid") == 2000 }.getOrDefault(false)

    private fun open(ctx: Context): LocalSocket = LocalSocket().apply {
        connect(LocalSocketAddress(Servidor.SOCKET, LocalSocketAddress.Namespace.ABSTRACT))
        // only the helper started by ADB (uid 2000) gets the token: another app squatting the name gets nothing
        if (peerCredentials.uid != 2000) { close(); error("O ajudante ADB não é o do Kukylink.") }
        soTimeout = 650_000
    }

    private fun send(ctx: Context, s: LocalSocket, req: JSONObject) {
        s.outputStream.write((req.put("token", token(ctx)).toString() + "\n").toByteArray()); s.outputStream.flush()
    }

    private fun readLine(i: BufferedInputStream): String {
        val b = java.io.ByteArrayOutputStream()
        while (true) { val c = i.read(); if (c < 0) error("O ajudante ADB fechou a conexão."); if (c == '\n'.code) return b.toString("UTF-8"); b.write(c) }
    }

    /** One JSON request and its JSON answer. Blocks. */
    fun call(ctx: Context, req: JSONObject): JSONObject = open(ctx).use { s ->
        send(ctx, s, req)
        JSONObject(readLine(BufferedInputStream(s.inputStream)))
    }

    /** A request answered with {"size"} and raw bytes (read, screencap). Blocks. */
    fun bytes(ctx: Context, req: JSONObject, sink: (DataInputStream, Long) -> Unit) = open(ctx).use { s ->
        send(ctx, s, req)
        val i = BufferedInputStream(s.inputStream)
        val head = JSONObject(readLine(i))
        if (head.has("error")) error(head.optString("error"))
        sink(DataInputStream(i), head.optLong("size"))
    }

    fun screencap(ctx: Context): ByteArray {
        var out = ByteArray(0)
        bytes(ctx, JSONObject().put("op", "screencap")) { i, n -> out = ByteArray(n.toInt()).also { i.readFully(it) } }
        return out
    }

    fun input(ctx: Context, vararg args: String): String = call(ctx, JSONObject().put("op", "input").put("args", JSONArray(args.toList()))).optString("error")

    fun uidump(ctx: Context): String = call(ctx, JSONObject().put("op", "uidump")).optString("xml")

    // ---------- pairing through a notification (the code is typed while the Settings screen stays open) ----------

    private fun channel(ctx: Context): NotificationManager {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Acesso ADB do Kukylink", NotificationManager.IMPORTANCE_HIGH))
        return nm
    }

    /** Guide notification for the current step (silent updates; no code field yet: the code only works later). */
    fun guide(ctx: Context, p: Guia.Passo, erro: String) {
        val t = (if (erro.isNotEmpty()) "$erro\n\n" else "") + Guia.texto(p)
        channel(ctx).notify(NOTE, android.app.Notification.Builder(ctx, CHANNEL).setSmallIcon(android.R.drawable.ic_lock_lock)
            .setContentTitle("Parear o Kukylink").setContentText(t).setStyle(android.app.Notification.BigTextStyle().bigText(t))
            .setOnlyAlertOnce(true).setOngoing(true).build())
    }

    /** The pairing window is open: ask for the code now (heads-up, with a reply field). */
    fun askCode(ctx: Context, erro: String = "") {
        val nm = channel(ctx)
        val reply = PendingIntent.getBroadcast(ctx, 1, Intent(ctx, CodeReceiver::class.java), PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val input = RemoteInput.Builder(KEY_CODE).setLabel("Código de 6 números").build()
        val action = android.app.Notification.Action.Builder(null, "Digitar código", reply).addRemoteInput(input).build()
        nm.notify(NOTE, android.app.Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_lock_lock)
            .setContentTitle(if (erro.isEmpty()) "Digite o código de pareamento" else "Tente de novo")
            .setContentText((if (erro.isNotEmpty()) "$erro " else "") + "Toque em Digitar código e escreva os 6 números que aparecem na janela.")
            .setStyle(android.app.Notification.BigTextStyle().bigText((if (erro.isNotEmpty()) "$erro\n\n" else "") + "Toque em Digitar código e escreva os 6 números que aparecem na janela (deixe a janela aberta)."))
            .addAction(action).setOngoing(true).build())
    }

    fun note(ctx: Context, text: String) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.notify(NOTE, android.app.Notification.Builder(ctx, CHANNEL).setSmallIcon(android.R.drawable.ic_lock_lock)
            .setContentTitle("Acesso ADB do Kukylink").setContentText(text).setStyle(android.app.Notification.BigTextStyle().bigText(text)).setAutoCancel(true).build())
    }
}

class CodeReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val code = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(Priv.KEY_CODE)?.toString() ?: return
        val pending = goAsync()
        Priv.note(ctx, "Pareando…")
        Thread {
            try {
                val err = Guia.parear(ctx, code)
                when {
                    err.isEmpty() -> Priv.note(ctx, "Pronto! O Kukylink tem acesso ADB. Pode voltar ao app.")
                    Priv.paired(ctx) -> Priv.note(ctx, err)
                    else -> { Priv.askCode(ctx, err); Guia.iniciar(ctx) } // wrong or expired code: ask again right here
                }
            } finally { pending.finish() }
        }.start()
    }
}

/** Same API the screens used with Shizuku: terminal commands, folder list, file fetch, file operations. */
class AdbSession(private val ctx: Context) : AutoCloseable {
    suspend fun run(command: String, folder: String, timeoutSeconds: Int = 120): Triple<String, Int, String> = withContext(Dispatchers.IO) {
        val r = Priv.call(ctx, JSONObject().put("op", "run").put("command", command).put("folder", folder).put("timeout", timeoutSeconds))
        Triple(r.optString("out"), r.optInt("code", -1), r.optString("folder", folder))
    }

    suspend fun list(path: String): JSONArray = withContext(Dispatchers.IO) {
        val r = Priv.call(ctx, JSONObject().put("op", "list").put("path", path))
        if (r.has("error")) error(r.optString("error"))
        r.getJSONArray("entries")
    }

    suspend fun fetch(path: String, into: File): File = withContext(Dispatchers.IO) {
        into.mkdirs()
        into.listFiles()?.forEach { it.delete() }
        val out = File(into, File(path).name)
        Priv.bytes(ctx, JSONObject().put("op", "read").put("path", path)) { i, n ->
            out.outputStream().use { o -> val buf = ByteArray(65536); var left = n
                while (left > 0) { val k = i.read(buf, 0, minOf(buf.size.toLong(), left).toInt()); if (k < 0) break; o.write(buf, 0, k); left -= k } }
        }
        out
    }

    suspend fun op(action: String, a: String, b: String = ""): String = withContext(Dispatchers.IO) {
        Priv.call(ctx, JSONObject().put("op", "op").put("action", action).put("a", a).put("b", b)).optString("error")
    }

    override fun close() {}

    companion object {
        /** "adb" when the built-in helper answers. */
        fun status(ctx: Context): String = if (Priv.ping(ctx)) "adb" else "offline"
    }
}
