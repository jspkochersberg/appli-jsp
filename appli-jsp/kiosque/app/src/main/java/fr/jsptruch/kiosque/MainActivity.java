package fr.jsptruch.kiosque;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.admin.DevicePolicyManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.os.UserManager;
import android.provider.Settings;
import android.text.InputType;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * Kiosque de la tablette de la section JSP de Truchtersheim.
 *
 * - Affiche l'appli JSP en plein écran (WebView).
 * - Quand l'appli est « propriétaire de l'appareil » (commande ADB), Android verrouille la tablette dessus :
 *   pas d'écran d'accueil, pas d'applis récentes, pas de barre de notifications, démarrage automatique.
 * - Sortie : 5 appuis rapides dans le coin en haut à droite (sur le logo), puis le code PIN.
 * - Les pages Google (fiches mémo Drive…) s'ouvrent dans une fenêtre par-dessus ; les PDF dans un lecteur intégré.
 */
public class MainActivity extends Activity {

    private static final String SEL = "jsptruch-kiosque:";
    /** Kiosque mis en pause par le code PIN : volontairement non enregistré (un redémarrage reverrouille). */
    private static boolean enPause = false;

    private DevicePolicyManager dpm;
    private ComponentName admin;
    private SharedPreferences prefs;
    private final Handler h = new Handler(Looper.getMainLooper());

    private FrameLayout racine;
    private WebView web;
    private LinearLayout fenetre;      // fenêtre par-dessus pour les pages Google
    private WebView webFenetre;
    private TextView bandeauPause;

    private long[] appuis = new long[5];
    private int nbAppuis = 0;
    private int essaisRates = 0;
    private long bloqueJusqua = 0;
    private boolean erreurReseau = false;
    /** Vrai quand c'est l'appli elle-même qui ouvre un autre écran (lecteur PDF) : pas de relance automatique. */
    private boolean ouvertureInterne = false;

    // ------------------------------------------------------------------ cycle de vie

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        dpm = (DevicePolicyManager) getSystemService(Context.DEVICE_POLICY_SERVICE);
        admin = new ComponentName(this, AdminReceiver.class);
        prefs = getSharedPreferences("kiosque", MODE_PRIVATE);

        racine = new FrameLayout(this);
        racine.setBackgroundColor(Color.WHITE);
        setContentView(racine);

        web = new WebView(this);
        reglerWebView(web, true);
        racine.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        construireBandeauPause();
        construireCoinSecret();

        if (b != null) web.restoreState(b);
        if (web.getUrl() == null) web.loadUrl(BuildConfig.URL_APPLI);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onResume() {
        super.onResume();
        ouvertureInterne = false;
        if (estProprietaire()) {
            if (!enPause) { appliquerVerrouillage(); demarrerVerrou(); }
        }
        majBandeauPause();
    }

    /**
     * Filet de sécurité : si l'appli est fermée ou cachée (ex. la croix de la barre de fenêtre HyperOS),
     * elle se rouvre d'elle-même tant que le kiosque n'est pas en pause.
     */
    @Override
    protected void onStop() {
        super.onStop();
        if (estProprietaire() && !enPause && !ouvertureInterne && !isChangingConfigurations()) {
            h.postDelayed(() -> {
                if (enPause || ouvertureInterne) return;
                Intent i = new Intent(this, MainActivity.class);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
                try { startActivity(i); } catch (Exception ignore) { }
            }, 600);
        }
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        if (estProprietaire() && !enPause) demarrerVerrou();
    }

    @Override
    public void onBackPressed() {
        if (fenetre != null) { fermerFenetre(); return; }
        // Le retour ne quitte jamais l'appli : il est ignoré sur l'écran principal.
        if (!estProprietaire() || enPause) super.onBackPressed();
    }

    // ------------------------------------------------------------------ verrouillage (propriétaire de l'appareil)

    private boolean estProprietaire() {
        return dpm != null && dpm.isDeviceOwnerApp(getPackageName());
    }

