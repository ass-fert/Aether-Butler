package com.aibutler.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.Key;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Batch J: only the two fixed token kinds are stored, encrypted with AES-GCM
 * under an Android Keystore key. No plaintext token is written to SharedPreferences.
 */
final class ButlerSecureTokenStore {
    private static final String PREFS_NAME = "ai_butler_mobile_secure_tokens";
    private static final String KEY_ALIAS = "ai_butler_mobile_tokens_v1";
    private static final String SEPARATOR = ":";

    private final SharedPreferences preferences;

    ButlerSecureTokenStore(Context context) {
        this.preferences = context
            .getApplicationContext()
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    String getToken(String kind) {
        validateKind(kind);
        String encoded = preferences.getString(kind, null);
        if (encoded == null) {
            return null;
        }
        try {
            return decrypt(encoded);
        } catch (Exception ignored) {
            // A key rotation or corrupt entry must not crash the shell.
            preferences.edit().remove(kind).apply();
            return null;
        }
    }

    void setToken(String kind, String value) {
        validateKind(kind);
        String trimmed = value == null ? "" : value.trim();
        if (trimmed.isEmpty()) {
            clearToken(kind);
            return;
        }
        try {
            preferences.edit().putString(kind, encrypt(trimmed)).apply();
        } catch (Exception error) {
            throw new IllegalStateException("secure token write failed");
        }
    }

    void clearToken(String kind) {
        validateKind(kind);
        preferences.edit().remove(kind).apply();
    }

    void clearAllTokens() {
        preferences.edit().remove("lan").remove("relay").apply();
    }

    private static void validateKind(String kind) {
        if (!"lan".equals(kind) && !"relay".equals(kind)) {
            throw new IllegalArgumentException("invalid token kind");
        }
    }

    private SecretKey getOrCreateKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        Key existing = keyStore.getKey(KEY_ALIAS, null);
        if (existing instanceof SecretKey) {
            return (SecretKey) existing;
        }
        KeyGenerator generator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            "AndroidKeyStore"
        );
        generator.init(
            new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        );
        return generator.generateKey();
    }

    private String encrypt(String plaintext) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey());
        byte[] iv = cipher.getIV();
        byte[] ciphertext = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(iv, Base64.NO_WRAP)
            + SEPARATOR
            + Base64.encodeToString(ciphertext, Base64.NO_WRAP);
    }

    private String decrypt(String encoded) throws Exception {
        int separator = encoded.indexOf(SEPARATOR);
        if (separator <= 0) {
            throw new IllegalArgumentException("invalid token encoding");
        }
        byte[] iv = Base64.decode(encoded.substring(0, separator), Base64.NO_WRAP);
        byte[] ciphertext = Base64.decode(encoded.substring(separator + 1), Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(
            Cipher.DECRYPT_MODE,
            getOrCreateKey(),
            new GCMParameterSpec(128, iv)
        );
        return new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
    }
}
