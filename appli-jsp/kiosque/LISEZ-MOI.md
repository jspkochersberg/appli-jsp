# JSP Kiosque

Appli Android qui verrouille la tablette de la section sur l'appli JSP
(https://jspkochersberg.github.io/appli-jsp/appli-jsp/).

- Construite par GitHub : `.github/workflows/kiosque.yml` (onglet Actions).
- Secrets : `KIOSK_PIN` (code de sortie) et `KIOSK_KEYSTORE` (clé de signature, à garder précieusement :
  sans elle, impossible de mettre l'appli à jour sur la tablette).
- Sortie du kiosque : 5 appuis rapides en haut à droite (sur le logo), puis le code PIN.
- Verrouillage : `adb shell dpm set-device-owner fr.jsptruch.kiosque/.AdminReceiver`
