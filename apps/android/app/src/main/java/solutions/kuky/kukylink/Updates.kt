package solutions.kuky.kukylink

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import kotlinx.coroutines.*
import java.io.File

private fun prefs(ctx:Context)=ctx.getSharedPreferences("updates",0)
private fun updates(ctx:Context)=File(ctx.filesDir,"agente/updates")
private const val APK="application/vnd.android.package-archive"
@Suppress("DEPRECATION")
private fun current(ctx:Context)=ctx.packageManager.getPackageInfo(ctx.packageName,PackageManager.GET_SIGNATURES)

fun cleanupInstalledUpdate(ctx:Context) {
    val p=prefs(ctx)
    val expected=p.getInt("target",-1)
    if(expected<0 || !p.getBoolean("clean",true)) return
    @Suppress("DEPRECATION")
    if(current(ctx).versionCode>=expected) {
        val name=p.getString("pending",null) ?: return
        if(name==File(name).name && name.endsWith(".apk")) {
            val file=File(updates(ctx),name)
            if(!file.exists() || file.delete()) p.edit().remove("pending").remove("target").apply()
        }
    }
}

/** The certificates an installed or archived package is signed with, as hex SHA-256, read the modern way on Android 9+. */
@Suppress("DEPRECATION")
private fun signers(info:android.content.pm.PackageInfo?):Set<String> {
    if(info==null) return emptySet()
    val sigs = if(android.os.Build.VERSION.SDK_INT>=28) info.signingInfo?.let { if(it.hasMultipleSigners()) it.apkContentsSigners else it.signingCertificateHistory } else info.signatures
    return sigs.orEmpty().map { java.security.MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).joinToString("") { b -> "%02x".format(b) } }.toSet()
}

