package solutions.kuky.kukylink.priv

import android.app.NotificationManager
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.provider.Settings
import solutions.kuky.easydex.core.Ports
import solutions.kuky.kukylink.diag.Diario

/**
 * Pairing guide: watches each step live (developer options, Wi-Fi, wireless debugging, the pairing window) and asks
 * for the code only when the pairing window is open, which is the only moment the code works.
 */
object Guia {
    enum class Passo { DEV, WIFI, ADB, JANELA, CODIGO, PAREANDO, PRONTO }

    @Volatile var passo: Passo = Passo.DEV; private set
    /** The pairing port while the "Pair device with pairing code" window is open. */
    @Volatile var porta: Int? = null; private set
    /** Last problem, in plain words ("" when none). */
    @Volatile var erro: String = ""
    @Volatile private var rodando = false
    @Volatile var pareando = false
    private var faltas = 0

    fun devOn(ctx: Context) = Settings.Global.getInt(ctx.contentResolver, Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) == 1
    fun adbWifiOn(ctx: Context) = Settings.Global.getInt(ctx.contentResolver, "adb_wifi_enabled", 0) == 1
    fun wifiOn(ctx: Context): Boolean {
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        return cm.getNetworkCapabilities(cm.activeNetwork)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
    }
    fun notificacoesOn(ctx: Context) = ctx.getSystemService(NotificationManager::class.java).areNotificationsEnabled()

    fun texto(p: Passo): String = when (p) {
        Passo.DEV -> "Ligue as Opções do desenvolvedor: em Configurações, Sobre o telefone (Informações do software), toque 7 vezes em Número da versão."
        Passo.WIFI -> "Conecte o celular a uma rede Wi-Fi (qualquer uma; não precisa de internet)."
        Passo.ADB -> "Em Opções do desenvolvedor, ligue Depuração sem fio e toque em Permitir."
        Passo.JANELA -> "Toque no texto Depuração sem fio para abrir e depois em Parear dispositivo com código."
        Passo.CODIGO -> "O código apareceu: digite os 6 números na notificação do Kukylink (ou aqui no app)."
        Passo.PAREANDO -> "Pareando…"
        Passo.PRONTO -> "Pronto! O Kukylink tem acesso ADB."
    }

    private fun calcular(ctx: Context): Passo = when {
        Priv.ping(ctx) -> Passo.PRONTO
        pareando -> Passo.PAREANDO
        !devOn(ctx) -> Passo.DEV
        !wifiOn(ctx) -> Passo.WIFI
        !adbWifiOn(ctx) -> Passo.ADB
        else -> {
            // Only the mDNS announcement, never a connection to the port (that would cancel the pairing window).
            val p = Ports.find(ctx, Ports.PAIRING, 2500)
            if (p != null) { porta = p; faltas = 0; Passo.CODIGO }
            else if (passo == Passo.CODIGO && ++faltas < 3) Passo.CODIGO // a missed announcement is not a closed window
            else { porta = null; Passo.JANELA }
        }
    }

    /** Starts watching (up to 10 minutes). Safe to call again: only one watcher runs. */
    fun iniciar(ctx: Context) {
        if (rodando) return
        rodando = true
        erro = ""
        val app = ctx.applicationContext
        Thread {
            var ultimo: Passo? = null
            val fim = System.currentTimeMillis() + 10 * 60_000
            try {
                while (System.currentTimeMillis() < fim) {
                    val p = calcular(app)
                    passo = p
                    if (p != ultimo) {
                        // The window closed before the code was typed: the code is void, say so.
                        if (ultimo == Passo.CODIGO && p == Passo.JANELA && erro.isEmpty()) erro = "A janela do código fechou. Abra Parear dispositivo com código de novo: o código muda a cada vez."
                        when (p) {
                            Passo.CODIGO -> Priv.askCode(app, erro)
                            Passo.PRONTO -> { Priv.note(app, texto(p) + " Pode voltar ao app."); return@Thread }
                            Passo.PAREANDO -> Unit
                            else -> Priv.guide(app, p, erro)
                        }
                        ultimo = p
                    }
                    if (p != Passo.CODIGO && p != Passo.JANELA) Thread.sleep(1200)
                }
                Priv.note(app, "O guia de pareamento parou depois de 10 minutos. Toque em Parear agora no app para recomeçar.")
            } catch (t: Throwable) {
                erro = Diario.erro("guia de pareamento", t)
            } finally { rodando = false }
        }.start()
    }

    /** Pairs with the port seen by the watcher (or finds it), then starts the helper. "" when all went well. */
    fun parear(ctx: Context, code: String): String {
        pareando = true
        return try { parearAgora(ctx, code) } catch (t: Throwable) { Diario.erro("parear", t).also { erro = it } } finally { pareando = false }
    }

    private fun parearAgora(ctx: Context, code: String): String {
        try {
            val err = Priv.pair(ctx, code, porta)
            if (err.isNotEmpty()) { erro = err; return err }
            erro = ""
            // Right after pairing the connect service can take a moment to show up.
            var s = ""
            repeat(3) { s = Priv.start(ctx); if (s.isEmpty()) return "" ; Thread.sleep(1500) }
            erro = "Pareado, mas ainda não iniciou: $s"
            return erro
        } finally { pareando = false }
    }
}
