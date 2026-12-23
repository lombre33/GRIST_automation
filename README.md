# Grist Automation Builder

Widget Grist d'automatisation sans code : quand une ligne est créée, modifiée ou supprimée, des conditions sont vérifiées et des actions écrivent dans le document. Tout s'exécute dans le navigateur, sans serveur ni appel externe. Édité par Grist Factory, licence GNU GPL v3.0.

> **Pré-alpha publique.** Le widget fonctionne seul dans une vue « Personnalisé » de Grist. Essayez-le d'abord sur une copie de votre document : une action mal réglée écrit dans vos tables. Les retours sont bienvenus (onglet Issues du dépôt).

## À quoi sert ce widget

On dessine un graphe de nœuds reliés, pour la table de la vue :

- **Déclencheur** : une ligne est créée, modifiée ou supprimée ; pour une modification, on peut surveiller une colonne, ou une seule ligne repérée par une clé.
- **Condition** : une ou plusieurs vérifications (colonne, opérateur, valeur) reliées par ET ou par OU, avec une sortie « Oui » et une sortie « Sinon ». Plusieurs conditions à la suite valent un ET. Un texte ou une case à cocher se compare au texte tapé (un code `01000`, `true` ou `false` pour une case), un nombre au nombre tapé.
- **Lecture** : va chercher une cellule d'une autre table (ligne repérée par une clé) et la rend disponible sous `{nom}`, par exemple le seuil d'un service pour le comparer à un montant.
- **Transformation** : calcule une valeur (accoler deux textes, + − × ÷, majuscules, minuscules, espaces retirés) et la rend disponible sous `{nom}`.
- **Action** : ajoute une ligne, ou met à jour une ligne, dans la table de la vue ou dans une autre (la ligne est alors repérée par une colonne clé). Les valeurs acceptent `{Colonne}` et les `{nom}` des nœuds précédents.

Exemple : « quand le Statut d'un projet passe à Clos, ajouter une ligne dans Archive avec le nom du projet ».

Sur le canevas : clic droit sur le fond (ou « Ajouter ») pour un nœud ; un lien se tire de la sortie d'un nœud jusqu'à l'entrée d'un autre, et, lâché sur le fond, il ouvre le menu d'ajout : le nœud choisi s'y pose, déjà relié. La largeur d'un nœud se règle en tirant son bord droit (au clavier, Maj + flèches gauche et droite sur son titre ; double-clic sur le bord pour la largeur d'origine) ; elle est gardée avec le workflow. La molette zoome, un glisser du fond déplace la vue.

« Tester » simule le graphe sur la ligne sélectionnée dans Grist (sinon la première de la vue), sans rien écrire, et montre l'état de chaque nœud. « Activer » refuse tant que le graphe est incomplet et dit pourquoi dans le journal. Interface en français et en anglais, thèmes clair et sombre, pensée pour un panneau de 700 × 400 px.

Une **prise en main** de six écrans (de vraies captures du widget, en français et en anglais) s'ouvre d'elle-même à la première ouverture, pour une personne qui peut modifier le document ; **Réglages > Aide** la rouvre quand on veut. **Réglages > Diagnostic** donne, à copier, un résumé technique du widget pour demander de l'aide (plus bas).

## Installation et configuration dans Grist

1. Dans le document, ajoutez une vue (widget) **Personnalisé** sur la table à surveiller.
2. Choisissez « URL personnalisée » et collez l'adresse du widget : `https://lombre33.github.io/GRIST_automation/`.
3. Dans le panneau de droite de la vue, sous **Niveau d'accès**, acceptez l'**accès complet au document** (pourquoi : rubrique suivante). Tant qu'il n'est pas accordé, le widget le dit à la place du graphe et n'enregistre rien ; il se recharge seul une fois l'accès accepté.
4. À la première ouverture, le widget propose de créer sa table `Automation_Store` (voir plus bas) : acceptez pour garder le graphe et le journal dans le document.
5. Construisez le graphe (clic droit sur le fond, ou « Ajouter »), testez, puis activez. **Gardez la vue ouverte** : l'automation ne s'exécute que tant qu'un navigateur affiche cette vue, y compris si la vue du widget est réduite (vérifié dans Grist : un widget réduit continue de tourner).

