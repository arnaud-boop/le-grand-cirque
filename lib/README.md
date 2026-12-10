# Bibliothèques et polices

Copies locales, pour que le site ne dépende pas de serveurs extérieurs pour
fonctionner. Chaque fichier est la version publiée, sans modification.

| Fichier | Bibliothèque | Version | Licence | Source |
|---|---|---|---|---|
| `maplibre-gl.js`, `maplibre-gl.css` | MapLibre GL JS (carte) | 5.24.0 | BSD 3 clauses | cdnjs |
| `chart.umd.min.js` | Chart.js (graphiques) | 4.4.0 | MIT | cdnjs |
| `xlsx.full.min.js` | SheetJS (Excel) | 0.18.5 | Apache 2.0 | cdnjs |
| `jszip.min.js` | JSZip (sauvegarde ZIP) | 3.10.1 | MIT ou GPLv3 | cdnjs |
| `zxing.min.js` | ZXing (cartes d'embarquement) | 0.21.3 | Apache 2.0 | jsDelivr, @zxing/library |
| `html-to-image.js` | html-to-image (vidéo et livre du récap) | 1.11.13 | MIT | jsDelivr |
| `mp4-muxer.js` | mp4-muxer (vidéo du récap) | 5.2.2 | MIT | jsDelivr |
| `jspdf.umd.min.js` | jsPDF (livre du récap) | 2.5.1 | MIT | cdnjs |
| `fonts/` | Fraunces, Inter, IBM Plex Mono (alphabets latin et latin étendu) | Google Fonts, 10/12/2026 | SIL Open Font License | fonts.googleapis.com |

Pour changer de version : remplacer le fichier par la nouvelle version, lancer
`node tests/verifier.mjs`, et mettre à jour ce tableau.
