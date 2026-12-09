# Patrimoine arboré dans Grist

Widget Grand Lyon pour rechercher un site, une adresse ou une parcelle et consulter l’inventaire sur une carte. Tous les enregistrements métier restent dans Grist. GitHub Pages sert le code, la carte publique et les adresses de la BAN.

## Carte de la Métropole

**Télécharger la carte** enregistre dans IndexedDB, dans une seule transaction, les tuiles d’orthophoto et l’index public d’adresses. La relecture est vérifiée avant d’afficher le statut de disponibilité locale. Une interruption garde la version existante. Les fichiers cartographiques occupent 31 Mo, dont 5 170 tuiles aux zooms 10 à 16 et 168 685 points d’adresse.

La carte locale couvre le territoire de la Métropole de Lyon. Au-delà du zoom 16, les tuiles locales sont agrandies. **Vue détaillée en ligne** permet d’utiliser le flux Grand Lyon à un zoom supérieur. Les contours cadastraux et la recherche externe de secours demandent une connexion. La consultation de l’inventaire repose sur une session Grist.

- [Orthophotographie Grand Lyon, été 2023](https://www.data.gouv.fr/datasets/orthophotographie-2023-de-la-metropole-de-lyon), source à 5 cm, Licence Ouverte 2.0. Le paquet est calculé à partir du GeoTIFF officiel. Les tuiles locales les plus détaillées représentent environ 1,7 m au sol par pixel.
- [Communes de la Métropole](https://www.data.gouv.fr/datasets/communes-de-la-metropole-de-lyon-et-ses-alentours-a-partir-de-2024), Licence Ouverte 2.0.
- [Base Adresse Nationale](https://adresse.data.gouv.fr/outils/telechargements), téléchargement du 9 décembre 2026 pour le Rhône, filtré sur les communes et arrondissements métropolitains, Licence Ouverte 2.0.
- [Cadastre Grand Lyon](https://www.data.gouv.fr/datasets/parcelles-cadastrales-de-la-metropole-de-lyon) et [Géoplateforme](https://cartes.gouv.fr/aide/fr/guides-utilisateur/utiliser-les-services-de-la-geoplateforme/geocodage/).

## Raccordement à Grist

Publier le dépôt avec GitHub Pages et saisir l’URL depuis une vue personnalisée du document autorisé. Le widget utilise le SDK officiel pour lire les tables. Les données déjà présentes dans Grist sont recherchées en premier. La BAN locale puis la Géoplateforme couvrent les autres adresses. Une adresse publique ou une parcelle trouvée par recherche reste un résultat de consultation.

L’import Excel de l’inventaire Grand Lyon expose `Inventaire_Patrimoine_Arbore` et `BD_SIPI`. Le widget affiche leurs données en consultation. Le rapprochement d’un végétal avec un site exige un code GIMA unique ou une correspondance unique par nom et adresse. Les lignes sans rattachement certain restent consultables. L’export Excel n’emporte pas les formules Grist, les références natives, les fichiers joints ou les règles d’accès. Une duplication native autorisée est requise pour un raccordement qui les conserve.

Le document Grist d’essai existant utilise ses tables `PA_*`. Leur édition et leur historique sont disponibles dans ce document. L’initialisation de ce modèle se limite à un document vide explicitement configuré avec `?initialiser=1`.

## Vérification et retour

Vérifier sur la tablette la réouverture au même cadrage après le téléchargement, la recherche d’une adresse extérieure à l’inventaire, le contour d’une parcelle et l’accès à une fiche existante. La persistance dépend du navigateur et du stockage disponible dans l’iframe.

Retirer la page Terrain de la copie ou utiliser la version précédente du dépôt pour revenir à l’ancien widget. L’import Excel et les nouvelles vues sont isolés du document métier d’origine.

Le [SDK Grist](https://docs.getgrist.com/grist-plugin-api.js) et [Leaflet](https://leafletjs.com/) sont distribués avec leur licence.
