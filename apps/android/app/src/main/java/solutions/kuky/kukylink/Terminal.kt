package solutions.kuky.kukylink

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.sp
import androidx.compose.ui.platform.LocalContext
import android.content.Intent
import android.net.Uri
import android.content.pm.PackageManager
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import rikka.shizuku.Shizuku
import java.io.File

@Composable
fun TerminalScreen(folder:String, onClose:()->Unit) {
    BackHandler { onClose() }
    var adb by remember {mutableStateOf(false)}
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.padding(start=16.dp,end=16.dp,top=8.dp),horizontalArrangement=Arrangement.spacedBy(8.dp),verticalAlignment=Alignment.CenterVertically) {
            Text("Terminal",Modifier.weight(1f),fontWeight=FontWeight.Bold,fontSize=22.sp,color=K.text)
            TextButton(onClick=onClose) { Text("Fechar") }
        }
        Row(Modifier.padding(horizontal=16.dp).fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(K.side).padding(4.dp),horizontalArrangement=Arrangement.spacedBy(4.dp)) {
            for((label,on) in listOf("Normal" to false,"ADB (Shizuku)" to true)) {
                val sel=adb==on
                Box(Modifier.weight(1f).heightIn(min=44.dp).clip(RoundedCornerShape(10.dp)).background(if(sel) K.accent else K.side)
                    .clickable { adb=on }.semantics { role=Role.Tab; selected=sel },contentAlignment=Alignment.Center) {
                    Text(label,color=if(sel) Color.White else K.text,fontWeight=if(sel) FontWeight.Bold else FontWeight.Normal)
                }
            }
        }
        Box(Modifier.weight(1f)) { if(adb) AdbTerminal(folder) else NormalTerminal(folder) }
    }
}

/** ADB mode: each command runs through Shizuku with the shell identity, only after the person confirms that exact line. */
@Composable
private fun AdbTerminal(start:String) {
    val ctx=LocalContext.current
    val scope=rememberCoroutineScope()
    var status by remember {mutableStateOf(AdbSession.status())}
    var folder by remember {mutableStateOf(start)}
    var command by remember {mutableStateOf("")}
    var pending by remember {mutableStateOf<String?>(null)}
    var busy by remember {mutableStateOf(false)}
    var output by remember {mutableStateOf("")}
    var note by remember {mutableStateOf("")}
    var last by remember {mutableStateOf("")}
    val session=remember {AdbSession(ctx)}
    val scroll=rememberScrollState()
    DisposableEffect(Unit) {
        val listener=Shizuku.OnRequestPermissionResultListener {code,result ->
            if(code==AdbSession.PERMISSION_CODE) note=if(result==PackageManager.PERMISSION_GRANTED) "" else "Sem permissão. Você pode mudar isso no app Shizuku."
        }
        Shizuku.addRequestPermissionResultListener(listener)
        onDispose {Shizuku.removeRequestPermissionResultListener(listener);session.close()}
    }
    LaunchedEffect(Unit) { while(true) { status=AdbSession.status(); delay(1200) } }
    LaunchedEffect(output) { withFrameNanos {}; scroll.scrollTo(scroll.maxValue) }
    Column(Modifier.fillMaxSize().padding(horizontal=16.dp,vertical=8.dp),verticalArrangement=Arrangement.spacedBy(8.dp)) {
        Text(folder,color=K.text2,fontFamily=FontFamily.Monospace,fontSize=12.sp,maxLines=2)
        if(status!="adb") {
            Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)) {
                Text("Modo ADB",fontSize=18.sp,fontWeight=FontWeight.Bold,color=K.accentText)
                Text(when(status){
                    "ask" -> "O Shizuku está rodando. Autorize o Kukylink para usar o modo ADB."
                    "old" -> "Atualize o Shizuku para a versão 13 ou mais nova."
                    "other" -> "O Shizuku está em modo root. O Kukylink só usa o modo ADB: reinicie o Shizuku pela depuração sem fio."
                    else -> "Abra o app Shizuku e inicie o serviço (no Android 11 ou mais novo, pela depuração sem fio). Depois de reiniciar o celular, inicie de novo."
                },color=K.text)
                Text("Com o modo ADB os comandos podem instalar e remover apps, mudar configurações e ler dados de outros apps. Cada comando só roda depois que você confirma. A IA nunca usa este modo.",color=K.text2)
                if(status=="ask") Btn("Autorizar no Shizuku",true,Modifier.fillMaxWidth()) { runCatching {Shizuku.requestPermission(AdbSession.PERMISSION_CODE)}.onFailure {note="Confira o serviço no app Shizuku."} }
                TextButton(onClick={ runCatching {ctx.startActivity(Intent(Intent.ACTION_VIEW,Uri.parse("https://shizuku.rikka.app/guide/setup/")))} }) {Text("Como iniciar o Shizuku")}
                if(note.isNotEmpty()) Text(note,color=K.text)
            }
        } else {
            Box(Modifier.weight(1f).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(K.side).padding(12.dp)) {
                SelectionContainer {
                    Text(output.ifEmpty {"Modo ADB pronto. Cada comando pede sua confirmação antes de rodar."},
                        modifier=Modifier.verticalScroll(scroll),fontFamily=FontFamily.Monospace,color=K.text,fontSize=13.sp,lineHeight=18.sp)
                }
            }
            Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(4.dp)) {
                TextButton(onClick={output=""}) { Text("Limpar") }
                TextButton(onClick={command=last},enabled=last.isNotEmpty()) { Text("Último") }
                for(s in listOf("id","pm list packages -3","dumpsys battery","settings list global","cd /sdcard")) TextButton(onClick={command=s}) {Text(s)}
            }
            Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(command,{command=it.replace('\n',' ').replace('\r',' ').take(4096)},
                    modifier=Modifier.weight(1f),singleLine=true,shape=RoundedCornerShape(18.dp),enabled=!busy,
                    keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Ascii,imeAction=ImeAction.Send),
                    keyboardActions=KeyboardActions(onSend={ if(command.isNotBlank()) pending=command.trim() }),placeholder={Text(if(busy) "Rodando…" else "Comando ADB")})
                Btn("Enviar",true,enabled=!busy && command.isNotBlank()) { pending=command.trim() }
            }
        }
    }
    pending?.let { cmd ->
        AlertDialog(onDismissRequest={pending=null},
            title={Text("Rodar com permissão ADB?")},
            text={Column(verticalArrangement=Arrangement.spacedBy(10.dp)) {
                Text(cmd,fontFamily=FontFamily.Monospace,color=K.text,modifier=Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(K.side).padding(10.dp))
                Text("Pasta: $folder",color=K.text2,fontSize=13.sp)
                Text("Este comando roda como ADB e pode mudar o sistema ou outros apps. Confira se é isso mesmo.",color=K.text2)
            }},
            dismissButton={TextButton(onClick={pending=null}){Text("Cancelar")}},
            confirmButton={TextButton(onClick={
                pending=null; busy=true; last=cmd; command=""
                output+=(if(output.isEmpty()) "" else "\n")+"adb $ "+cmd+"\n"
                scope.launch {
                    try {
                        val (text,code,dir)=session.run(cmd,folder)
                        folder=dir
                        output=(output+text+(if(code!=0) "\n(saída $code)" else "")).takeLast(65536)
                    } catch(e:Exception) { output+="Não foi possível rodar. Confira se o Shizuku continua ativo.\n" }
                    finally { busy=false }
                }
            }){Text("Rodar")}})
    }
}

