package solutions.kuky.easydex.core

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyPairGenerator
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The key that identifies this app to the phone's ADB. Whoever holds it can control
 * the phone, so on disk it only exists encrypted by a key that never leaves the Keystore.
 */
object Keys {
    private const val ALIAS = "adb-wrap"
    private const val IV = 12

    private fun file(c: Context) = File(c.noBackupFilesDir, "adb.key")

    /** PKCS#8. Creates the key on first use. Slow: call off the main thread. */
    @Synchronized
    fun load(c: Context): ByteArray {
        val f = file(c)
        if (f.exists()) {
            runCatching { return decrypt(f.readBytes()) }
            // The Keystore lost its key, so this copy is useless. Pairing again fixes it.
            forget(c)
        }
        val key = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair().private.encoded
        val tmp = File(f.path + ".tmp")
        tmp.writeBytes(encrypt(key))
        check(tmp.renameTo(f))
        return key
    }

    @Synchronized
    fun forget(c: Context) {
        file(c).delete()
        runCatching { store().deleteEntry(ALIAS) }
        Prefs(c).paired = false
    }

    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun wrapKey(): SecretKey = (store().getKey(ALIAS, null) as SecretKey?)
        ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setKeySize(256)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
            generateKey()
        }

    private fun cipher() = Cipher.getInstance("AES/GCM/NoPadding")

    private fun encrypt(data: ByteArray): ByteArray =
        cipher().run { init(Cipher.ENCRYPT_MODE, wrapKey()); iv + doFinal(data) }

    private fun decrypt(data: ByteArray): ByteArray = cipher().run {
        init(Cipher.DECRYPT_MODE, wrapKey(), GCMParameterSpec(128, data, 0, IV))
        doFinal(data, IV, data.size - IV)
    }
}