    private void appliquerVerrouillage() {
        try {
            dpm.setLockTaskPackages(admin, new String[]{getPackageName()});
            if (Build.VERSION.SDK_INT >= 28) {
                // Seul le menu du bouton marche/arrêt reste accessible (éteindre, redémarrer).
                dpm.setLockTaskFeatures(admin, DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS);
            }
            IntentFilter accueil = new IntentFilter(Intent.ACTION_MAIN);
            accueil.addCategory(Intent.CATEGORY_HOME);
            accueil.addCategory(Intent.CATEGORY_DEFAULT);
            dpm.addPersistentPreferredActivity(admin, accueil, new ComponentName(this, MainActivity.class));
            dpm.setStatusBarDisabled(admin, true);
            dpm.setKeyguardDisabled(admin, true);
            dpm.addUserRestriction(admin, UserManager.DISALLOW_SAFE_BOOT);
            dpm.addUserRestriction(admin, UserManager.DISALLOW_ADD_USER);
        } catch (Exception e) {
            Toast.makeText(this, "Verrouillage incomplet : " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private void demarrerVerrou() {
        try { startLockTask(); } catch (Exception ignore) { }
    }

    /** Pause : la tablette redevient normale jusqu'à « Reprendre » ou au prochain redémarrage. */
    private void mettreEnPause(String ouvrir) {
        enPause = true;
        try { stopLockTask(); } catch (Exception ignore) { }
        try { dpm.setStatusBarDisabled(admin, false); } catch (Exception ignore) { }
        majBandeauPause();
        if (ouvrir != null) h.postDelayed(() -> ouvrirAppliSysteme(ouvrir), 400);
    }

    private void reprendre() {
        enPause = false;
        if (estProprietaire()) { appliquerVerrouillage(); demarrerVerrou(); }
        majBandeauPause();
        Toast.makeText(this, "🔒 Kiosque verrouillé", Toast.LENGTH_SHORT).show();
    }

    /** Rend la tablette normale pour toujours : ensuite l'appli kiosque peut être désinstallée. */
    private void desactiverDefinitivement() {
        try { stopLockTask(); } catch (Exception ignore) { }
        try {
            dpm.clearPackagePersistentPreferredActivities(admin, getPackageName());
            dpm.setStatusBarDisabled(admin, false);
            dpm.setKeyguardDisabled(admin, false);
            dpm.clearUserRestriction(admin, UserManager.DISALLOW_SAFE_BOOT);
            dpm.clearUserRestriction(admin, UserManager.DISALLOW_ADD_USER);
            dpm.setLockTaskPackages(admin, new String[0]);
            dpm.clearDeviceOwnerApp(getPackageName());
        } catch (Exception e) {
            Toast.makeText(this, "Erreur : " + e.getMessage(), Toast.LENGTH_LONG).show();
            return;
        }
        enPause = true;
        majBandeauPause();
        new AlertDialog.Builder(this)
                .setTitle("Kiosque désactivé")
                .setMessage("La tablette est redevenue normale. Tu peux maintenant désinstaller « JSP Kiosque » depuis les Paramètres.")
                .setPositiveButton("Ouvrir les Paramètres", (d, w) -> ouvrirAppliSysteme(Settings.ACTION_APPLICATION_SETTINGS))
                .setNegativeButton("Fermer", null)
                .show();
    }

    private void ouvrirAppliSysteme(String action) {
        try {
            if ("playstore".equals(action)) {
                Intent i = getPackageManager().getLaunchIntentForPackage("com.android.vending");
                if (i != null) startActivity(i);
                else Toast.makeText(this, "Play Store introuvable", Toast.LENGTH_SHORT).show();
            } else {
                startActivity(new Intent(action));
            }
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Impossible d'ouvrir cet écran", Toast.LENGTH_SHORT).show();
        }
    }

    // ------------------------------------------------------------------ WebView

    private void reglerWebView(WebView w, boolean principale) {
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setUserAgentString(s.getUserAgentString() + " JSPKiosque/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(w, true);

        if (principale) w.addJavascriptInterface(new Pont(), "KiosqueJSP");

        w.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (principale) {
                    if (estAppli(u)) return false;
                    ouvrirFenetre(u.toString());
                    return true;
                }
                if (estGoogle(u)) return false;
                Toast.makeText(MainActivity.this, "Ce site n'est pas accessible sur la tablette.", Toast.LENGTH_SHORT).show();
                return true;
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                if (principale) {
                    v.evaluateJavascript(SCRIPT_TELECHARGEMENTS, null);
                    if (url != null && url.startsWith("http")) erreurReseau = false;
                }
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (principale && r.isForMainFrame()) {
                    erreurReseau = true;
                    v.loadDataWithBaseURL(null, PAGE_HORS_LIGNE, "text/html", "UTF-8", null);
                    h.removeCallbacks(reessayer);
                    h.postDelayed(reessayer, 15000);
                }
            }
        });

        w.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView v, boolean dialogue, boolean geste, Message m) {
                // window.open / target="_blank" : on récupère l'adresse dans une WebView temporaire.
                WebView tmp = new WebView(MainActivity.this);
                final boolean[] fait = {false};
                tmp.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView t, WebResourceRequest r) {
                        if (!fait[0]) { fait[0] = true; ouvrirFenetre(r.getUrl().toString()); }
                        h.post(t::destroy);
                        return true;
                    }

                    @Override
                    public void onPageStarted(WebView t, String url, android.graphics.Bitmap icone) {
                        if (fait[0] || url == null || !url.startsWith("http")) return;
                        fait[0] = true;
                        t.stopLoading();
                        ouvrirFenetre(url);
                        h.post(t::destroy);
                    }
                });
                WebView.WebViewTransport tr = (WebView.WebViewTransport) m.obj;
                tr.setWebView(tmp);
                m.sendToTarget();
                return true;
            }
        });

        w.setDownloadListener((url, ua, cd, mime, len) -> {
            if (url != null && url.startsWith("blob:")) return; // géré par SCRIPT_TELECHARGEMENTS
            if (url != null && url.startsWith("http")) ouvrirFenetre(url);
        });
    }

    private final Runnable reessayer = () -> { if (erreurReseau) web.loadUrl(BuildConfig.URL_APPLI); };

    private static boolean estAppli(Uri u) {
        String app = BuildConfig.URL_APPLI;
        String s = u.toString();
        return s.startsWith(app) || s.equals(app.substring(0, app.length() - 1));
    }

    private static boolean estGoogle(Uri u) {
        String h = u.getHost();
        if (h == null || !"https".equals(u.getScheme())) return false;
        return h.equals("google.com") || h.endsWith(".google.com") || h.endsWith(".googleusercontent.com")
                || h.endsWith(".gstatic.com") || h.equals("youtube.com") || h.endsWith(".youtube.com");
    }

    // ------------------------------------------------------------------ fenêtre par-dessus (pages Google)

    private void ouvrirFenetre(String url) {
        Uri u = Uri.parse(url);
        if (!estGoogle(u) && !estAppli(u)) {
            Toast.makeText(this, "Ce site n'est pas accessible sur la tablette.", Toast.LENGTH_SHORT).show();
            return;
        }
        if (estAppli(u)) { web.loadUrl(url); return; }
        if (fenetre == null) {
            fenetre = new LinearLayout(this);
            fenetre.setOrientation(LinearLayout.VERTICAL);
            fenetre.setBackgroundColor(Color.WHITE);
            Button fermer = new Button(this);
            fermer.setText("✕  Fermer et revenir à l'appli JSP");
            fermer.setAllCaps(false);
            fermer.setTextColor(Color.WHITE);
            fermer.setBackgroundColor(Color.parseColor("#C8102E"));
            fermer.setOnClickListener(v -> fermerFenetre());
            fenetre.addView(fermer, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52)));
            webFenetre = new WebView(this);
            reglerWebView(webFenetre, false);
            fenetre.addView(webFenetre, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
            racine.addView(fenetre, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }
        webFenetre.loadUrl(url);
    }

    private void fermerFenetre() {
        if (fenetre == null) return;
        racine.removeView(fenetre);
        webFenetre.destroy();
        webFenetre = null;
        fenetre = null;
    }

    // ------------------------------------------------------------------ fichiers (PDF de l'appli)

    /** Les PDF de l'appli sont des liens « blob: » ; ce script les lit et les passe à l'appli Android. */
    private static final String SCRIPT_TELECHARGEMENTS =
            "(function(){if(window.__kiosque)return;window.__kiosque=1;" +
            "document.addEventListener('click',function(e){" +
            "var a=e.target&&e.target.closest?e.target.closest('a[href^=\"blob:\"]'):null;if(!a)return;" +
            "e.preventDefault();e.stopPropagation();" +
            "var nom=a.getAttribute('download')||'document.pdf';" +
            "fetch(a.href).then(function(r){return r.blob();}).then(function(b){" +
            "var f=new FileReader();f.onload=function(){KiosqueJSP.ouvrirFichier(String(f.result).split(',')[1]||'',nom,b.type||'');};" +
            "f.readAsDataURL(b);}).catch(function(err){KiosqueJSP.erreur(String(err));});" +
            "},true);})();";

    private class Pont {
        @JavascriptInterface
        public void ouvrirFichier(String b64, String nom, String type) {
            boolean pdf = (type != null && type.contains("pdf")) || (nom != null && nom.toLowerCase().endsWith(".pdf"));
            if (!pdf) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Ce type de fichier ne s'ouvre pas sur la tablette.", Toast.LENGTH_LONG).show());
                return;
            }
            try {
                File dossier = new File(getCacheDir(), "pdf");
                if (!dossier.exists()) dossier.mkdirs();
                File[] anciens = dossier.listFiles();
                if (anciens != null) for (File f : anciens) f.delete();
                String sur = (nom == null ? "document.pdf" : nom).replaceAll("[^A-Za-z0-9._ -]", "_");
                File f = new File(dossier, sur);
                try (FileOutputStream o = new FileOutputStream(f)) { o.write(Base64.decode(b64, Base64.DEFAULT)); }
                Intent i = new Intent(MainActivity.this, PdfActivity.class);
                i.putExtra(PdfActivity.EXTRA_CHEMIN, f.getAbsolutePath());
                i.putExtra(PdfActivity.EXTRA_TITRE, nom);
                runOnUiThread(() -> { ouvertureInterne = true; startActivity(i); });
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "PDF illisible : " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }

        @JavascriptInterface
        public void erreur(String m) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, "Fichier impossible à ouvrir : " + m, Toast.LENGTH_LONG).show());
        }
    }

    // ------------------------------------------------------------------ coin secret + code PIN

    /** Zone invisible en haut à droite (sur le logo, qui n'a pas d'action) : 5 appuis rapides ouvrent le menu. */
    private void construireCoinSecret() {
        View coin = new View(this);
        coin.setOnTouchListener((v, e) -> {
            if (e.getAction() != MotionEvent.ACTION_DOWN) return true;
            long t = System.currentTimeMillis();
            appuis[nbAppuis % 5] = t;
            nbAppuis++;
            if (nbAppuis >= 5 && t - appuis[nbAppuis % 5] < 3000) { nbAppuis = 0; demanderCode(); }
            return true;
        });
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(dp(64), dp(64));
        lp.gravity = Gravity.TOP | Gravity.END;
        racine.addView(coin, lp);
    }

    private void demanderCode() {
        long reste = bloqueJusqua - System.currentTimeMillis();
        if (reste > 0) {
            Toast.makeText(this, "Trop d'essais : réessaie dans " + (reste / 1000 + 1) + " s", Toast.LENGTH_SHORT).show();
            return;
        }
        EditText champ = new EditText(this);
        champ.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        champ.setHint("Code PIN");
        champ.setGravity(Gravity.CENTER);
        champ.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        AlertDialog d = new AlertDialog.Builder(this)
                .setTitle("🔒 Code administrateur")
                .setView(encadrer(champ))
                .setPositiveButton("Valider", (x, w) -> verifierCode(champ.getText().toString()))
                .setNegativeButton("Annuler", null)
                .create();
        d.show();
        champ.requestFocus();
    }

    private void verifierCode(String saisi) {
        String attendu = prefs.getString("pin", BuildConfig.PIN_EMPREINTE);
        if (attendu == null || attendu.isEmpty()) {
            Toast.makeText(this, "Aucun code PIN dans cette version (secret KIOSK_PIN manquant).", Toast.LENGTH_LONG).show();
            return;
        }
        if (empreinte(saisi).equals(attendu)) {
            essaisRates = 0;
            menuAdmin();
        } else {
            essaisRates++;
            if (essaisRates >= 5) { bloqueJusqua = System.currentTimeMillis() + 60000; essaisRates = 0; }
            Toast.makeText(this, "Code incorrect", Toast.LENGTH_SHORT).show();
        }
    }

    private static String empreinte(String pin) {
        try {
            byte[] o = MessageDigest.getInstance("SHA-256").digest((SEL + pin.trim()).getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte x : o) sb.append(String.format("%02x", x));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private void menuAdmin() {
        String etat = estProprietaire()
                ? (enPause ? "Kiosque en PAUSE (tablette libre)" : "Kiosque VERROUILLÉ ✅")
                : "⚠️ Verrouillage pas encore activé (commande ADB à faire)";
        String[] choix = {
                "🔄 Recharger l'appli JSP",
                enPause ? "🔒 Reprendre le verrouillage" : "⏸ Mettre en pause et ouvrir les Paramètres",
                "📶 Réglages Wi-Fi (met en pause)",
                "🛒 Play Store, mises à jour (met en pause)",
                "🔑 Changer le code PIN",
                "⛔ Désactiver le kiosque définitivement",
                "ℹ️ Version " + BuildConfig.VERSION_NAME
        };
        new AlertDialog.Builder(this)
                .setTitle(etat)
                .setItems(choix, (d, i) -> {
                    switch (i) {
                        case 0: web.clearCache(false); web.loadUrl(BuildConfig.URL_APPLI); break;
                        case 1: if (enPause) reprendre(); else mettreEnPause(Settings.ACTION_SETTINGS); break;
                        case 2: mettreEnPause(Settings.ACTION_WIFI_SETTINGS); break;
                        case 3: mettreEnPause("playstore"); break;
                        case 4: changerCode(); break;
                        case 5: confirmerDesactivation(); break;
                        default: break;
                    }
                })
                .setNegativeButton("Fermer", null)
                .show();
    }

    private void changerCode() {
        EditText a = new EditText(this), b = new EditText(this);
        for (EditText e : new EditText[]{a, b}) {
            e.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
            e.setGravity(Gravity.CENTER);
        }
        a.setHint("Nouveau code (4 chiffres ou plus)");
        b.setHint("Retape le nouveau code");
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.addView(a);
        l.addView(b);
        new AlertDialog.Builder(this)
                .setTitle("🔑 Nouveau code PIN")
                .setView(encadrer(l))
                .setPositiveButton("Enregistrer", (d, w) -> {
                    String x = a.getText().toString().trim();
                    if (x.length() < 4 || !x.equals(b.getText().toString().trim())) {
                        Toast.makeText(this, "Codes différents ou trop courts : rien n'a changé.", Toast.LENGTH_LONG).show();
                        return;
                    }
                    prefs.edit().putString("pin", empreinte(x)).apply();
                    Toast.makeText(this, "Code PIN changé", Toast.LENGTH_SHORT).show();
                })
                .setNegativeButton("Annuler", null)
                .show();
    }

    private void confirmerDesactivation() {
        new AlertDialog.Builder(this)
                .setTitle("Désactiver le kiosque ?")
                .setMessage("La tablette redeviendra normale et pourra être utilisée pour autre chose. Pour reverrouiller, il faudra refaire la commande ADB depuis un ordinateur.")
                .setPositiveButton("Désactiver", (d, w) -> desactiverDefinitivement())
                .setNegativeButton("Annuler", null)
                .show();
    }

    // ------------------------------------------------------------------ bandeau « en pause »

    private void construireBandeauPause() {
        bandeauPause = new TextView(this);
        bandeauPause.setText("⏸ Kiosque en pause — touche ici pour reverrouiller");
        bandeauPause.setTextColor(Color.WHITE);
        bandeauPause.setTypeface(Typeface.DEFAULT_BOLD);
        bandeauPause.setGravity(Gravity.CENTER);
        bandeauPause.setBackgroundColor(Color.parseColor("#4C1D95"));
        bandeauPause.setPadding(dp(12), dp(10), dp(12), dp(10));
        bandeauPause.setOnClickListener(v -> reprendre());
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.gravity = Gravity.BOTTOM;
        racine.addView(bandeauPause, lp);
    }

    private void majBandeauPause() {
        if (bandeauPause != null) bandeauPause.setVisibility(estProprietaire() && enPause ? View.VISIBLE : View.GONE);
    }

    // ------------------------------------------------------------------ outils

    private View encadrer(View v) {
        FrameLayout f = new FrameLayout(this);
        f.setPadding(dp(24), dp(8), dp(24), 0);
        f.addView(v);
        return f;
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private static final String PAGE_HORS_LIGNE =
            "<html><body style=\"font-family:sans-serif;text-align:center;padding:60px 24px;color:#333\">" +
            "<div style=\"font-size:48px\">📶</div><h2>Pas de réseau</h2>" +
            "<p>L'appli JSP se rechargera toute seule dès que la tablette sera connectée.</p></body></html>";
}