Aucune colonne n'est imposée à vos tables : les listes des nœuds proposent les colonnes et les tables du document.

## Accès au document demandé : `full`

Le widget demande `requiredAccess: 'full'` (accès complet au document), parce qu'un niveau plus faible ne suffit à aucune de ces trois choses :

- **lire les tables du document**, pas seulement celle de la vue : la liste des tables et de leurs colonnes, pour les menus des nœuds ; les lignes d'une autre table pour une Lecture ou pour repérer la ligne qu'une Action met à jour ;
- **écrire dans les tables que vos Actions visent** (ajout ou mise à jour d'une ligne, `applyUserActions`), y compris une autre table que celle de la vue ;
- **tenir sa table `Automation_Store`** : la créer (une seule fois, après votre accord), y enregistrer le workflow, le journal des exécutions et le verrou qui désigne l'onglet exécutant.

Le widget ne crée, ne renomme ni ne supprime aucune autre table ou colonne, et ne supprime aucune ligne. Il n'écrit que ce que vos Actions décrivent, et seulement quand le workflow est activé.

Une personne qui n'a que la **lecture** du document voit le workflow, le déplace et le teste, sans pouvoir le modifier ni l'exécuter : c'est l'onglet d'une personne qui peut modifier le document qui l'exécute.

## Ce que le widget garde, et où

- **Dans le document Grist** : la table `Automation_Store`, une seule pour tout le widget, sous le préfixe `Automation_` de GFS (`Type` = `Workflow` : le graphe et un résumé lisible, une ligne par table de vue ; `Log` : une ligne par exécution, avec l'adresse e-mail de la personne dont le navigateur a exécuté, colonne `Author`, formule `user.Email` ; `Lock` : le verrou d'exécution) ; ses douze colonnes sont `Type`, `Table`, `Date`, `Active`, `Version`, `Summary`, `Config`, `Event`, `Row`, `Result`, `Detail` et `Author`. **Deux jeux de noms** (consigne 028 de GFS : tout en anglais) : un document créé avec la 0.15.6 ou après porte ces noms ; un document d'avant garde sa table `Automation` et ses colonnes françaises (`Actif`, `Resume`, `Evenement`, `Ligne`, `Resultat`, `Auteur`) : le widget lit les deux jeux, sans date de fin, écrit sous les noms que le document porte, ne crée jamais la table anglaise quand l'ancienne existe et ne renomme rien (quand le document porte les deux tables, il lit celle qui a des lignes, sinon la nouvelle, comme GFS). Si la table ou une colonne change de nom ou disparaît pendant que le widget est ouvert (Grist répond « introuvable »), il relit les noms et refait l'écriture une fois, sinon le journal dit « Rechargez la page » et il n'écrit plus rien. Sans la table (accord refusé, table inutilisable), le widget fonctionne mais ne garde pas le journal, et garde le graphe dans les options de la vue (`grist.setOption`) : Grist y voit alors une modification de la vue, à enregistrer par son bouton « Enregistrer », en haut de la vue. Avec la table, rien n'est écrit dans les options de la vue, et ce bouton n'apparaît pas ; un graphe que des options déjà enregistrées gardent (version 0.14.0 ou plus ancienne) se relit toujours.
- **Dans le navigateur**, dans `localStorage` : deux préférences d'affichage, la langue (`ab_lang`) et le thème (`ab_theme`), et la version de la prise en main déjà vue (`ab_tuto`), pour qu'elle ne s'ouvre d'elle-même qu'une fois. Un navigateur qui ne retient rien (stockage refusé, cadre de GFS) ne l'ouvre pas de lui-même : elle reviendrait à chaque chargement. Et, dans `sessionStorage`, le temps d'un rechargement de la page, l'identifiant de l'onglet pour le verrou (`ab_executor_<table>`) : un onglet rechargé reprend ainsi l'exécution tout de suite. Rien qui vienne du document.
- **Toujours enregistré** (règle 16 du guide des apps, consigne 031) : chaque geste qui change le workflow (poser, déplacer, élargir ou supprimer un nœud, tirer ou défaire un lien, choisir ou taper une valeur, activer ou désactiver) est écrit dans la ligne `Workflow` de la table du document, sans bouton, 300 ms après le dernier geste et 2,5 s au plus après le premier d'une frappe continue ; jamais deux écritures à la fois. Un workflow neuf existe dans le document dès son premier nœud ; une personne qui n'a rien fait ne laisse rien (la table et sa première ligne naissent à son accord). Une page qui est cachée ou quittée lance tout de suite l'écriture de ce qui attend ; mais une page que Grist rebâtit (rechargée, ou une autre page de Grist ouverte) ne l'achève pas, même en un seul message (mesuré dans un vrai Grist, SAVE-R3) : les frappes des 300 derniers ms avant la reconstruction ne sont pas gardées, tout le reste l'est. Une écriture refusée se réessaie (après 1 s, 3 s, 8 s, puis à chaque geste) et se dit par un bandeau « Non enregistré », avec la raison que Grist donne (« Blocked by table update access rules » pour une règle d'accès), tant que ce qui a été fait n'est pas dans le document. Seconde limite : sans la table du widget (question « Créer la table » refusée), le graphe est gardé dans les réglages de la vue, que Grist n'enregistre qu'à son bouton « Enregistrer » (SAVE-04, SAVE-R5), et le bandeau ne le dit pas. Le moteur du kit (`js/autosave.js`, 0.42.0) n'est pas pris : l'app garde le sien, qui fait la même chose.
- **Le diagnostic** n'est gardé nulle part : il se refait à chaque ouverture de la fenêtre (plus bas).
- **Ailleurs** : rien. Le widget n'appelle aucun service ; sa politique de sécurité (`index.html`) interdit toute requête vers un autre site que le sien, hors le script de l'API Grist (les captures de la prise en main viennent du site du widget).

