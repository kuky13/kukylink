package solutions.kuky.kukylink.priv

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import solutions.kuky.kukylink.Btn
import solutions.kuky.kukylink.K
import solutions.kuky.kukylink.diag.Diario

/** Live state of the built-in ADB helper, checked off the main thread every 1.5 s. */
@Composable
fun rememberPrivState(): String {
    val ctx = LocalContext.current
    var st by remember { mutableStateOf("...") }
    LaunchedEffect(Unit) { while (true) { st = runCatching { withContext(Dispatchers.IO) { Priv.state(ctx) } }.getOrDefault(st); delay(1500) } }
    return st
}

private class Checks(val dev: Boolean, val wifi: Boolean, val adb: Boolean, val notes: Boolean)

@Composable
private fun Item(ok: Boolean, atual: Boolean, text: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(if (ok) "✓" else if (atual) "→" else "○", color = if (ok) K.ok else if (atual) K.accentText else K.text3, fontWeight = FontWeight.Bold, fontSize = 16.sp)
        Text(text, color = if (ok) K.text2 else K.text, fontWeight = if (atual) FontWeight.SemiBold else FontWeight.Normal, fontSize = 14.sp)
    }
}

/** Setup for the built-in ADB access: a live checklist, the right shortcut for each step, the code at the right moment. */
@Composable
fun PrivSetup(state: String, why: String) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var msg by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf("") }
    var guiando by remember { mutableStateOf(false) }
    var c by remember { mutableStateOf(Checks(false, false, false, true)) }
    var passo by remember { mutableStateOf(Guia.passo) }
    var autoTried by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        while (true) {
            c = runCatching { withContext(Dispatchers.IO) { Checks(Guia.devOn(ctx), Guia.wifiOn(ctx), Guia.adbWifiOn(ctx), Guia.notificacoesOn(ctx)) } }.getOrDefault(c)
            passo = Guia.passo
            delay(1000)
        }
    }
    fun open(action: String) = runCatching { ctx.startActivity(Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
    fun dev() { if (!open(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)) msg = "Abra Configurações > Opções do desenvolvedor > Depuração sem fio." }
    fun start() {
        if (busy) return
        busy = true; msg = ""
        scope.launch {
            msg = try { withContext(Dispatchers.IO) { Priv.start(ctx) } } catch (t: Throwable) { Diario.erro("iniciar", t) }
            busy = false
        }
    }
    fun guiar() { guiando = true; msg = ""; Guia.iniciar(ctx); if (c.dev) dev() else open(Settings.ACTION_DEVICE_INFO_SETTINGS) }

    // After a reboot: wireless debugging on again and already paired, start by itself once.
    LaunchedEffect(state, c.adb) { if (state == "start" && c.adb && !autoTried && !busy) { autoTried = true; start() } }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Acesso ADB do Kukylink", fontWeight = FontWeight.Bold, color = K.text)
        Text(why, color = K.text2)
        if (!c.notes && state != "ready") {
            Text("As notificações do Kukylink estão desligadas, e o código de pareamento é digitado nelas. Ligue para continuar.", color = K.accentText, fontWeight = FontWeight.SemiBold)
            Btn("Ligar notificações", modifier = Modifier.fillMaxWidth()) {
                runCatching { ctx.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            }
        }
        when (state) {
            "nosupport" -> Text("Precisa de Android 11 ou mais novo, em aparelho de 64 bits.", color = K.text)
            "pair" -> {
                val atual = when { !c.dev -> 0; !c.wifi -> 1; !c.adb -> 2; passo == Guia.Passo.CODIGO || passo == Guia.Passo.PAREANDO -> 4; else -> 3 }
                Item(c.dev, atual == 0, "Opções do desenvolvedor ligadas (toque 7 vezes em Número da versão)")
                Item(c.wifi, atual == 1, "Conectado a um Wi-Fi")
                Item(c.adb, atual == 2, "Depuração sem fio ligada")
                Item(atual > 3, atual == 3, "Janela Parear dispositivo com código aberta")
                Item(false, atual == 4, "Código digitado")
                if (Guia.erro.isNotEmpty()) Text(Guia.erro, color = K.danger, fontSize = 14.sp)
                when (atual) {
                    0 -> Btn("Abrir Sobre o telefone", true, Modifier.fillMaxWidth()) { guiar() }
                    1 -> Btn("Abrir Wi-Fi", true, Modifier.fillMaxWidth()) { guiando = true; Guia.iniciar(ctx); open(Settings.ACTION_WIFI_SETTINGS) }
                    else -> Btn(if (guiando) "Abrir Depuração sem fio" else "Parear agora", true, Modifier.fillMaxWidth()) { guiar() }
                }
                if (guiando || atual >= 3) Text(Guia.texto(when (atual) { 0 -> Guia.Passo.DEV; 1 -> Guia.Passo.WIFI; 2 -> Guia.Passo.ADB; 3 -> Guia.Passo.JANELA; else -> Guia.Passo.CODIGO }), color = K.text2, fontSize = 14.sp)
                if (atual == 4) {
                    // Also here, for split screen: the code works only while that window is open.
                    OutlinedTextField(code, { code = it.filter(Char::isDigit).take(6) }, label = { Text("Código de 6 números") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword), modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(4.dp))
                    Btn(if (busy) "Pareando…" else "Parear", true, Modifier.fillMaxWidth(), enabled = code.length == 6 && !busy) {
                        busy = true; msg = ""
                        scope.launch {
                            msg = try { withContext(Dispatchers.IO) { Guia.parear(ctx, code) } } catch (t: Throwable) { Diario.erro("parear", t) }
                            code = ""; busy = false
                        }
                    }
                }
            }
            "start" -> {
                Item(c.wifi, !c.wifi, "Conectado a um Wi-Fi")
                Item(c.adb, c.wifi && !c.adb, "Depuração sem fio ligada (o Android desliga ao reiniciar ou trocar de Wi-Fi)")
                Btn(if (busy) "Iniciando…" else "Iniciar", true, Modifier.fillMaxWidth(), enabled = !busy && c.adb) { start() }
                if (!c.adb) Btn("Abrir Depuração sem fio", modifier = Modifier.fillMaxWidth()) { dev() }
                Btn("Parear de novo", modifier = Modifier.fillMaxWidth()) { guiar() }
            }
            "ready" -> Text("Pronto: acesso ADB ativo. Não é root: as pastas privadas de outros apps continuam fechadas.", color = K.text)
            else -> Text("Verificando…", color = K.text2)
        }
        if (msg.isNotEmpty()) Text(msg, color = K.text)
    }
}

/**
 * Android 13+ blocks accessibility for apps installed outside the Play Store ("Acesso negado ao app" / restricted
 * setting). Plain steps to allow it, or one tap when the ADB access is already on.
 */
@Composable
fun AcessibilidadeAjuda(privPronto: Boolean) {
    if (android.os.Build.VERSION.SDK_INT < 33) return
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var msg by remember { mutableStateOf("") }
    var aberto by remember { mutableStateOf(false) }
    if (privPronto) {
        Btn("Ligar com o acesso ADB (um toque)", true, Modifier.fillMaxWidth()) {
            scope.launch {
                msg = try { withContext(Dispatchers.IO) { Priv.ligarAcessibilidade(ctx) }.ifEmpty { "Pronto: controle de tela ligado na Acessibilidade." } }
                    catch (t: Throwable) { Diario.erro("ligar acessibilidade", t) }
            }
        }
    }
    Text(if (aberto) "Esconder ajuda" else "Apareceu \"Acesso negado ao app\"? Toque aqui", color = K.accentText, fontWeight = FontWeight.SemiBold, fontSize = 14.sp,
        modifier = Modifier.heightIn(min = 44.dp).clickable { aberto = !aberto }.wrapContentHeight())
    if (aberto) {
        Text("É uma proteção do Android para apps baixados fora da Play Store. Para liberar (uma vez só):", color = K.text, fontSize = 14.sp)
        Text("1. Toque em Fechar no aviso.\n2. Toque em Abrir info do app, aqui embaixo.\n3. No canto de cima, toque nos três pontinhos (⋮) e em Permitir configurações restritas. Confirme com a sua senha ou digital.\n4. Volte e toque em Abrir Acessibilidade de novo.",
            color = K.text, fontSize = 14.sp)
        Text("Não aparecem os três pontinhos? Tente ligar na Acessibilidade uma vez antes: o Android só mostra a opção depois do aviso.", color = K.text2, fontSize = 13.sp)
        Btn("Abrir info do app", modifier = Modifier.fillMaxWidth()) {
            runCatching { ctx.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.packageName)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }
    }
    if (msg.isNotEmpty()) Text(msg, color = K.text, fontSize = 14.sp)
}

