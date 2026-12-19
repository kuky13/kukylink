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
import rikka.shizuku.Shizuku
import java.util.concurrent.TimeUnit

class ScreenAdmin : DeviceAdminReceiver()

/** Separate Shizuku service. Only fixed, local diagnostics, never accepts input. */
class Diagnostics : IDiagnostics.Stub() {
    override fun destroy() { kotlin.system.exitProcess(0) }
    override fun report(): String {
        if (android.os.Process.myUid()!=2000) return "Use o modo ADB do Shizuku."
        fun read(vararg argv:String):String {
            val p=ProcessBuilder(*argv).redirectErrorStream(true).start()
            return try {
                if (!p.waitFor(4,TimeUnit.SECONDS)) "Tempo esgotado"
                else p.inputStream.bufferedReader().use {it.readText().take(3000).trim()}
            } finally { if(p.isAlive) p.destroyForcibly() }
        }
        val screen=read("/system/bin/wm","size").replace("Physical size","Resolução").replace("Override size","Resolução ajustada")
        val dpi=read("/system/bin/wm","density").replace("Physical density","Densidade").replace("Override density","Densidade ajustada")
        val battery=read("/system/bin/dumpsys","battery").lines().map{it.trim()}.firstOrNull{it.startsWith("level:")}?.substringAfter(":")?.trim()?.toIntOrNull()
        return listOfNotNull(screen,dpi,battery?.let{"Bateria: $it%"}).joinToString("\n")
    }
}

private suspend fun diagnostics(ctx:Context):String {
    val args=Shizuku.UserServiceArgs(ComponentName(ctx,Diagnostics::class.java))
        .daemon(false).tag("kukylink.diagnostics").version(3).processNameSuffix("diagnostics")
    val binder=CompletableDeferred<IBinder>()
    val conn=object:ServiceConnection {
        override fun onServiceConnected(name:ComponentName, service:IBinder){binder.complete(service)}
        override fun onServiceDisconnected(name:ComponentName){binder.completeExceptionally(IllegalStateException())}
    }
    try {
        Shizuku.bindUserService(args,conn)
        val remote=IDiagnostics.Stub.asInterface(withTimeout(12000){binder.await()})
        return withContext(Dispatchers.IO){remote.report()}
    } finally { runCatching { Shizuku.unbindUserService(args,conn,true) } }
}

@Composable
fun AdvancedSettings(openTerminal:()->Unit) {
    val ctx=LocalContext.current
    val scope=rememberCoroutineScope()
    val admin=remember {ComponentName(ctx,ScreenAdmin::class.java)}
    val policy=remember {ctx.getSystemService(DevicePolicyManager::class.java)}
    var active by remember {mutableStateOf(false)}
    var adminMessage by remember {mutableStateOf("")}
    var status by remember {mutableStateOf("offline")}
    var message by remember {mutableStateOf("")}
    var busy by remember {mutableStateOf(false)}
    var permission by remember {mutableStateOf(false)}
    LaunchedEffect(Unit) {
        while(true) {
            active=runCatching {policy?.isAdminActive(admin)==true}.getOrDefault(false)
            status=runCatching {
                when {
                    !Shizuku.pingBinder() -> "offline"
                    Shizuku.getVersion()<13 -> "old"
                    Shizuku.checkSelfPermission()!=PackageManager.PERMISSION_GRANTED -> "ask"
                    Shizuku.getUid()!=2000 -> "other"
                    else -> "adb"
                }
            }.getOrDefault("offline")
            delay(1200)
        }
    }
    DisposableEffect(Unit) {
        val listener=Shizuku.OnRequestPermissionResultListener {code,result ->
            if(code==330) message=if(result==PackageManager.PERMISSION_GRANTED) "Permissão concedida." else "Sem permissão. Você pode mudar isso no Shizuku."
        }
        Shizuku.addRequestPermissionResultListener(listener)
        onDispose {Shizuku.removeRequestPermissionResultListener(listener)}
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
    Card {
        Text("Shizuku · ADB",fontWeight=FontWeight.Bold,color=K.text)
        Text(when(status){
            "adb" -> "Conectado por ADB. O relatório local mostra resolução, densidade da tela e bateria."
            "ask" -> "Serviço detectado. Autorize para consultar o aparelho."
            "old" -> "Atualize o Shizuku para a versão 13 ou superior."
            "other" -> "Use o Shizuku iniciado por ADB. O modo root não é usado."
            else -> "Inicie o Shizuku. No Android 11 ou posterior, use a depuração sem fio. Reinicie o serviço após reiniciar o aparelho."
        },color=K.text2)
        if(status=="ask") Btn("Revisar acesso") {permission=true}
        if(status=="adb") Btn("Consultar aparelho",enabled=!busy) {
            busy=true
            message="Consultando…"
            scope.launch {
                try { message=diagnostics(ctx) }
                catch(e:Exception){message="Não foi possível consultar. Confira a autorização no Shizuku."}
                finally {busy=false}
            }
        }
        if(message.isNotEmpty()) Text(message,color=K.text)
        TextButton(onClick={
            runCatching {ctx.startActivity(Intent(Intent.ACTION_VIEW,Uri.parse("https://shizuku.rikka.app/guide/setup/")))}
                .onFailure {message="Guia em shizuku.rikka.app/guide/setup/"}
        }) {Text("Guia oficial do Shizuku")}
    }
    if(permission) AlertDialog(onDismissRequest={permission=false}, title={Text("Autorizar o Shizuku?")},
        text={Text("A permissão do Shizuku é ampla. O Kukylink a usa para diagnósticos solicitados aqui. A IA e o terminal local não usam essa integração. Você pode revogar o acesso no Shizuku.")},
        dismissButton={TextButton(onClick={permission=false}){Text("Cancelar")}},
        confirmButton={TextButton(onClick={
            permission=false
            runCatching {Shizuku.requestPermission(330)}.onFailure {message="Verifique o serviço e a autorização no Shizuku."}
        }){Text("Continuar")}})
}