## Le diagnostic, pour demander de l'aide

**Réglages > Diagnostic** ouvre une fenêtre qui donne, à copier, un résumé technique du widget en JSON, dans un bloc de code prêt à coller sur le forum ou à donner à l'assistance (format `automation-builder-diagnostic/1`, `js/diagnostic.js`). Il dit :

- **le widget** : version, langue, navigateur, si l'API de Grist est là, si GFS héberge l'app, l'accès accordé, la lecture seule ;
- **l'état** : le workflow (`present`, `empty` ou `unreadable`, et s'il a été relu de l'enregistrement), qui exécuterait (`this-tab`, `other-tab`, `alone` sans table du widget, `none`, `read-only`), la table du widget (présente, et le dernier problème que le journal a dit : `name-taken` ou `missing-columns`), les modifications pas encore écrites, le nombre de lignes de la vue ;
- **le workflow** : actif ou non, son résumé lisible (un chemin par ligne), les nœuds avec leurs réglages, les liens, et **ce qui ne va pas** : d'abord ce qui empêche d'activer (les mêmes codes que le journal, `noTrigger`, `notConnected`…), puis les tables et les colonnes que le workflow nomme et que le document n'a plus (`unknown-table`, `unknown-column`) : un déclencheur sur une colonne renommée ne se déclenche plus, sans qu'aucune erreur ne le dise ;
- **les tables que le workflow touche** (celle de la vue et celles des nœuds), avec leurs colonnes et leur type (`Text`, `Ref:Table`, `Numeric, formula`…), lus dans les tables de métadonnées de Grist (`_grist_Tables`, `_grist_Tables_column`) ; si elles ne se lisent pas, les colonnes seules ; une table de plus de 60 colonnes ne donne que celles que le workflow nomme ;
- **les 30 derniers messages du journal**, les plus récents d'abord ;
- pour un workflow que cette version ne sait pas lire : sa nature (version, nombre de nœuds, types de nœud inconnus), jamais son contenu.

