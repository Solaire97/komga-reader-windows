using System.Globalization;

namespace KomgaReader.Services;

/// <summary>
/// Testi delle finestre native, quelle che compaiono prima che l'interfaccia web sia pronta (WebView2 mancante,
/// errore imprevisto): italiano, inglese o spagnolo secondo la lingua di Windows, inglese per tutte le altre.
/// Tutto il resto dell'interfaccia è nelle pagine web (wwwroot/js/i18n).
/// </summary>
internal static class Loc
{
    private static readonly string Lang = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName;

    public static string Pick(string it, string en, string es) => Lang switch { "it" => it, "es" => es, _ => en };
}
