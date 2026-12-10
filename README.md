# Patrimoine arboré dans Grist

Widget Grand Lyon pour rechercher un site, une adresse ou une parcelle et consulter l’inventaire sur une carte. Tous les enregistrements métier restent dans Grist. GitHub Pages sert le code, la carte publique et les adresses de la BAN.

## Carte de la Métropole

**Télécharger la carte** enregistre dans IndexedDB, dans une seule transaction, les tuiles d’orthophoto et l’index public d’adresses. La relecture est vérifiée avant d’afficher le statut de disponibilité locale. Une interruption garde la version existante. Les fichiers cartographiques occupent 31 Mo, dont 5 170 tuiles aux zooms 10 à 16 et 168 685 points d’adresse.

Le détail téléchargeable ajoute 14 634 tuiles de zoom 17, soit environ 0,83 m au sol par pixel. Le premier téléchargement complet pèse 113 Mo. Les appareils qui ont déjà le fond standard téléchargent uniquement l’extension de 82 Mo. Au-delà du niveau téléchargé, le widget agrandit les tuiles disponibles et utilise la tuile parente lorsqu’une tuile manque. **Détail en ligne** charge l’orthophoto Grand Lyon jusqu’au zoom 20 en laissant le fond local en dessous. Les contours cadastraux et la recherche externe de secours demandent une connexion. La consultation de l’inventaire repose sur une session Grist.

**Importer une carte** charge aussi un paquet `.paarb` copié sur l’appareil. Le paquet contient le même fond et le même index d’adresses et utilise le même stockage local.

