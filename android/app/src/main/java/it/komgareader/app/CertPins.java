package it.komgareader.app;

import android.content.Context;
import android.content.SharedPreferences;

import java.net.URL;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.security.cert.CertificateEncodingException;
import java.util.Locale;

/**
 * Impronte (SHA-256) dei certificati che l'utente ha scelto di accettare per i propri server con certificato
 * autofirmato. Si ricorda quella vista alla prima connessione e si accetta solo quella: se cambia, la connessione
 * viene rifiutata (come l'avviso di SSH per una chiave cambiata).
 */
final class CertPins {
    private static final String PREFS = "cert-pins";
    private static volatile SharedPreferences prefs;

    private CertPins() {
    }

    static void init(Context context) {
        if (prefs == null) prefs = context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** «host:porta» a cui è legata l'impronta. */
    static String hostPort(URL url) {
        int port = url.getPort() == -1 ? url.getDefaultPort() : url.getPort();
        return url.getHost().toLowerCase(Locale.ROOT) + ":" + port;
    }

    static String hostPort(String baseUrl) {
        try {
            return hostPort(new URL(baseUrl));
        } catch (Exception e) {
            return null;
        }
    }

    static String get(String hostPort) {
        SharedPreferences p = prefs;
        return p == null || hostPort == null ? null : p.getString(hostPort, null);
    }

    static void put(String hostPort, String fingerprint) {
        SharedPreferences p = prefs;
        if (p != null && hostPort != null) p.edit().putString(hostPort, fingerprint).apply();
    }

    /** Dimentica l'impronta: alla prossima connessione si ricorderà il certificato che il server presenta allora. */
    static void forget(String baseUrl) {
        SharedPreferences p = prefs;
        String key = hostPort(baseUrl);
        if (p != null && key != null) p.edit().remove(key).apply();
    }

    static String fingerprint(Certificate certificate) throws CertificateEncodingException {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded());
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) sb.append(String.format(Locale.ROOT, "%02x", b));
            return sb.toString();
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