@Suppress("DEPRECATION")
private fun verifyApk(ctx:Context,file:File):Int {
    // /data/user/0 is a link to /data/data: compare real paths on both sides.
    val dir=updates(ctx).canonicalFile
    require(file.isFile && file.canonicalFile.parentFile==dir) {"O APK precisa estar na pasta de atualizações do app."}
    val flags=if(android.os.Build.VERSION.SDK_INT>=28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    val info=ctx.packageManager.getPackageArchiveInfo(file.path,flags) ?: error("APK inválido ou incompleto.")
    val installed=ctx.packageManager.getPackageInfo(ctx.packageName,flags)
    val mine=signers(installed); val theirs=signers(info)
    require(info.packageName==ctx.packageName) {"Esse APK não é do Kukylink."}
    require(theirs.isNotEmpty() && theirs.intersect(mine).isNotEmpty()) {"A assinatura do APK não é a do Kukylink. Baixe pelo site oficial."}
    require(info.versionCode>installed.versionCode) {"Esse APK não é mais novo do que o app instalado."}
    return info.versionCode
}

/** Hands the APK to Android's package installer; the system asks the person to confirm. */
private fun installApk(ctx:Context,file:File) {
    val installer=ctx.packageManager.packageInstaller
    val params=android.content.pm.PackageInstaller.SessionParams(android.content.pm.PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
        setAppPackageName(ctx.packageName)
        if(android.os.Build.VERSION.SDK_INT>=31) setRequireUserAction(android.content.pm.PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
    }
    val id=installer.createSession(params)
    installer.openSession(id).use { session ->
        file.inputStream().use { input -> session.openWrite("kukylink.apk",0,file.length()).use { out -> input.copyTo(out,65536); session.fsync(out) } }
        val intent=Intent(ctx,InstallReceiver::class.java)
        val flags=android.app.PendingIntent.FLAG_UPDATE_CURRENT or (if(android.os.Build.VERSION.SDK_INT>=31) android.app.PendingIntent.FLAG_MUTABLE else 0)
        session.commit(android.app.PendingIntent.getBroadcast(ctx,id,intent,flags).intentSender)
    }
}

/** Receives the installer's answers: shows the system confirmation, or tells the person what went wrong. */
class InstallReceiver : android.content.BroadcastReceiver() {
    override fun onReceive(ctx:Context,intent:Intent) {
        val status=intent.getIntExtra(android.content.pm.PackageInstaller.EXTRA_STATUS,-999)
        if(status==android.content.pm.PackageInstaller.STATUS_PENDING_USER_ACTION) {
            @Suppress("DEPRECATION")
            val confirm=(if(android.os.Build.VERSION.SDK_INT>=33) intent.getParcelableExtra(Intent.EXTRA_INTENT,Intent::class.java) else intent.getParcelableExtra(Intent.EXTRA_INTENT)) ?: return
            ctx.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } else if(status!=android.content.pm.PackageInstaller.STATUS_SUCCESS) {
            val why=intent.getStringExtra(android.content.pm.PackageInstaller.EXTRA_STATUS_MESSAGE).orEmpty()
            UpdateState.message.value=when(status){
                android.content.pm.PackageInstaller.STATUS_FAILURE_ABORTED -> "Instalação cancelada."
                android.content.pm.PackageInstaller.STATUS_FAILURE_STORAGE -> "Sem espaço para instalar."
                android.content.pm.PackageInstaller.STATUS_FAILURE_CONFLICT, android.content.pm.PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> "O Android recusou o APK ($why). Desinstale e instale o APK do site."
                else -> "Não foi possível instalar. $why".trim()
            }
        }
    }
}

object UpdateState { val message = mutableStateOf("") }

@Composable
fun UpdatePanel() {
    val ctx=LocalContext.current
    val scope=rememberCoroutineScope()
    var clean by remember { mutableStateOf(prefs(ctx).getBoolean("clean",true)) }
    var message by remember {mutableStateOf("")}
    var expected by remember {mutableStateOf("")}
    var busy by remember {mutableStateOf(false)}
    var pending by remember {mutableStateOf<File?>(null)}
    val installerMessage by UpdateState.message
    LaunchedEffect(installerMessage) { if(installerMessage.isNotEmpty()) { message=installerMessage; UpdateState.message.value="" } }
    fun perform(block:suspend ()->Unit) {
        if(busy) return
        busy=true
        scope.launch {
            try { block() }
            catch(e:Exception){message=e.message ?: "Não foi possível atualizar."}
            finally {busy=false}
        }
    }
    var askingPermission by remember {mutableStateOf(false)}
    fun install() = perform {
        val file=pending ?: return@perform
        message="Abrindo o instalador do Android…"
        val target=withContext(Dispatchers.IO){verifyApk(ctx,file)}
        prefs(ctx).edit().putString("pending",file.name).putInt("target",target).commit()
        withContext(Dispatchers.IO){installApk(ctx,file)}
        message="Confirme a atualização na janela do Android."
    }
    val permission=rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if(askingPermission) {
            askingPermission=false
            if(ctx.packageManager.canRequestPackageInstalls()) install()
            else message="Sem essa permissão o Android não deixa o Kukylink instalar a atualização."
        }
    }
    val picker=rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()){uri->
        if(uri!=null) perform {
            message="Verificando o APK…"
            pending=withContext(Dispatchers.IO) {
                val dir=updates(ctx).apply {mkdirs()}
                val file=File.createTempFile("local-",".apk",dir)
                try {
                    ctx.contentResolver.openInputStream(uri)!!.use {input->
                        file.outputStream().use {out->
                            val buf=ByteArray(65536)
                            var total=0L
                            while(true) {
                                val n=input.read(buf)
                                if(n<0) break
                                total+=n
                                require(total<=104857600) {"APK muito grande."}
                                out.write(buf,0,n)
                            }
                        }
                    }
                    verifyApk(ctx,file)
                    file
                } catch(e:Exception){file.delete();throw e}
            }
            message="APK do Kukylink conferido. Confirme para instalar."
        }
    }
    Card {
        Text("Atualizações",fontWeight=FontWeight.Bold,color=K.text)
        PermRow("Apagar APK após instalar","Remove a cópia interna quando a nova versão abrir. Arquivos em Downloads são mantidos.",clean){
            clean=it
            prefs(ctx).edit().putBoolean("clean",it).apply()
            if(it) cleanupInstalledUpdate(ctx)
        }
        if (pending==null) {
            Btn(if(expected.isEmpty()) "Verificar atualização" else "Baixar $expected",true,Modifier.fillMaxWidth(),!busy) {
                perform {
                    message=if(expected.isEmpty()) "Consultando… " else "Baixando e verificando…"
                    val response=withContext(Dispatchers.IO){ Core.call("app_update",mapOf("expected" to expected)) }
                    if(!response.ok()){expected="";message=response.err()}
                    else if(response.has("path")){
                        pending=File(response.getString("path"))
                        message="Versão $expected verificada."
                        expected=""
                    } else {
                        expected=if(response.optBoolean("available")) response.getString("version") else ""
                        message=if(expected.isEmpty()) "Você usa a versão mais recente." else "Disponível a versão $expected."
                    }
                }
            }
            TextButton(onClick={picker.launch(arrayOf(APK,"application/octet-stream"))},enabled=!busy) {Text("Escolher APK de atualização")}
        } else {
            Btn("Instalar atualização",true,enabled=!busy) {
                if(!ctx.packageManager.canRequestPackageInstalls()) {
                    message="Ative \"Permitir desta fonte\" para o Kukylink e volte: a instalação continua sozinha."
                    askingPermission=true
                    permission.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+ctx.packageName)))
                } else install()
            }
            TextButton(onClick={pending=null;message=""},enabled=!busy) {Text("Cancelar")}
        }
        if(busy) LinearProgressIndicator(Modifier.fillMaxWidth(),color=K.accent)
        if(message.isNotEmpty()) Text(message,color=K.text2)
        TextButton(onClick={
            val count=updates(ctx).listFiles()?.count { it.isFile && it.extension=="apk" && it.delete() } ?: 0
            pending=null
            message="APKs removidos do cache interno: $count."
        },enabled=!busy){Text("Limpar APKs temporários")}
    }
}