- [Orthophotographie Grand Lyon, été 2023](https://www.data.gouv.fr/datasets/orthophotographie-2023-de-la-metropole-de-lyon), source à 5 cm, Licence Ouverte 2.0. Le paquet est calculé à partir du GeoTIFF officiel. Les tuiles locales les plus détaillées représentent environ 1,7 m au sol par pixel.
- [Communes de la Métropole](https://www.data.gouv.fr/datasets/communes-de-la-metropole-de-lyon-et-ses-alentours-a-partir-de-2024), Licence Ouverte 2.0.
- [Base Adresse Nationale](https://adresse.data.gouv.fr/outils/telechargements), téléchargement du 9 décembre 2026 pour le Rhône, filtré sur les communes et arrondissements métropolitains, Licence Ouverte 2.0.
- [Cadastre Grand Lyon](https://www.data.gouv.fr/datasets/parcelles-cadastrales-de-la-metropole-de-lyon) et [Géoplateforme](https://cartes.gouv.fr/aide/fr/guides-utilisateur/utiliser-les-services-de-la-geoplateforme/geocodage/).

## Raccordement à Grist

Publier le dépôt avec GitHub Pages et saisir l’URL depuis une vue personnalisée du document autorisé. Le widget utilise le SDK officiel pour lire les tables. Les données déjà présentes dans Grist sont recherchées en premier. La BAN locale puis la Géoplateforme couvrent les autres adresses. Une adresse publique ou une parcelle trouvée par recherche reste un résultat de consultation.

L’import Excel de l’inventaire Grand Lyon expose `Inventaire_Patrimoine_Arbore` et `BD_SIPI`. Le rapprochement d’un végétal avec un site exige un code GIMA unique ou une correspondance unique par nom et adresse. Les lignes sans rattachement certain restent consultables. L’export Excel n’emporte pas les formules Grist, les références natives, les fichiers joints ou les règles d’accès. Une duplication native autorisée est requise pour un raccordement qui les conserve.

La liste défilante reprend le référentiel complet. La recherche avancée combine les critères de genre, cultivar, intervention, dates et autres champs de la fiche. Pour apparaître dans les résultats, un site doit posséder au moins un végétal qui satisfait les critères combinés. Une date d’intervention utilisée en filtre est la date renseignée dans l’inventaire, dont le sens opérationnel doit être confirmé.

Le document Grist d’essai existant utilise ses tables `PA_*`. Leur édition et leur historique sont disponibles dans ce document. L’initialisation de ce modèle se limite à un document vide explicitement configuré avec `?initialiser=1`.

## Contrôle des positions historiques

L’ancien widget affiche Esri World Imagery. Le nouveau utilise l’orthophoto Grand Lyon 2023, en ligne et sur l’appareil. Sur les 626 points valides exportés, la longitude et la latitude issues de la colonne XY correspondent exactement aux deux colonnes utilisées par l’ancien widget. La comparaison d’images à trois endroits donne moins de 0,1 pixel d’écart entre le fond Grand Lyon local de niveau 16 et son flux en ligne au même cadrage. Les décalages estimés entre images Esri et Grand Lyon diffèrent suivant l’emprise et le zoom. Sur les échantillons concluants, ils atteignent environ 0,5 m à Neuville, 2,5 m à Oullins et 1,7 à 3,3 m autour de la Part-Dieu. Ces mesures portent sur les images et les motifs visibles, sans relevé de terrain.

**Comparer les fonds** ouvre Esri World Imagery dans la visionneuse ArcGIS officielle, centrée sur la zone affichée. La consultation du fond Esri nécessite une connexion et transmet seulement l’emprise cartographique au service. **Revenir à Grand Lyon** récupère le cadrage exact et les repères du widget. [Visionneuse ArcGIS](https://www.arcgis.com/home/item.html?id=c03a526d94704bfb839445e80de95495)

Sur la copie, activer `positions=1` dans l’URL du widget, puis **Préparer les corrections de position**. `PA_Positions.Vegetal` référence le végétal par son identifiant de ligne Grist. Lors du premier enregistrement, `XY_origine` conserve le texte source tel qu’il apparaît dans la copie. `XY_corrigee` fournit la position affichée sur la carte et `Revision` permet de vérifier une tentative ou de détecter une modification concurrente. Le widget écrit uniquement dans `PA_Positions` pour ce parcours.

Dans la fiche du végétal, **Déplacer ce point** prépare la pose sur le fond Grand Lyon. Le repère jaune indique la proposition et le cercle bleu la position d’origine. La validation enregistre la correction pour les utilisateurs de la copie. **Annuler** ferme un déplacement en cours. Les champs sont affichés au format latitude,longitude.

## Plantation et abattage dans la copie

Avec `saisie=1` dans l’URL, **Activer la saisie terrain** ajoute trois colonnes à `Inventaire_Patrimoine_Arbore` dans la copie. `Site_terrain` référence la ligne du site dans `BD_SIPI`, `Demande_terrain` identifie une tentative d’ajout et `Date_abattage` conserve la date déclarée. Les lignes importées conservent leur rattachement historique. Chaque nouvelle saisie utilise la référence stable du site dans Grist.

Sur la fiche d’un site du référentiel, **Ajouter un végétal** prépare la pose sur la carte. La validation crée la fiche et le repère. Dans la fiche d’un arbre, **Déclarer l’abattage** retire le point de la carte et de la liste active. La fiche reste consultable dans **Végétaux abattus**. **Annuler la déclaration d’abattage** réintègre le point après validation.

## Photos

`Photos_terrain` est une colonne de pièces jointes de la copie. La formule `Signature_photos_terrain` détecte les changements simultanés de l’album. Ouvrir **Photos** sur la fiche. **Retirer la photo** enlève son lien avec la fiche. Sur l’instance Grand Lyon, **Ajouter une photo dans Grist** ouvre la cellule du végétal. Utiliser **Actualiser les photos** après le retour. Les liens **Ouvrir la photo dans Grist** donnent accès à la cellule native lorsque les miniatures ne s’affichent pas dans le widget.

Pour une reprise, le mode `reprisePhotos=1` permet de préparer une table de transit de pièces jointes. Le plan de rattachement au format JSON relie chaque fiche à des identifiants de fichiers déjà présents dans cette table. Le widget vérifie l’unicité de la correspondance par numéro SIPI, code de site, numéro du végétal et coordonnées, avant d’ajouter les liens. Désactiver le mode de reprise après contrôle des rattachements.

## Vérification et retour

Vérifier sur la tablette la réouverture au même cadrage après le téléchargement, la recherche d’une adresse extérieure à l’inventaire, le contour d’une parcelle et l’accès à une fiche existante. La persistance dépend du navigateur et du stockage disponible dans l’iframe.

Retirer la page Terrain de la copie ou utiliser la version précédente du dépôt pour revenir à l’ancien widget. L’import Excel et les nouvelles vues sont isolés du document métier d’origine.

Le [SDK Grist](https://docs.getgrist.com/grist-plugin-api.js) et [Leaflet](https://leafletjs.com/) sont distribués avec leur licence.
