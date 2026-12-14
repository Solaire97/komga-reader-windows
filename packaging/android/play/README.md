# Pubblicare Komga Reader su Google Play

Questa cartella raccoglie quello che serve per il Play Store. Il codice è già pronto: la versione per Play è la variante **`play`** dell'app Android (stesso nome di pacchetto `it.komgareader.app`).

| | `direct` (GitHub) | `play` (Google Play) |
|---|---|---|
| Uscita | `KomgaReader.apk` | `app-play-release.aab` |
| Aggiornamenti | da sola, dalle release di GitHub | li fa Google Play |
| Permesso `REQUEST_INSTALL_PACKAGES` | sì | **no** (Play non lo permette per l'auto-aggiornamento) |
| Livello API di destinazione | 36 | 36 |

Il certificato di un server autofirmato non viene più accettato «a occhi chiusi» (Play lo segnala come falla): si ricorda l'impronta SHA-256 del certificato visto alla prima connessione e si rifiuta un certificato diverso (`PinnedTls.java`, `CertPins.java`). Vale per entrambe le varianti.

## 1. Creare il pacchetto

```powershell
cd android
.\gradlew.bat bundlePlayRelease
```

Il file è `android\app\build\outputs\bundle\playRelease\app-play-release.aab`. Va firmato con la chiave di caricamento (`<cartella utente>\Android\keystore\komga-reader.properties`, vedi README principale). Per ogni nuova pubblicazione aumenta `versionCode` in `android/app/build.gradle` (deve essere maggiore di quello già caricato).

## 2. Account e primo caricamento

1. Crea l'account su https://play.google.com/console (quota di registrazione una tantum, verifica dell'identità).
2. *Crea app* → nome «Komga Reader», lingua predefinita inglese (o italiano), app, gratuita.
3. **Firma delle app di Play** (consigliata, obbligatoria per gli AAB): al primo caricamento scegli
   - *usa la chiave generata da Google*: le copie installate da GitHub e quelle da Play hanno firme diverse e **non si aggiornano a vicenda**;
   - oppure *carica la chiave esistente* (esportandola con lo strumento PEPK che Play Console indica): le due versioni restano compatibili. Decidilo prima del primo caricamento, non si cambia dopo.
4. Gli account personali nuovi (creati dopo il 13/11/2023) devono fare un **test chiuso con almeno 12 tester iscritti per 14 giorni di fila** prima di chiedere l'accesso alla produzione. Gli account di organizzazione non ne hanno bisogno.

## 3. Moduli da compilare in Play Console

- **Scheda dello Store**: testi in `listing.md`; icona 512×512 (`assets/icon-512.png`), immagine in evidenza 1024×500 (`assets/feature-graphic.png`), screenshot del telefono (`assets/phone-1-home.png` … `phone-4-series.png`, 1080×2400, fatti su un emulatore Android 16 con i dati inventati del server di prova; Play ne vuole da 2 a 8). Per un altro tema o un'altra lingua si rifanno aprendo l'app sull'emulatore.
- **Informativa sulla privacy**: URL pubblico di `PRIVACY.md`, per esempio
  `https://github.com/Solaire97/komga-reader-windows/blob/main/PRIVACY.md` (serve che il file sia nel ramo `main`; fino ad allora si può usare l'indirizzo del ramo `feature/android-librerie-nascoste`).
- **Accesso all'app**: l'app non mostra nulla senza un server. Scegli «L'accesso è limitato» e indica a chi revisiona un server di prova raggiungibile da internet con le credenziali (vedi sotto).
- **Sicurezza dei dati**: vedi `data-safety.md`.
- **Classificazione dei contenuti**: questionario; l'app non contiene contenuti propri (i contenuti vengono dal server dell'utente). Rispondi sulla base di ciò che l'app stessa mostra: nessuno.
- **Pubblico di destinazione**: 18+ (non è pensata per i bambini).
- **Annunci**: no. **Categoria**: Libri e consultazione.
- **Dichiarazioni sui permessi**: la variante `play` usa solo `INTERNET`; non servono moduli speciali.
- **Traffico non cifrato**: l'app ammette HTTP perché molti server di casa non hanno HTTPS; se Play Console lo chiede, spiega che i server Komga sono in rete locale.

### Server di prova per la revisione

Per i revisori serve un server Komga con qualche contenuto. Il progetto include un finto server con dati inventati (`tools/MockKomga/mock_komga.py`, utente `demo@komga.local`, password `demo`). Va reso raggiungibile da internet per tutto il periodo della revisione (per esempio con un tunnel HTTPS come Cloudflare Tunnel) e l'indirizzo e le credenziali vanno scritti in *Accesso all'app*.

## 4. Dopo la pubblicazione

- Ogni versione nuova: aumenta `versionCode`/`versionName`, `bundlePlayRelease`, carica l'AAB in una nuova release (prima in *Test interno* per provarla).
- Le versioni di GitHub e di Play escono dallo stesso codice: la variante cambia solo con `assembleDirectRelease` / `bundlePlayRelease`.
