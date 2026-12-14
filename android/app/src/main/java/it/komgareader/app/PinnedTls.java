package it.komgareader.app;

import java.io.IOException;
import java.net.URL;
import java.security.KeyStore;
import java.security.cert.Certificate;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.HashMap;
import java.util.Map;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;

/**
 * Server con certificato autofirmato (scelta dell'utente: «Accetta certificati non attendibili»).
 * Un certificato valido per il sistema viene accettato come sempre. Uno che il sistema non riconosce viene accettato
 * solo se è lo stesso già visto la prima volta (vedi {@link CertPins}); se cambia, la connessione è rifiutata.
 */
final class PinnedTls {
    /** Il certificato non è più quello visto alla prima connessione. */
    static final class ChangedException extends CertificateException {
        ChangedException() {
            super("Il certificato del server è cambiato");
        }
    }

    private static final Map<String, SSLSocketFactory> FACTORIES = new HashMap<>();

    private PinnedTls() {
    }

    static void apply(HttpsURLConnection https, URL url) throws IOException {
        String hostPort = CertPins.hostPort(url);
        https.setSSLSocketFactory(factory(hostPort));
        https.setHostnameVerifier(verifier(hostPort));
    }

    /** Vero se l'errore di connessione è dovuto a un certificato cambiato. */
    static boolean isChanged(Throwable e) {
        for (int i = 0; e != null && i < 8; i++, e = e.getCause()) {
            if (e instanceof ChangedException) return true;
        }
        return false;
    }

    private static synchronized SSLSocketFactory factory(String hostPort) throws IOException {
        SSLSocketFactory f = FACTORIES.get(hostPort);
        if (f == null) {
            try {
                TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
                tmf.init((KeyStore) null);
                X509TrustManager system = null;
                for (TrustManager tm : tmf.getTrustManagers()) {
                    if (tm instanceof X509TrustManager) {
                        system = (X509TrustManager) tm;
                        break;
                    }
                }
                if (system == null) throw new IOException("Nessun gestore dei certificati di sistema");
                SSLContext ctx = SSLContext.getInstance("TLS");
                ctx.init(null, new TrustManager[]{new PinTrustManager(hostPort, system)}, null);
                f = ctx.getSocketFactory();
                FACTORIES.put(hostPort, f);
            } catch (IOException e) {
                throw e;
            } catch (Exception e) {
                throw new IOException(e);
            }
        }
        return f;
    }

    /** Il nome del server deve corrispondere al certificato, a meno che non sia proprio quello ricordato. */
    private static HostnameVerifier verifier(String hostPort) {
        HostnameVerifier standard = HttpsURLConnection.getDefaultHostnameVerifier();
        return (host, session) -> {
            if (standard.verify(host, session)) return true;
            try {
                Certificate[] peer = session.getPeerCertificates();
                String pinned = CertPins.get(hostPort);
                return pinned != null && peer.length > 0 && pinned.equals(CertPins.fingerprint(peer[0]));
            } catch (Exception e) {
                return false;
            }
        };
    }

    private static final class PinTrustManager implements X509TrustManager {
        private final String hostPort;
        private final X509TrustManager system;

        PinTrustManager(String hostPort, X509TrustManager system) {
            this.hostPort = hostPort;
            this.system = system;
        }

        @Override
        public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            system.checkClientTrusted(chain, authType);
        }

        @Override
        public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            try {
                system.checkServerTrusted(chain, authType);
            } catch (CertificateException untrusted) {
                if (chain == null || chain.length == 0) throw untrusted;
                String seen = CertPins.fingerprint(chain[0]);
                String pinned = CertPins.get(hostPort);
                if (pinned == null) {
                    CertPins.put(hostPort, seen);   // prima connessione: si ricorda questo certificato
                } else if (!pinned.equals(seen)) {
                    throw new ChangedException();
                }
            }
        }

        @Override
        public X509Certificate[] getAcceptedIssuers() {
            return system.getAcceptedIssuers();
        }
    }
}
