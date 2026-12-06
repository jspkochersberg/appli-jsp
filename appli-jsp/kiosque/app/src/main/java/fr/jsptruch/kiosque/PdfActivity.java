package fr.jsptruch.kiosque;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.File;

/** Lecteur de PDF intégré : les PDF de l'appli JSP (fiches, bilans, mémos) s'affichent sans quitter le kiosque. */
public class PdfActivity extends Activity {

    public static final String EXTRA_CHEMIN = "chemin";
    public static final String EXTRA_TITRE = "titre";
    private static final int PAGES_MAX = 60;

    private PdfRenderer rendu;
    private ParcelFileDescriptor fd;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        LinearLayout racine = new LinearLayout(this);
        racine.setOrientation(LinearLayout.VERTICAL);
        racine.setBackgroundColor(Color.parseColor("#E5E5E5"));

        Button fermer = new Button(this);
        String titre = getIntent().getStringExtra(EXTRA_TITRE);
        fermer.setText("✕  Fermer" + (titre != null ? "  ·  " + titre : ""));
        fermer.setAllCaps(false);
        fermer.setTextColor(Color.WHITE);
        fermer.setBackgroundColor(Color.parseColor("#C8102E"));
        fermer.setOnClickListener(v -> finish());
        racine.addView(fermer, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52)));

        ScrollView defil = new ScrollView(this);
        LinearLayout pages = new LinearLayout(this);
        pages.setOrientation(LinearLayout.VERTICAL);
        pages.setPadding(dp(8), dp(8), dp(8), dp(8));
        defil.addView(pages);
        racine.addView(defil, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(racine);

        try {
            File f = new File(getIntent().getStringExtra(EXTRA_CHEMIN));
            fd = ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
            rendu = new PdfRenderer(fd);
            int largeur = Math.min(getResources().getDisplayMetrics().widthPixels - dp(16), 2000);
            int n = Math.min(rendu.getPageCount(), PAGES_MAX);
            for (int i = 0; i < n; i++) {
                PdfRenderer.Page p = rendu.openPage(i);
                int hauteur = (int) ((float) largeur * p.getHeight() / p.getWidth());
                Bitmap bm = Bitmap.createBitmap(largeur, hauteur, Bitmap.Config.ARGB_8888);
                bm.eraseColor(Color.WHITE);
                p.render(bm, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                p.close();
                ImageView iv = new ImageView(this);
                iv.setImageBitmap(bm);
                iv.setAdjustViewBounds(true);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.bottomMargin = dp(8);
                pages.addView(iv, lp);
            }
            if (rendu.getPageCount() > PAGES_MAX) pages.addView(message("… document tronqué à " + PAGES_MAX + " pages."));
        } catch (Exception e) {
            pages.addView(message("Impossible d'afficher ce PDF : " + e.getMessage()));
        }
    }

    private TextView message(String t) {
        TextView tv = new TextView(this);
        tv.setText(t);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(dp(16), dp(24), dp(16), dp(24));
        return tv;
    }

    @Override
    protected void onDestroy() {
        try { if (rendu != null) rendu.close(); if (fd != null) fd.close(); } catch (Exception ignore) { }
        super.onDestroy();
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }
}
