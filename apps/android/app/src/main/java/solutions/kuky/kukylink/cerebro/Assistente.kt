package solutions.kuky.kukylink.cerebro

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.speech.RecognizerIntent
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import org.json.JSONObject
import solutions.kuky.kukylink.Btn
import solutions.kuky.kukylink.Core
import solutions.kuky.kukylink.K
import solutions.kuky.kukylink.err
import solutions.kuky.kukylink.ok
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** (preset, provider, base URL, default model). Only Claude gets a default model; for the others the person types one. */
private val PRESETS = listOf(
    listOf("claude", "Claude", "anthropic", "", "claude-opus-5-5"),
    listOf("openai", "OpenAI", "openai", "https://api.openai.com/v1", ""),
    listOf("gemini", "Gemini", "openai", "https://generativelanguage.googleapis.com/v1beta/openai", ""),
    listOf("openrouter", "OpenRouter", "openai", "https://openrouter.ai/api/v1", ""),
)

/** API keys, encrypted with an AES key that never leaves the Android Keystore. Never sent to Kukylink. */
object Cofre {
    private const val ALIAS = "kukylink_cerebro"
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("cerebro", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        g.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        return g.generateKey()
    }

    fun salvar(ctx: Context, preset: String, chave: String) {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val enc = c.doFinal(chave.toByteArray())
        val v = Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(enc, Base64.NO_WRAP)
        prefs(ctx).edit().putString("key_$preset", v).apply()
    }

    fun ler(ctx: Context, preset: String): String? = runCatching {
        val (iv, enc) = (prefs(ctx).getString("key_$preset", null) ?: return null).split(":").map { Base64.decode(it, Base64.NO_WRAP) }
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv)) }
        String(c.doFinal(enc))
    }.getOrNull()

    fun apagar(ctx: Context, preset: String) = prefs(ctx).edit().remove("key_$preset").apply()
    fun get(ctx: Context, k: String, d: String) = prefs(ctx).getString(k, d) ?: d
    fun put(ctx: Context, k: String, v: String) = prefs(ctx).edit().putString(k, v).apply()
}

/** "Assistente do app": a goal typed or dictated here, a model with the person's own key, this phone's screen. */
@Composable
fun AssistenteCard(telaLigada: Boolean) {
    val ctx = LocalContext.current
    var preset by remember { mutableStateOf(Cofre.get(ctx, "preset", "claude")) }
    val p = PRESETS.first { it[0] == preset }
    var modelo by remember(preset) { mutableStateOf(Cofre.get(ctx, "modelo_$preset", p[4])) }
    var base by remember(preset) { mutableStateOf(Cofre.get(ctx, "base_$preset", p[3])) }
    var chave by remember(preset) { mutableStateOf("") }
    var temChave by remember(preset) { mutableStateOf(Cofre.ler(ctx, preset) != null) }
    var texto by remember { mutableStateOf("") }
    var aviso by remember { mutableStateOf("") }
    var estado by remember { mutableStateOf(JSONObject()) }
    val rodando = estado.optBoolean("rodando")

    LaunchedEffect(Unit) {
        while (true) { estado = Core.call("cerebro_estado"); delay(if (estado.optBoolean("rodando")) 600 else 1500) }
    }
    val voz = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        if (r.resultCode == Activity.RESULT_OK) r.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let { texto = (texto + " " + it).trim() }
    }
    fun salvarPrefs() { Cofre.put(ctx, "preset", preset); Cofre.put(ctx, "modelo_$preset", modelo); Cofre.put(ctx, "base_$preset", base) }

    Text("Assistente do app", fontWeight = FontWeight.Bold, color = K.text)
    Text("Diga o que fazer e uma IA, com a sua própria chave, usa a tela deste celular. Os prints vão direto daqui para o provedor escolhido, sem passar pelo Kukylink. Toque no aviso vermelho para parar. Antes de enviar, pagar ou apagar algo, ela deve pedir a sua confirmação.",
        fontSize = 13.sp, color = K.text2)
    if (!telaLigada) Text("Ligue \"Permitir que a IA peça\" acima para usar o assistente.", color = K.accentText, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for (x in PRESETS) FilterChip(selected = preset == x[0], onClick = { salvarPrefs(); preset = x[0]; aviso = "" }, label = { Text(x[1], fontSize = 14.sp) },
            modifier = Modifier.heightIn(min = 44.dp))
    }
    OutlinedTextField(modelo, { modelo = it.trim() }, label = { Text("Modelo") }, singleLine = true, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(4.dp))
    if (p[2] == "openai") OutlinedTextField(base, { base = it.trim() }, label = { Text("Endereço da API") }, singleLine = true, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(4.dp))
    OutlinedTextField(chave, { chave = it.trim() }, label = { Text(if (temChave) "Chave salva (cifrada no celular)" else "Chave de API") }, singleLine = true,
        visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(4.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Btn("Salvar chave", enabled = chave.isNotEmpty()) {
            runCatching { Cofre.salvar(ctx, preset, chave) }.onSuccess { chave = ""; temChave = true; aviso = "Chave salva, cifrada neste celular." }.onFailure { aviso = "Não deu para salvar a chave." }
            salvarPrefs()
        }
        if (temChave) Btn("Apagar chave") { Cofre.apagar(ctx, preset); temChave = false; aviso = "Chave apagada deste celular." }
    }
    val log = estado.optJSONArray("log")
    if (log != null) for (i in 0 until log.length()) {
        val l = log.getJSONObject(i)
        val q = l.optString("quem")
        Text((when (q) { "voce" -> "Você: "; "ia" -> "IA: "; "acao" -> "  › "; else -> "Aviso: " }) + l.optString("texto"),
            fontSize = if (q == "acao") 13.sp else 14.sp, color = when (q) { "erro" -> K.danger; "acao" -> K.text3; else -> K.text })
    }
    if (rodando) Text("Trabalhando... ${estado.optInt("passos")} passo(s)", color = K.text2, fontSize = 14.sp)
    if (aviso.isNotEmpty()) Text(aviso, color = K.text2, fontSize = 14.sp)
    OutlinedTextField(texto, { texto = it.take(2000) }, placeholder = { Text("Ex.: abre o WhatsApp e lê a última mensagem") }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(4.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Btn("Falar") {
            val i = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-BR").putExtra(RecognizerIntent.EXTRA_PROMPT, "O que a IA deve fazer?")
            runCatching { voz.launch(i) }.onFailure { aviso = "Este celular não tem reconhecimento de voz." }
        }
        if (!rodando) Btn("Enviar", true, enabled = telaLigada && texto.isNotBlank()) {
            salvarPrefs()
            val k = chave.ifEmpty { Cofre.ler(ctx, preset) ?: "" }
            val r = Core.call("cerebro_enviar", mapOf("provedor" to p[2], "modelo" to modelo, "base" to base, "chave" to k, "texto" to texto))
            if (r.ok()) { texto = ""; aviso = ""; estado = Core.call("cerebro_estado") } else aviso = r.err()
        }
        if (rodando) Btn("Parar", true) { Core.call("cerebro_parar") }
        if (!rodando && (log?.length() ?: 0) > 0) Btn("Nova conversa") { Core.call("cerebro_limpar"); estado = Core.call("cerebro_estado") }
    }
}
