package solutions.kuky.kukylink

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import android.os.Environment
import java.io.File

class KukylinkApp : Application() {
    override fun onCreate() {
        super.onCreate()
        solutions.kuky.kukylink.diag.Diario.instalar(this)
        cleanupInstalledUpdate(this)
        // EasyDex: a new process means no desktop is running, so put back any settings a killed one left behind.
        if (Build.VERSION.SDK_INT >= 30) runCatching { solutions.kuky.easydex.core.SystemSettings.restore(this) }
        val data = File(filesDir, "agente").apply { mkdirs() }
        Core.init(data.path, Environment.getExternalStorageDirectory().path, Build.MODEL ?: "Android")
        // screen control requests (only arrive after the owner turns it on here and approves each session on the site)
        if (Build.VERSION.SDK_INT >= 30) solutions.kuky.kukylink.tela.Tela.start(this)
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_SERVICE, "Kukylink ligado", NotificationManager.IMPORTANCE_LOW))
        nm.createNotificationChannel(NotificationChannel(CH_APPROVAL, "Pedidos da IA", NotificationManager.IMPORTANCE_HIGH))
        if (Prefs.alwaysOn(this)) AgentService.start(this)
    }

    companion object {
        const val CH_SERVICE = "servico"
        const val CH_APPROVAL = "aprovacao"
    }
}

object Prefs {
    private fun p(c: android.content.Context) = c.getSharedPreferences("kukylink", 0)
    fun alwaysOn(c: android.content.Context) = p(c).getBoolean("sempre_ligado", false)
    fun setAlwaysOn(c: android.content.Context, v: Boolean) = p(c).edit().putBoolean("sempre_ligado", v).apply()
    fun safTree(c: android.content.Context): String? = p(c).getString("saf_tree", null)
    fun setSafTree(c: android.content.Context, v: String?) = p(c).edit().putString("saf_tree", v).apply()
}