Deux modes, **Anonymisé** à chaque ouverture (le choix « Complet » n'est pas retenu) :

| | Anonymisé | Complet |
|---|---|---|
| Noms de tables, de colonnes, valeurs `{nom}` des nœuds | `T1`, `C1`, `V1`… : un même nom a le même pseudonyme partout (nœuds, résumé, tables, problèmes, journal) | lisibles |
| Texte saisi dans un nœud | `<text>` ou `<number>` (`true` et `false` restent : ils changent le sens d'une comparaison) ; les `{valeurs}` gardent leur pseudonyme | lisible |
| Types de nœuds, liens, opérateurs, identifiants de nœuds, versions | lisibles | lisibles |
| Contenu d'une ligne du document | **jamais** | **jamais** |

Dans les deux modes, le diagnostic ne contient ni le contenu d'une ligne, ni l'adresse e-mail d'un auteur, ni ce que les exécutions ont écrit (les effets d'un test sont dans le journal à l'écran, pas dans le diagnostic) : une valeur que le journal cite (`Ligne introuvable dans T : C = valeur`, `Valeur non numérique : « valeur »`) n'est reprise que par sa nature, `<empty>`, `<number>` ou `<text>`. En mode anonymisé, les messages de Grist passent par les mêmes pseudonymes (un nom connu du document devient le sien, ce qui est entre guillemets n'est repris que s'il nomme quelque chose que le workflow connaît). **Relisez le texte avant de le publier** : l'anonymisation n'a pas vu ce qu'elle ne connaît pas (le navigateur, par exemple, est dit tel quel).

Le diagnostic se fait à l'ouverture de la fenêtre et n'écrit rien : ni dans le document, ni dans le journal, ni dans le navigateur ; il ne part nulle part, c'est la personne qui le copie (`Copier`, ou le texte sélectionné à la main si le navigateur refuse la copie). Il se fait aussi hors de Grist et en lecture seule.

## Dépendances

Aucune à installer : HTML, CSS et JavaScript, sans framework, sans bibliothèque ni étape de construction.

- **`grist-plugin-api.js`**, le script de l'API des widgets, est chargé depuis `docs.getgrist.com` : c'est l'adresse validée par la DINUM pour Grist.Gouv, et le widget, publié sur GitHub Pages, ne peut pas le prendre en relatif (GitHub Pages ne le sert pas). Ce script s'évalue par `eval()`, d'où le seul assouplissement de la politique de sécurité, `'unsafe-eval'` ; le code du widget n'utilise pas `eval` (test HYG-01).
- **Le kit commun des apps Grist Factory** (`lombre33/grist-factory-kit`), en sous-module `kit/` (version 0.52.0, commit `1eb83c1`) : la page en charge la feuille des composants communs (`kit/css/composants.css` : bouton `.gf-btn`, rendu grisé `.gf-greyed`, écran vide `.gf-empty`, titre de section, règle 18 du guide des apps, consigne 035), seule dans Grist comme dans Grist Factory Suite ; le lien avec GFS (plus bas) et le grisé (`kit/js/grey.js`) passent par `js/gfs.js`, un module à part. Si le kit manque, la page s'ouvre quand même : sans le style commun de ses boutons ni la raison redite au clic sur un bouton grisé. Cloner avec `git clone --recursive`, ou, après un clone simple, `git submodule update --init`. GitHub Pages publie le sous-module avec le site.

## Fonctionnement et limites de la pré-alpha

- **L'automation tourne dans un navigateur.** Si aucune vue du widget n'est ouverte (une vue réduite compte comme ouverte), rien ne s'exécute, et les modifications faites entre-temps ne sont pas rattrapées à la réouverture.
- **Un seul onglet exécute** les workflows d'une table, même si le document est ouvert dans plusieurs onglets ou chez plusieurs personnes : un verrou dans la table du widget, renouvelé toutes les 6 secondes. Si l'onglet exécutant disparaît sans libérer le verrou (fermeture brutale, panne), un autre prend le relais au bout de 20 secondes ; les modifications faites pendant ce relais ne sont exécutées par personne. Un onglet simplement rechargé reprend tout de suite.
- **Pas de boucle** : les écritures du widget ne redéclenchent pas le workflow, et une ligne qui déclencherait trop d'exécutions rapprochées est arrêtée, avec la raison dans le journal.
- **Le déclencheur voit les lignes de la vue** : un filtre de la vue peut faire paraître une ligne créée ou supprimée quand elle entre ou sort du filtre. Un workflow actif réagit à toute ligne que la vue reçoit, d'où qu'elle vienne (formulaire public, autre personne, API), avec les droits de la personne dont l'onglet exécute ; la valeur d'une ligne n'est jamais lue comme du code (`SECURITY.md`).
- **Les colonnes sont lues table entière** (`fetchTable`) : sur de très grandes tables, l'ouverture et les Lectures sont plus lentes.
- **Un contenu que cette version ne sait pas lire** (graphe d'une version plus récente, contenu abîmé) n'est jamais écrasé : le widget l'affiche comme « Workflow conservé tel quel » et n'exécute rien à sa place. Une table du widget sans les colonnes attendues, ou dont le nom (`Automation_Store`) est déjà pris à la casse près, n'est pas utilisée : le journal dit pourquoi.
- **Navigateurs** : testé sous Chromium, avec une API Grist simulée et dans un vrai Grist (`docs/TESTS_GRIST_REEL.md` liste les essais à refaire à la main).

## Dans Grist Factory Suite (GFS)

Quand GFS ouvre l'app dans l'un de ses cadres (`?gfs=<n>` dans l'adresse), l'app parle à GFS par le lien du kit commun et en prend huit choses ; seule, dans Grist, rien de cela ne joue.

- **La barre de GFS** se pose par-dessus le cadre, au bord que la personne choisit. L'app laisse libre la zone que GFS donne (`js/keep-clear.js`) : la barre d'outils se partage autour d'elle quand la barre est en haut ; le journal, le menu d'ajout, les listes et les bulles qui la recouvriraient s'en écartent du juste nécessaire ; une fenêtre se place dans le reste du cadre ; le graphe d'un modèle qui s'ouvre se cadre dans le canevas privé de ce que la barre en recouvre.
- **L'ambiance** que la personne a choisie dans GFS : le kit pose les jetons de couleur et de forme sur `<html>` (`js/gfs.js`), les feuilles de `css/` les lisent, jamais une couleur écrite en dur. Le rouge de l'échec et l'ambre de l'avertissement restent ceux de l'app (HYG-17). Le **mode** affiché, clair ou sombre, est celui que la personne a choisi dans Réglages › Thème ; sans choix (« Système »), c'est celui de Grist (`data-grist-appearance` sur `<html>`, que le script d'API de Grist pose et tient à jour), puis, à défaut, celui du système (`js/theme.js`, consigne 030 ; seule dans Grist, c'est le même ordre) : un seul mode dans le panneau, même quand Grist et le navigateur n'ont pas le même.
- **La fermeture** : avant de détruire le cadre de l'app (la personne ouvre une autre app, un autre fichier, un import, un lien), GFS lui demande si elle peut partir (`fermer`) et ne le détruit qu'après son oui (`js/closing.js`). Ce qui peut attendre, c'est le graphe modifié (écrit 300 ms après la dernière modification, et 2,5 s au plus après la première quand la frappe est continue) et les écritures en cours dans le document, celles d'un workflow actif comprises : l'app les enregistre, les laisse finir, rend le verrou d'exécution à l'onglet suivant, puis répond oui sans question. Elle ne pose sa question (« Enregistrer, Abandonner, Annuler ») que si l'écriture échoue ; Annuler et Échap la gardent ouverte. En lecture seule, ou quand rien n'attend, le oui est immédiat. Un workflow actif n'empêche pas de partir : il passe la main à un autre onglet.
- **Tu restes** : si la personne revient avant que GFS ait remplacé le cadre (retour à l'explorateur, ou « Fermer quand même » puis retour), GFS le dit à l'app (`rester`, consigne 016) : elle reprend ce que `fermer` avait arrêté, c'est-à-dire le battement et le verrou d'exécution par l'élection habituelle, et ses lignes reçues sont de nouveau traitées (celles venues pendant la pause ne sont pas rejouées). La reprise passe derrière la fermeture qui finit encore, y compris le verrou qui se rend, se joue sans danger deux fois ou sans rien à reprendre, et répond `{ repris: false }` quand un autre onglet tient le travail ou en lecture seule. GFS ne montre rien à la personne.
- **Un modèle de départ** (consigne 021) : « Nouveau > Depuis un modèle » de GFS ouvre l'app avec l'identifiant de l'un des cinq modèles de `modeles/`, au démarrage de l'app (l'ouverture que porte son contexte) ou, l'app étant déjà ouverte, par `ouvrir` (`js/model-opening.js`). L'éditeur montre le graphe du modèle (`js/models.js`), cadré dans la fenêtre et hors de la zone que la barre de GFS recouvre, **sans rien enregistrer** : ni GFS ni l'app n'écrivent avant le premier changement de la personne, que le bandeau au-dessus de l'éditeur lui dit. Si la table porte déjà un workflow, actif ou non, l'app demande avant de le remplacer, dans une fenêtre à elle (jamais `confirm()`) ; refuser rend `{ ouvert: false }` et ne change rien. Un identifiant ou un type que l'app ne connaît pas, un workflow que cette version ne sait pas lire et la lecture seule rendent aussi `{ ouvert: false }`, avec une fenêtre qui dit pourquoi : jamais un éditeur vide à la place d'un modèle. La table du widget se demande comme toujours, avant le modèle ; refusée, l'éditeur reste utilisable avec le modèle, dont le premier changement va dans les réglages de la vue.
- **Les appels bloqués** (consigne 024, règle S8 du guide des apps) : le kit écoute `securitypolicyviolation` sur la page (`import '../kit/js/violations-start.js'`, en tête de `js/gfs.js`) et dit à GFS, sans réponse attendue, quand la politique de sécurité de la page bloque un appel : la directive, **le nom d'hôte seul** de ce qui a été demandé (jamais le chemin, les paramètres ni le fragment) et qui l'a demandé ; GFS l'affiche dans « Réglages › Dépendances › Sécurité » et prévient la personne. Cela **informe, cela ne protège pas** : la protection est la politique de `index.html`, que le navigateur applique. Une limite, mesurée (test `E2E-102`) : les scripts classiques de la page (celui de l'API de Grist, ceux de `js/`) s'évaluent avant le module qui démarre le relais ; un appel qu'ils feraient en se chargeant est bloqué, mais pas relayé.

- **La marque blanche** (consigne 033) : `marque=0` dans l'adresse de la page (seule : `…/index.html?marque=0` ; sous GFS : à la fin de l'adresse du widget de GFS, que GFS donne au cadre ; jamais un message de GFS). Le kit (`Marque.start()`, appelé au démarrage par `js/gfs.js`) pose `data-marque="blanche"` sur `<html>` ; Réglages › Crédits ne disent alors ni l'auteur ni le site, et rien ne les remplace : la licence « GNU GPL v3.0 », la version et le titre de la section restent. L'app n'a ni logo, ni élément à retirer de sa page, ni suffixe de titre, et ne signe aucun fichier de la marque. Sans le paramètre, rien ne change, mot pour mot (E2E-118).
- **Le nom de la suite** (consigne 033) : aucun texte n'écrit « GFS » ni « Grist Factory Suite » (I18N-09) mais `{nom.suite}` ou `{nom.gfs}` ; le kit met le nom (`Noms.fill`, branché par `js/gfs.js` dans `js/i18n.js`, `useNames`) : « Grist Factory Suite », ou « Explorateur+ » (« Explorer+ » en anglais) avec `?marque=0`. Les identifiants (`GFS_*`, `gfs=`, `gfs.json`) ne changent jamais.

La langue de GFS n'est pas encore suivie : les boutons FR et EN des Réglages restent actifs.

Dans l'autre sens, GFS prend de l'app sa **vitrine** (consigne 018) : le dossier `vitrine/` (`vitrine.json`, une description et trois légendes en français et en anglais, et trois captures WebP de 960 × 600 px) sert à la carte et à la fiche de l'app dans GFS, qui copie les captures chez lui ; l'app ne les charge jamais. Les captures sont prises dans un vrai Grist, en français et en thème clair, sur un document d'exemple sans nom de personne, et sont à refaire quand l'interface qu'elles montrent change (`tests/vitrine.test.js` garde les limites de GFS : 280 caractères, 60 caractères, 60 Ko).

GFS propose aussi les **modèles d'automatisme** de « Nouveau > Depuis un modèle » (consignes 020 et 021) : le dossier `modeles/` (`modeles.json`, cinq modèles avec nom, description et étiquettes en français et en anglais, et une vignette WebP de 240 × 320 px par modèle) est le catalogue que GFS copie chez lui, sous le type « automatisme » qu'il donne à nos entrées. L'app ne lit jamais ce dossier (sa politique de sécurité ne laisse passer aucune requête) : les cinq graphes sont dans `js/models.js`, que `tests/modeles.test.js` compare au catalogue (mêmes `id`, mêmes noms) et aux recettes. Un modèle est un graphe de départ sans table, colonne ni valeur choisies, que l'éditeur ouvre sans l'enregistrer (plus haut) ; la personne le complète, et l'activation est refusée (le journal dit ce qui manque, nœud par nœud) tant qu'une colonne de la condition, de l'action ou de la lecture, ou une valeur de la transformation, manque. Les cinq recettes (`tests/fakes/modeles.js` : le graphe rempli d'un document d'exemple) sont jouées dans le moteur par `tests/modeles.test.js`, qui garde aussi les limites de GFS (60 et 140 caractères, 240 × 320, 12 Ko), et ont été jouées pour de vrai dans un vrai Grist, qui a aussi servi aux vignettes (nœuds posés en escalier pour tenir dans le format en hauteur) ; à refaire quand l'interface qu'elles montrent change.

## Organisation du code

| Fichier | Rôle |
|---|---|
| `js/nodes.js` | types de nœuds (champs, broches) |
| `js/graph.js` | modèle du graphe : liens, validation, lecture, résumé (sans DOM) |
| `js/engine.js` | moteur : détection des événements, parcours du graphe, test à blanc (sans DOM ni Grist) |
| `js/store.js` | table `Automation_Store` (ou `Automation`, dans un document d'avant la 0.15.6) : workflow, journal, verrou ; les deux jeux de noms |
| `js/executor.js`, `js/echo.js` | un seul onglet exécutant ; les écritures du widget ne le redéclenchent pas |
| `js/canvas.js`, `js/canvas-fields.js` | canevas nodal (déplacement, zoom, nœuds, liens) et champs des nœuds |
| `js/main.js` | branchement sur l'API Grist : accès, lecture seule, sauvegarde, exécution, ce que lit le diagnostic |
| `js/i18n.js`, `js/i18n-texts.js`, `js/theme.js` | langue et textes fr/en, thèmes |
| `js/modal.js`, `js/search-select.js` | fenêtres et listes avec recherche |
| `js/greyed.js` | le seul rendu grisé de l'app (règle 18) : `Greyed.set(bouton, raison)` donne `aria-disabled`, la classe `.gf-greyed`, la raison en infobulle et redite au clic dans une fenêtre (le `Grey` du kit, branché par `js/gfs.js`) ; les champs gardent `disabled` avec la même classe |
| `js/diagnostic.js`, `js/diagnostic-window.js` | diagnostic : le texte JSON à copier, anonymisé ou complet (sans DOM ni Grist) ; la fenêtre de Réglages > Diagnostic |
| `js/tutorial.js`, `img/tuto/` | prise en main : six écrans, leurs captures fr et en |
| `js/gfs.js`, `js/keep-clear.js`, `kit/` | lien avec GFS : le relais des appels bloqués et l'ambiance (par le kit), la zone de la barre à laisser libre et le branchement de `fermer`, de `rester` et de `ouvrir` |
| `js/closing.js` | réponses à `fermer` et à `rester` : enregistrer ce qui attend, laisser finir les écritures, rendre le verrou, ne poser la question que si l'écriture échoue ; puis reprendre le verrou et le battement si GFS dit « tu restes », les deux appels l'un derrière l'autre (sans DOM ni Grist) |
| `js/models.js`, `js/model-opening.js` | les cinq modèles de départ (graphes, noms ; sans DOM) et l'ouverture que GFS en demande : un modèle non enregistré, la question avant de remplacer un workflow, `{ ouvert: false }` pour tout le reste (sans DOM ni Grist) |
| `css/` | jetons de la charte, styles, canevas, fenêtres, prise en main |
| `vitrine/` | description, légendes et trois captures de l'app pour la carte et la fiche de GFS (lues par GFS, jamais par l'app) |
| `modeles/` | catalogue des modèles d'automatisme et une vignette par modèle, pour « Depuis un modèle » de GFS (lus par GFS, jamais par l'app) |

Périmètre : `docs/CDC_Widget_Grist_Automation_Builder.md`. Règles d'interface et de développement : `docs/REGLES_UI_UX_ET_DEV.md`. Sécurité : `SECURITY.md`.

## Tests

```
npm test            # unitaires et vérifications statiques, sans dépendance (Node)
npm run test:e2e    # scénarios dans Chromium avec une API Grist simulée, dont l'app dans un faux GFS (tests/e2e/gfs-host.html)
npm run tutorial:shots   # refait les captures de la prise en main (img/tuto/), à relire avant de pousser
```

`test:e2e` et `tutorial:shots` demandent Playwright, installé hors du dépôt (variable `PLAYWRIGHT_PATH` si besoin) ; ce qu'ils partagent (le site servi, l'API simulée, les gestes sur le canevas) est dans `tests/e2e/harness.mjs`. Les captures sont à refaire quand l'interface qu'elles montrent change. `E2E_ONLY='E2E-4[5-9]'` n'en joue qu'une partie ; `E2E_SHOTS=<dossier>` range des captures d'écran des scénarios dans GFS ; `E2E_TIMEOUT=<millisecondes>` borne le temps d'un scénario (90 s par défaut) : au-delà, il échoue avec un message au lieu de laisser tout l'essai suspendu. Les tests qui lisent le kit (HYG-14 à 17, E2E-36 à 44, E2E-63 à 69) demandent le sous-module récupéré. Plan des tests : `docs/PLAN_TESTS.md` ; essais dans un vrai Grist : `docs/TESTS_GRIST_REEL.md`.

## Licence

GNU GPL v3.0 (`LICENSE`). Grist Factory, [grist-factory.fr](https://grist-factory.fr).
