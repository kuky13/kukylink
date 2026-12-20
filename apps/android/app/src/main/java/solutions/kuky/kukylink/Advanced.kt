package solutions.kuky.kukylink

import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.*
import android.content.pm.PackageManager
import android.net.Uri
import android.os.IBinder
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import java.util.concurrent.TimeUnit

class ScreenAdmin : DeviceAdminReceiver()

/** Fixed, local diagnostics through the built-in ADB helper; never takes input. */
private suspend fun diagnostics(ctx:Context):String {
    val session=solutions.kuky.kukylink.priv.AdbSession(ctx)
    val screen=session.run("wm size","/").first.replace("Physical size","Resolução").replace("Override size","Resolução ajustada")
    val dpi=session.run("wm density","/").first.replace("Physical density","Densidade").replace("Override density","Densidade ajustada")
    val battery=session.run("dumpsys battery","/").first.lines().map{it.trim()}.firstOrNull{it.startsWith("level:")}?.substringAfter(":")?.trim()?.toIntOrNull()
    return listOfNotNull(screen,dpi,battery?.let{"Bateria: $it%"}).joinToString("\n")
}

@Composable
fun AdvancedSettings(openTerminal:()->Unit) {
    val ctx=LocalContext.current
    val scope=rememberCoroutineScope()
    val admin=remember {ComponentName(ctx,ScreenAdmin::class.java)}
    val policy=remember {ctx.getSystemService(DevicePolicyManager::class.java)}
    var active by remember {mutableStateOf(false)}
    var adminMessage by remember {mutableStateOf("")}
    var message by remember {mutableStateOf("")}
    var busy by remember {mutableStateOf(false)}
    LaunchedEffect(Unit) {
        while(true) {
            active=runCatching {policy?.isAdminActive(admin)==true}.getOrDefault(false)
            delay(1200)
        }
    }
    Card {
        Text("Terminal local",fontWeight=FontWeight.Bold,color=K.text)
        Text("Use o shell do Android com as permissões deste app. Para começar em outra pasta, abra >_ em Arquivos.",color=K.text2)
        Btn("Abrir terminal",true,Modifier.fillMaxWidth(),onClick=openTerminal)
    }
    Card {
        Text("Administrador do dispositivo",fontWeight=FontWeight.Bold,color=K.text)
        Text(if(active) "Ativo. Desative antes de desinstalar o Kukylink." else "Opcional. Autoriza somente bloquear a tela. Não libera root nem acesso a arquivos privados.",color=K.text2)
        if(active) Btn("Bloquear tela agora") {
            runCatching {policy.lockNow()}.onFailure {adminMessage="O sistema não permitiu o bloqueio."}
        }
        Btn(if(active) "Desativar administrador" else "Solicitar ao Android") {
            adminMessage=""
            runCatching {
                if(active) policy.removeActiveAdmin(admin)
                else ctx.startActivity(Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN)
                    .putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN,admin)
                    .putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION,"Permite bloquear a tela pelo botão do Kukylink."))
            }.onFailure {adminMessage="A administração não está disponível neste aparelho ou perfil."}
        }
        if(adminMessage.isNotEmpty()) Text(adminMessage,color=K.text2)
    }
    val priv=solutions.kuky.kukylink.priv.rememberPrivState()
    Card {
        solutions.kuky.kukylink.priv.PrivSetup(priv,"O próprio Kukylink se conecta ao ADB do celular, sem outro app. Serve para o terminal ADB, os arquivos protegidos e o relatório do aparelho.")
        if(priv=="ready") Btn("Consultar aparelho",enabled=!busy) {
            busy=true
            message="Consultando…"
            scope.launch {
                try { message=diagnostics(ctx) }
                catch(e:Exception){message="Não foi possível consultar: ${e.message}"}
                finally {busy=false}
            }
        }
        if(message.isNotEmpty()) Text(message,color=K.text)
    }
}