@Composable
private fun NormalTerminal(folder:String) {
    var session by remember { mutableStateOf<ShellSession?>(null) }
    var command by remember {mutableStateOf("")}
    var output by remember {mutableStateOf("")}
    var ready by remember {mutableStateOf(false)}
    var last by remember {mutableStateOf("")}
    val scroll=rememberScrollState()
    DisposableEffect(folder) {
        onDispose {session?.close()}
    }
    LaunchedEffect(session) {
        val current=session ?: return@LaunchedEffect
        while(true) {
            ready=current.ready
            val text=current.output()
            if(output!=text) {
                val follow=scroll.value>=scroll.maxValue-20 || output.isEmpty()
                output=text
                if(follow) {withFrameNanos {};scroll.scrollTo(scroll.maxValue)}
            }
            delay(140)
        }
    }
    fun runLine() {
        if (command.isBlank() || !ready || command.contains('\n') || command.contains('\r')) return
        session?.send(command)
        last=command
        command=""
    }
    Column(Modifier.fillMaxSize().padding(horizontal=16.dp,vertical=8.dp),verticalArrangement=Arrangement.spacedBy(8.dp)) {
        Text(folder,color=K.text2,fontFamily=FontFamily.Monospace,fontSize=12.sp,maxLines=2)
        if(session==null) {
            Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(14.dp)) {
                Text("Shell local do Android",fontSize=18.sp,fontWeight=FontWeight.Bold,color=K.accentText)
                Text("Os comandos usam as permissões do Kukylink e podem alterar arquivos sem passar pela lixeira. Só execute comandos que você entende. Não digite senhas.",color=K.text)
                Text("Sem root ou acesso da IA. O histórico desta tela desaparece ao fechar. Aplicativos que precisam de um terminal interativo completo podem não funcionar.",color=K.text2)
                Btn("Iniciar sessão",true,Modifier.fillMaxWidth()) {session=ShellSession(File(folder))}
            }
        } else {
            Box(Modifier.weight(1f).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(K.side).padding(12.dp)) {
                SelectionContainer {
                    Text(output.ifEmpty {if(ready) "Pronto. Digite pwd ou ls." else "Iniciando…"},
                        modifier=Modifier.verticalScroll(scroll),fontFamily=FontFamily.Monospace,color=K.text,fontSize=13.sp,lineHeight=18.sp)
                }
            }
            Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(4.dp)) {
                TextButton(onClick={session?.close();ready=false;session=ShellSession(File(folder));output="";last="";command=""}) { Text("Reiniciar") }
                TextButton(onClick={session?.clear();output="";last=""}) { Text("Limpar") }
                TextButton(onClick={command=last},enabled=last.isNotEmpty()) { Text("Último") }
                for(s in listOf("pwd","ls -la","cd ..","df -h","id")) TextButton(onClick={command=s}) {Text(s)}
            }
            Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(command,{command=it.replace('\n',' ').replace('\r',' ').take(4096)},
                    modifier=Modifier.weight(1f),singleLine=true,shape=RoundedCornerShape(18.dp),
                    keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Ascii,imeAction=ImeAction.Send),
                    keyboardActions=KeyboardActions(onSend={runLine()}),placeholder={Text("Comando")})
                Btn("Enviar",true,enabled=ready && command.isNotBlank()) {runLine()}
            }
        }
    }
}
