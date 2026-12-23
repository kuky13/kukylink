package solutions.kuky.kukylink.diag

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.Looper
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The app's error log ("diário"). Everything stays on the phone, in the app's private folder:
 * - log.txt: errors and important steps (rotated at 256 KB, the previous one kept as log.1.txt);
 * - falhas/: one file per crash, with the full stack trace;
 * - the reasons Android gives for the app's last exits (crash, native crash, ANR, out of memory), read at start.
 * Nothing is sent anywhere unless the person sends a bug report and leaves "anexar registros" on.
 */
object Diario {
    private const val MAX = 256 * 1024
    private var dir: File? = null
    private val hora = SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US)

    /** Crash files written since the person last looked at them (a "the app closed" prompt is shown for these). */
    @Volatile var falhaPendente: String? = null; private set

    fun instalar(ctx: Context) {
        val d = File(ctx.filesDir, "diario").apply { mkdirs() }
        dir = d
        val anterior = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            runCatching { falha(t, e) }
            if (t === Looper.getMainLooper().thread) { if (anterior != null) anterior.uncaughtException(t, e) else Runtime.getRuntime().halt(10) }
            // A background thread died: the error is recorded and the app stays open (its screen keeps working).
            else i("thread ${t.name} parou por erro; o app continua aberto")
        }
        falhaPendente = File(d, "pendente").takeIf { it.exists() }?.readText()
        runCatching { saidas(ctx) }
        i("app iniciado, versão ${versao(ctx)}, Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT}), ${Build.MANUFACTURER} ${Build.MODEL}")
    }

    fun i(msg: String) = escrever("I", msg, null)
    fun e(msg: String, t: Throwable? = null) = escrever("E", msg, t)

    /** Records [t] and returns a short sentence for the screen. */
    fun erro(onde: String, t: Throwable): String {
        e(onde, t)
        return "Algo deu errado ($onde: ${t.javaClass.simpleName}). O erro ficou registrado: chacoalhe o celular para relatar."
    }

    fun limparPendente() { falhaPendente = null; dir?.let { File(it, "pendente").delete() } }

    @Synchronized
    private fun escrever(nivel: String, msg: String, t: Throwable?) {
        val d = dir ?: return
        runCatching {
            val f = File(d, "log.txt")
            if (f.length() > MAX) f.renameTo(File(d, "log.1.txt"))
            f.appendText("${hora.format(Date())} $nivel $msg${t?.let { "\n" + pilha(it) } ?: ""}\n")
        }
        if (nivel == "E") android.util.Log.e("Kukylink", msg, t) else android.util.Log.i("Kukylink", msg)
    }

    private fun falha(t: Thread, e: Throwable) {
        val d = dir ?: return
        val quando = hora.format(Date())
        val texto = "Falha em $quando na thread ${t.name}\n${pilha(e)}"
        val pasta = File(d, "falhas").apply { mkdirs() }
        File(pasta, "${System.currentTimeMillis()}.txt").writeText(texto)
        pasta.listFiles()?.sortedBy { it.name }?.dropLast(10)?.forEach { it.delete() }
        if (t === Looper.getMainLooper().thread) File(d, "pendente").writeText("${e.javaClass.simpleName}: ${e.message ?: ""}".take(300))
        escrever("E", "FALHA na thread ${t.name}", e)
    }

    /** Why the app ended the last times (Android 11+): also catches native crashes and ANRs, which skip the handler above. */
    private fun saidas(ctx: Context) {
        if (Build.VERSION.SDK_INT < 30) return
        val am = ctx.getSystemService(ActivityManager::class.java)
        val prefs = ctx.getSharedPreferences("diario", 0)
        val visto = prefs.getLong("saida_vista", 0)
        val lista = am.getHistoricalProcessExitReasons(ctx.packageName, 0, 10).filter { it.timestamp > visto }
        for (x in lista.sortedBy { it.timestamp }) {
            val r = when (x.reason) {
                ApplicationExitInfo.REASON_CRASH -> "falha (Java/Kotlin)"
                ApplicationExitInfo.REASON_CRASH_NATIVE -> "falha no código nativo"
                ApplicationExitInfo.REASON_ANR -> "app travado (ANR)"
                ApplicationExitInfo.REASON_LOW_MEMORY -> "memória baixa"
                ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "uso excessivo de recursos"
                ApplicationExitInfo.REASON_SIGNALED -> "encerrado por sinal ${x.status}"
                else -> null
            } ?: continue
            val proc = x.processName.substringAfter(ctx.packageName).ifEmpty { "principal" }
            var trecho = ""
            if (x.reason == ApplicationExitInfo.REASON_ANR) trecho = runCatching { x.traceInputStream?.use { it.readBytes().decodeToString().take(6000) } }.getOrNull().orEmpty()
            escrever("E", "SAÍDA ANTERIOR em ${hora.format(Date(x.timestamp))}: $r, processo $proc, ${x.description ?: ""}${if (trecho.isNotEmpty()) "\n$trecho" else ""}", null)
            if (x.reason == ApplicationExitInfo.REASON_CRASH_NATIVE && proc == "principal" && falhaPendente == null)
                falhaPendente = "falha no código nativo".also { File(dir, "pendente").writeText(it) }
        }
        lista.maxOfOrNull { it.timestamp }?.let { prefs.edit().putLong("saida_vista", it).apply() }
    }

    /** Text for a bug report: device, the log, the last crashes, the process's own logcat and the ADB library's log. */
    fun coletar(ctx: Context): String {
        val d = dir ?: File(ctx.filesDir, "diario")
        val b = StringBuilder()
        b.append("Kukylink ${versao(ctx)} | Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT}) | ${Build.MANUFACTURER} ${Build.MODEL} | ${Build.SUPPORTED_ABIS.joinToString()}\n\n")
        File(d, "falhas").listFiles()?.sortedBy { it.name }?.takeLast(3)?.forEach { b.append("== ").append(it.name).append('\n').append(it.readText().take(12_000)).append("\n\n") }
        b.append("== log\n")
        for (n in listOf("log.1.txt", "log.txt")) File(d, n).takeIf { it.exists() }?.let { b.append(it.readText().takeLast(if (n == "log.txt") 60_000 else 20_000)) }
        runCatching {
            val p = ProcessBuilder("logcat", "-d", "-t", "300", "--pid=${android.os.Process.myPid()}").redirectErrorStream(true).start()
            val txt = p.inputStream.bufferedReader().readText(); p.waitFor()
            b.append("\n== logcat\n").append(txt.takeLast(40_000))
        }
        runCatching { b.append("\n== adb\n").append(solutions.kuky.easydex.core.Native.log().takeLast(8000)) }
        return b.toString().takeLast(150_000)
    }

    private fun versao(ctx: Context) = runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull() ?: "?"

    private fun pilha(t: Throwable) = StringWriter().also { t.printStackTrace(PrintWriter(it)) }.toString().take(20_000)
}
