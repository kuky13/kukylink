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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import java.io.File

@Composable
fun TerminalScreen(folder:String, onClose:()->Unit) {
    var session by remember { mutableStateOf<ShellSession?>(null) }
    var command by remember {mutableStateOf("")}
    var output by remember {mutableStateOf("")}
    var ready by remember {mutableStateOf(false)}
    var last by remember {mutableStateOf("")}
    val scroll=rememberScrollState()
    BackHandler { onClose() }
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
        Row(verticalAlignment=Alignment.CenterVertically) {
            Text("Terminal",Modifier.weight(1f),fontWeight=FontWeight.Bold,fontSize=22.sp,color=K.text)
            TextButton(onClick=onClose) { Text("Fechar") }
        }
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
