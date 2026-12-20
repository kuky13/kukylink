package solutions.kuky.kukylink.priv

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import solutions.kuky.kukylink.Btn
import solutions.kuky.kukylink.K

/** Live state of the built-in ADB helper, checked off the main thread every 1.5 s. */
@Composable
fun rememberPrivState(): String {
    val ctx = LocalContext.current
    var st by remember { mutableStateOf("...") }
    LaunchedEffect(Unit) { while (true) { st = withContext(Dispatchers.IO) { Priv.state(ctx) }; delay(1500) } }
    return st
}

/** Setup steps for the built-in ADB access: pair once, then start after each reboot. */
@Composable
fun PrivSetup(state: String, why: String) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var msg by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    fun dev() = runCatching { ctx.startActivity(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        .onFailure { msg = "Abra Configurações > Opções do desenvolvedor > Depuração sem fio." }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Acesso ADB do Kukylink", fontWeight = FontWeight.Bold, color = K.text)
        Text(why, color = K.text2)
        when (state) {
            "nosupport" -> Text("Precisa de Android 11 ou mais novo, em aparelho de 64 bits.", color = K.text)
            "pair" -> {
                Text("Uma vez só: 1) Ligue as Opções do desenvolvedor (toque 7 vezes em Número da versão). 2) Com o Wi-Fi ligado, ative a Depuração sem fio. 3) Toque em \"Parear dispositivo com código\" e digite o código na notificação do Kukylink.", color = K.text)
                Btn("Parear agora", true, Modifier.fillMaxWidth()) { Priv.askCode(ctx); dev() }
            }
            "start" -> {
                Text("Já pareado. Depois de reiniciar o celular, ligue a Depuração sem fio (com Wi-Fi) e toque em Iniciar.", color = K.text)
                Btn(if (busy) "Iniciando…" else "Iniciar", true, Modifier.fillMaxWidth(), enabled = !busy) {
                    busy = true; msg = ""
                    scope.launch { msg = withContext(Dispatchers.IO) { Priv.start(ctx) }; busy = false }
                }
                Btn("Abrir Depuração sem fio", modifier = Modifier.fillMaxWidth()) { dev() }
                Btn("Parear de novo", modifier = Modifier.fillMaxWidth()) { Priv.askCode(ctx); dev() }
            }
            "ready" -> Text("Pronto: acesso ADB ativo. Não é root: as pastas privadas de outros apps continuam fechadas.", color = K.text)
            else -> Text("Verificando…", color = K.text2)
        }
        if (msg.isNotEmpty()) Text(msg, color = K.text)
    }
}
