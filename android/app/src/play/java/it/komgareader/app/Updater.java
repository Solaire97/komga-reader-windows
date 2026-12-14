package it.komgareader.app;

import org.json.JSONObject;

/**
 * Versione per Google Play: gli aggiornamenti li fa il Play Store, quindi qui non c'è niente da scaricare né da installare
 * (le norme di Play vietano alle app di aggiornarsi da sole). L'interfaccia lo sa dal campo «updates» dello stato
 * e non mostra i comandi di aggiornamento; questa classe esiste solo perché il resto dell'app usa la stessa interfaccia.
 * La versione scaricata da GitHub ha la classe vera in src/direct.
 */
final class Updater {
    /** Mai in attesa di un permesso: la versione per Play non installa pacchetti. */
    volatile boolean waitingForPermission;

    Updater(MainActivity app) {
    }

    private static UserException managedByPlay() {
        return new UserException("Gli aggiornamenti sono gestiti da Google Play.");
    }

    void setDevSource(String url) throws UserException {
        throw managedByPlay();
    }

    JSONObject check(String currentVersion) throws Exception {
        throw managedByPlay();
    }

    JSONObject download() throws Exception {
        throw managedByPlay();
    }

    JSONObject install() throws Exception {
        throw managedByPlay();
    }

    void cancel() {
    }

    void cleanup() {
    }

    void resumeAfterPermission() {
    }
}
