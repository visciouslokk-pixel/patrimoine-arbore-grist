# Patrimoine arboré dans Grist

Pilote tactile sur données métier fictives. L’orthophoto et les parcelles sont issues de données publiques Grand Lyon. Le rattachement de la parcelle au collège dans le document sert uniquement à l’essai.

## Installation du pilote

Publier le contenu du dépôt avec GitHub Pages et ouvrir l’URL avec le paramètre `?initialiser=1` depuis un widget personnalisé dans un document Grist vide. Le widget demande l’accès complet au document pilote pour lire ses tables et enregistrer les saisies. Cliquer sur **Créer les données fictives du pilote**. L’initialisation exige que le document contienne uniquement la table par défaut vide `Table1`.

L’ouverture directe depuis GitHub Pages présente la démonstration en lecture. Les écritures s’effectuent dans Grist sous les droits du compte actif. Le bouton **Actualiser** relit les tables partagées. Les pièces jointes restent dans la colonne `Photo` de la table Grist native.

## Tables d’essai

| Table | Contenu |
|---|---|
| `PA_Sites` | Nom, adresse, commune, code GIMA d’essai et repère. |
| `PA_Parcelles` | Références cadastrales officielles conservées comme texte. |
| `PA_Sites_Parcelles` | Associations explicites entre des références Grist stables. |
| `PA_Vegetaux` | Végétaux liés au site, position et fiche de visite du végétal. |
| `PA_Passages` | Observations datées et liées au site, consultables par date décroissante. |

Le pilote conserve le format Grist `latitude,longitude` et le convertit avant affichage sur la carte. La création utilise une référence de tentative conservée dans le formulaire et vérifiée dans Grist à chaque relance. La modification exige que la révision et les valeurs des champs modifiés concordent encore, côté Grist. En cas de divergence, le formulaire reste affiché avec les valeurs actuelles des champs modifiés.

## Carte

Le dossier `zone-v1` contient l’emprise, une image de démonstration reprojetée depuis le GeoTIFF officiel et un extrait vectoriel. Les données cartographiques sont chargées à l’ouverture de la carte. **Télécharger la zone** enregistre les trois ressources ensemble dans IndexedDB, si le navigateur autorise le stockage dans l’iframe. La carte privilégie cette copie lors des réouvertures. Grist et le widget doivent rester accessibles pour la saisie.

Sources sous Licence Ouverte 2.0. Orthophoto de l’été 2023, acquise par la Métropole de Lyon et le CRAIG. Cadastre Métropole de Lyon, millésime du 1er septembre 2026.

- [Orthophoto](https://www.data.gouv.fr/datasets/orthophotographie-2023-de-la-metropole-de-lyon)
- [Parcelles cadastrales](https://www.data.gouv.fr/datasets/parcelles-cadastrales-de-la-metropole-de-lyon)
- [Site public du pilote](https://www.grandlyon.com/college/college-gilbert-dru)

Le fichier `grist-plugin-api.js` provient du [SDK de widgets Grist](https://docs.getgrist.com/grist-plugin-api.js). Sa licence est fournie dans `LICENSE-GRIST.txt`.

## Recette

### Vérifié le 9 décembre 2026 dans Grist Grand Lyon, sur ordinateur

- L’adresse publique affiche deux fiches du jeu d’essai. La référence cadastrale complète donne accès à son contour et à la fiche associée.
- L’annulation d’une pose laisse deux végétaux. L’enregistrement de la pose suivante crée une seule ligne, visible après rechargement. Une mesure à zéro est acceptée.
- Une correction de la hauteur aboutit. Dans deux onglets du même compte, la seconde correction d’une fiche ouverte avant la première est refusée et affiche la hauteur enregistrée par la première.
- Deux passages restent visibles après rechargement. Le widget indique que la carte est relue depuis IndexedDB.
- Un test de l’adaptateur avec une API simulée réconcilie une réponse perdue après création et retrouve la même ligne avec la même tentative.

### À vérifier sur la tablette et avec les profils réels

Sur tablette, ouvrir le widget connecté, rechercher l’adresse et la parcelle, puis enregistrer un végétal depuis son point sur la carte. Annuler une seconde pose et vérifier le nombre de lignes. Ajouter deux passages, modifier un végétal et comparer la fiche depuis deux comptes autorisés. Télécharger la zone, fermer Grist, rouvrir au même cadrage et vérifier le statut de lecture locale et les requêtes. En cas de stockage indisponible, la version en ligne reste accessible.

Le pilote utilise son propre modèle. Le raccordement au document métier nécessite une copie de travail, la vérification des droits et des pièces jointes, le branchement des référentiels réels et une validation des correspondances parcellaires. Pour retirer le pilote, retirer le widget de ce document d’essai.
