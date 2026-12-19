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

@Suppress("DEPRECATION")
private fun verifyApk(ctx:Context,file:File):Int {
    require(file.parentFile==updates(ctx) && file.isFile && file.canonicalFile==file.absoluteFile)
    val info=ctx.packageManager.getPackageArchiveInfo(file.path,PackageManager.GET_SIGNATURES)
        ?: error("APK inválido.")
    val installed=current(ctx)
    require(info.packageName==ctx.packageName && !info.signatures.isNullOrEmpty() &&
        info.signatures!!.toSet()==installed.signatures?.toSet()) {"O pacote ou a assinatura não corresponde ao Kukylink."}
    require(info.versionCode>installed.versionCode) {"Escolha uma versão mais recente do Kukylink."}
    return info.versionCode
}

@Composable
fun UpdatePanel() {
    val ctx=LocalContext.current
    val scope=rememberCoroutineScope()
    var clean by remember { mutableStateOf(prefs(ctx).getBoolean("clean",true)) }
    var message by remember {mutableStateOf("")}
    var expected by remember {mutableStateOf("")}
    var busy by remember {mutableStateOf(false)}
    var pending by remember {mutableStateOf<File?>(null)}
    fun perform(block:suspend ()->Unit) {
        if(busy) return
        busy=true
        scope.launch {
            try { block() }
            catch(e:Exception){message=e.message ?: "Não foi possível atualizar."}
            finally {busy=false}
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
                perform {
                    val file=pending!!
                    val target=withContext(Dispatchers.IO){verifyApk(ctx,file)}
                    if(!ctx.packageManager.canRequestPackageInstalls()) {
                        message="Autorize o Kukylink no Android e toque em Instalar novamente."
                        ctx.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+ctx.packageName)))
                    } else {
                        prefs(ctx).edit().putString("pending",file.name).putInt("target",target).commit()
                        val uri=FileProvider.getUriForFile(ctx,ctx.packageName+".files",file)
                        ctx.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri,APK).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                    }
                }
            }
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
