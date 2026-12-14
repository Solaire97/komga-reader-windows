# Modulo «Sicurezza dei dati» (Data safety)

Risposte proposte per la variante `play`. Sono dichiarazioni dello sviluppatore: rileggile prima di inviarle, e aggiornale se l'app cambia.

**Raccolta e condivisione dei dati**
- *L'app raccoglie o condivide uno dei tipi di dati utente richiesti?* → **No.**
  Motivo: l'app non invia nulla allo sviluppatore né a terzi, non ha statistiche, pubblicità né SDK di terzi. Le credenziali e l'avanzamento di lettura vanno soltanto al server Komga che l'utente stesso configura (un server dell'utente, non dello sviluppatore) e sono elaborati sul dispositivo.
  Se invece Google ritenesse che le credenziali inviate al server configurato vadano dichiarate, l'alternativa è dichiarare **Informazioni personali → Indirizzo email** e **Informazioni sull'account → Altre informazioni sull'account** (la password) come «raccolti», **non condivisi**, finalità *Funzionalità dell'app* e *Gestione dell'account*, con la nota che vanno solo al server scelto dall'utente.

**Pratiche di sicurezza**
- *I dati sono cifrati in transito?* → **Sì** per i server HTTPS. (L'app ammette anche server HTTP in rete locale, scelta dell'utente.) Dichiara «sì» solo se la tua revisione concorda; in caso di dubbio descrivilo nel campo note.
- *Si può chiedere l'eliminazione dei dati?* → I dati restano sul dispositivo e si cancellano disinstallando l'app o eliminando il server nell'app. Nessun dato è conservato dallo sviluppatore.
- *App progettata per le famiglie?* → No.

**Altro**
- Nessun ID pubblicitario (non dichiarare «ID pubblicitario»; nel manifest non c'è il permesso `AD_ID`).
- Nessun SDK di terzi.
