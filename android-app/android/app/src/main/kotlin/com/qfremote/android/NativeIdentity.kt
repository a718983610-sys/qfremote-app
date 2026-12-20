package com.qfremote.android

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

internal object NativeIdentity {
    private const val alias = "qfr.native.login.v1"
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    // A new non-exportable proof key per fresh login. No key is shared with APK signing.
    fun rotate(): ByteArray {
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256).build()
        return KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
            .apply { initialize(spec) }.generateKeyPair().public.encoded
    }

    fun sign(message: ByteArray): ByteArray {
        require(message.size in 1..2048)
        val text = message.toString(Charsets.UTF_8)
        require(text.startsWith("qfr.native-request/1\n") || text.startsWith("qfr.android-login/1\n"))
        return Signature.getInstance("SHA256withECDSA").run {
            initSign(store().getKey(alias, null) as PrivateKey)
            update(message)
            sign()
        }
    }

    fun retire(spki: ByteArray) {
        val keys = store()
        if (keys.getCertificate(alias)?.publicKey?.encoded?.contentEquals(spki) == true) {
            keys.deleteEntry(alias)
        }
    }
}
