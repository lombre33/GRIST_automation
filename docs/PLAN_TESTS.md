# Plan de tests — Widget Grist "Automation Builder"

Document vivant. Chaque test a un identifiant stable (`MODULE-nn`) pour pouvoir lancer soit la batterie complète (grosse feature), soit uniquement un module (micro-changement).

## 1. Principes

- **Logique pure séparée de Grist.** Le moteur (diff, conditions, transformations, actions, garde-fous) vit dans des modules sans accès au DOM ni à `grist.*`, testables sous Node sans navigateur. L'interface et la Plugin API ne sont que de fines couches autour.
- **Zéro dépendance de test** : runner natif `node:test` + `node:assert` (cohérent avec la contrainte d'audit DINUM).
- **Simulateur de Grist** (`tests/fakes/fakeGrist.js`) : implémente `onRecords`, `docApi.fetchTable`, `applyUserActions`, l'email utilisateur, avec injection d'erreurs et de latence. Il permet de tester les scénarios multi-utilisateurs sans vrai Grist.
- **Deux niveaux** : unitaires (Node, rapides, à chaque modification) et intégration (document Grist réel, voir `docs/GRIST_TEST_DOC.md`, avant livraison d'une feature).
- **Règle d'exhaustivité** : toute règle du CDC doit être couverte par au moins un test ; toute anomalie corrigée ajoute un test de non-régression.

## 2. Lancer les tests

| Besoin | Commande (cible) |
|---|---|
| Tout | `npm test` |
| Un module | `npm test -- --test-name-pattern="^DIFF-"` |
| Un test | `npm test -- --test-name-pattern="^DIFF-03"` |
| Intégration | `npm run test:integration` (nécessite le Grist de test) |

## 3. Périmètre des tests unitaires

### DIFF — Détection des événements (création / modification / suppression)
- DIFF-01 première réception des lignes : initialise le cache, aucun événement émis.
- DIFF-02 ligne ajoutée : événement `create`.
- DIFF-03 valeur modifiée : événement `update` avec anciennes et nouvelles valeurs.
- DIFF-04 ligne disparue : événement `delete` avec `rowId` seul (pas de contenu, limite CDC §4.2).
- DIFF-05 plusieurs changements dans un même lot : un événement par ligne, ordre stable.
- DIFF-06 lot identique : aucun événement.
- DIFF-07 ligne masquée par un filtre de vue : ne doit pas produire de `delete` (comparaison avec la table complète).
- DIFF-08 colonne ajoutée ou supprimée dans la table : pas de faux `update` en masse.
- DIFF-09 types variés (nombre, texte, booléen, date, liste, référence, vide) : égalité correcte.
- DIFF-10 volumétrie (10 000 lignes) : temps de diff mesuré, sans régression.

### TRG — Déclencheurs
- TRG-01 action Création / Modification / Suppression : filtrage correct.
- TRG-02 cible « nouvelle ligne » vs « ligne spécifique par clé/valeur ».
- TRG-03 cible spécifique ignorée (et refusée à la validation) pour une Création.
- TRG-04 clé absente ou en doublon : erreur claire.
- TRG-05 plusieurs workflows sur le même événement : tous évalués, dans l'ordre de définition.
- TRG-06 workflow inactif : jamais exécuté.

### COND — Conditions
- COND-01 opérateurs de comparaison (=, ≠, <, >, contient, vide, non vide) sur chaque type.
- COND-02 AND / OR, imbrication, groupes.
- COND-03 lecture cross-table (lookup) : valeur trouvée, absente, multiple.
- COND-04 colonne ou table inexistante : erreur explicite, workflow arrêté.
- COND-05 comparaison de types incompatibles : comportement défini et testé (pas de coercition silencieuse).
- COND-06 absence de `eval` / `Function` : l'évaluation passe par des opérateurs nommés (test de lecture statique du code).

### TRF — Transformations
- TRF-01 concaténation (avec valeurs vides, nombres, dates).
- TRF-02 calcul simple (+ − × ÷), division par zéro, flottants, arrondi.
- TRF-03 formatage (majuscules, trim, dates).
- TRF-04 chaînage de plusieurs transformations.
- TRF-05 entrée manquante : erreur explicite.
- TRF-06 aucune exécution de code arbitraire depuis la configuration.

### ACT — Actions
- ACT-01 AddRecord table courante / autre table.
- ACT-02 UpdateRecord table courante / autre table (ligne ciblée par clé).
- ACT-03 ligne ciblée introuvable : erreur, arrêt.
- ACT-04 colonne cible invalide ou type incompatible : erreur remontée sans écriture partielle.
- ACT-05 plusieurs actions : ordre respecté, arrêt à la première erreur.
- ACT-06 droits Grist insuffisants (refus de l'API) : erreur journalisée, pas de relance en boucle.
- ACT-07 écritures regroupées en un seul `applyUserActions` quand c'est possible.

### GRD — Garde-fous
- GRD-01 les écritures du widget sont marquées et ne retriggent pas leur propre workflow.
- GRD-02 limite de tours en chaîne (seuil configurable) : au-delà, arrêt et log d'erreur.
- GRD-03 boucle A→B→A entre deux workflows détectée.
- GRD-04 erreur d'exécution : le workflow s'arrête, les suivants indépendants continuent.
- GRD-05 indicateur « onglet ouvert requis » présent quand au moins un workflow est actif.

### MUL — Multi-utilisateurs (voir CDC et risque 1)
- MUL-01 deux instances voient le même changement : une seule exécute (mécanisme de verrou ou d'élection à définir).
- MUL-02 l'exécutant se ferme : une autre instance reprend sans doublon ni perte.
- MUL-03 deux événements simultanés sur des lignes différentes.
- MUL-04 verrou périmé (onglet planté) : expiration correcte.
- MUL-05 rejeu après reconnexion : pas d'exécution en double d'un événement déjà traité.

### DRY — Mode test (dry-run)
- DRY-01 aucune écriture réelle (le fake enregistre zéro action).
- DRY-02 le résultat liste chaque node avec son état (passé / bloqué / erreur) et les effets attendus.
- DRY-03 dry-run sur une ligne choisie, avec données réelles lues.
- DRY-04 le dry-run n'est pas compté comme exécution réelle dans l'historique, mais est identifié comme tel.

### STO — Stockage des workflows
- STO-01 sérialisation / désérialisation `JSON` natif, aller-retour sans perte.
- STO-02 champ `version` présent ; migration d'une ancienne version vers la courante.
- STO-03 `resume_humain` généré et cohérent avec la configuration.
- STO-04 JSON corrompu ou inconnu : le workflow est désactivé et signalé, le reste du widget fonctionne.
- STO-05 création automatique des tables `Automation` absente ; réutilisation si présentes.
- STO-06 tables supprimées ou colonnes modifiées à la main : détection et message clair.
- STO-07 modification simultanée du même workflow par deux utilisateurs.

### LOG — Historique et traçabilité
- LOG-01 chaque exécution écrit : horodatage, workflow, événement, résultat, auteur.
- LOG-02 email utilisateur obtenu ; comportement défini s'il est indisponible.
- LOG-03 création / modification / activation d'un workflow tracées.
- LOG-04 les logs n'embarquent pas de données sensibles au-delà de ce qui est nécessaire.
- LOG-05 volume : purge ou pagination à l'affichage.

### VAL — Validation de configuration
- VAL-01 workflow sans trigger, sans action, graphe déconnecté ou avec cycle : refusé avec message.
- VAL-02 référence à une colonne ou table qui n'existe plus.
- VAL-03 champs obligatoires de chaque type de node.

### UI — Interface (logique testable sans navigateur, le reste en manuel)
- UI-01 modèle du graphe : ajout, suppression, connexion, déconnexion de nodes.
- UI-02 export du graphe visuel vers la configuration du moteur, et inversement.
- UI-03 pas de `innerHTML` avec des données utilisateur (échappement systématique) : test de lecture statique + test d'injection `<script>` dans une valeur de cellule.
- UI-04 (manuel) parcours de création complet, toggle, dry-run, historique.
- UI-05 (manuel) popup avant fermeture selon navigateur (Chrome, Firefox, Edge).

### SEC — Sécurité et auditabilité
- SEC-01 aucun appel réseau sortant (`fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, images externes) : analyse statique du code livré.
- SEC-02 aucun `eval`, `new Function`, `setTimeout` avec chaîne.
- SEC-03 liste des dépendances tierces figée et comparée à la liste justifiée.
- SEC-04 injection (HTML, formule Grist `=...`, valeurs très longues) dans les valeurs écrites par les actions : écrite (consigne 009 de GFS), valeur seule, dans un texte, reprise par deux transformations ; un texte qui n'est pas un nombre dans une opération est une erreur lisible. `{Autre}` dans une valeur reçue n'est jamais substitué.
- SEC-05 les droits de l'utilisateur Grist sont respectés (jamais d'élévation) : à jouer dans un vrai Grist (`docs/TESTS_GRIST_REEL.md`).
- SEC-06 la valeur reçue qui repère une ligne ne choisit que la ligne : la table lue et écrite est celle du graphe, jamais une table que la valeur nomme.
- SEC-07 une condition compare, elle n'évalue pas : « contient » ne lit pas son texte comme une expression régulière.
- SEC-08 un texte qui se lit « Infinity » ou « 1e999 » reste un texte, un calcul qui sort des nombres est une erreur (JSON écrirait une cellule vide).

### CLOSE — Réponse aux appels `fermer` (consigne 010) et `rester` (consigne 016) de GFS
- CLOSE-01 rien n'attend : oui tout de suite, sans question ; le verrou d'exécution est libéré.
- CLOSE-02 une écriture attend : elle est enregistrée, la réponse ne vient pas avant sa fin, sans question.
- CLOSE-03 une exécution ou une écriture dans le document en cours est attendue avant de répondre.
- CLOSE-04 l'écriture échoue : la question « Enregistrer, Abandonner, Annuler » ; Annuler (ou Échap) garde l'app, le verrou reste pris.
- CLOSE-05 Abandonner : l'app part sans réécrire, le verrou est libéré.
- CLOSE-06 Enregistrer : l'écriture est refaite, l'app part quand elle réussit ; si elle échoue encore, la question revient.
- CLOSE-07 le verrou ne retient pas l'app : sa libération échoue ou traîne, la réponse vient quand même (3 s au plus).
- CLOSE-08 des écritures qui ne s'arrêtent jamais n'attendent pas sans fin (dix tours au plus ; GFS propose lui-même « Fermer quand même » après 10 s).
- CLOSE-09 le suivi des promesses en cours (`Closing.tracker`) : rien quand tout est fini, une attente tant que l'une dure, un échec compte comme fini.
- CLOSE-10 la réponse donnée à GFS : seul « vrai » ferme, une erreur part chez GFS (qui demande à la personne), sans gestionnaire l'app peut partir.
- CLOSE-11 « tu restes » (`rester`) : l'app reprend et ne répond vrai que si elle a repris (faux, rien, nul, « oui », 1 : jamais une reprise).
- CLOSE-12 « tu restes » pendant que la fermeture finit encore (l'écriture dure) : la reprise attend la fin de la fermeture, qui rend le verrou, puis reprend : rendu avant d'être repris, jamais l'inverse.
- CLOSE-13 deux « tu restes » à la fois : une seule reprise ; l'un après l'autre : deux, sans danger.
- CLOSE-14 deux `fermer` à la fois (la personne a redemandé) : une seule fermeture, donc une seule question, et la même réponse ; une fermeture finie ne se partage plus.
- CLOSE-15 fermer, rester, fermer à la suite : chacun passe derrière le précédent, dans l'ordre où GFS les envoie (et rester, fermer, rester de même).
- CLOSE-16 une reprise qui ne finit pas répond faux au bout du délai sans retenir la fermeture d'après ; une reprise qui échoue part en erreur sans la bloquer non plus.
- CLOSE-17 la réponse à `rester` : seul « vrai » est repris, une erreur part chez GFS, sans gestionnaire il n'y a rien à reprendre.
- CLOSE-18 « tu restes » pendant que le verrou se rend encore (la réponse n'a attendu que 3 s) : la reprise attend qu'il soit rendu ; un verrou que Grist ne rend jamais ne la retient pas.
- (E2E-63 à 69 et 78 à 83, dans un faux GFS : le tableau ci-dessous ; le vrai GFS : `docs/TESTS_GRIST_REEL.md`, LIEN-12 à LIEN-22, et le labo de GFS pour la 016, joué le 2026-11-11.)

### DIAG — Diagnostic pour demander de l'aide (0.15.2, `js/diagnostic.js`)
- DIAG-01 un bloc de code JSON prêt à coller : format, mode (anonymisé sans autre précision), date, widget, état, workflow, tables, journal.
- DIAG-02 anonymisé : aucun nom de table ou de colonne, aucune valeur saisie, aucun contenu de ligne, dans le workflow, le résumé, les tables et le journal (les messages sont ceux que le vrai moteur produit, avec le contenu de la ligne dans l'erreur).
- DIAG-03 un même nom a le même pseudonyme partout (T1, C1, V1…), dans l'ordre du document ; une valeur de nœud n'est pas prise pour une colonne.
- DIAG-04 complet : noms et textes saisis lisibles, jamais le contenu d'une ligne.
- DIAG-05 types des colonnes : référence (pseudonyme de la table visée), formule, fuseau d'une date (complet seulement).
- DIAG-06 ce qui ne va pas : problèmes d'activation, table ou colonne que le document n'a plus, sans doublon.
- DIAG-07 tables illisibles : `null`, sans accuser le workflow ; type que Grist n'a pas donné : `null`.
- DIAG-08 table très large : seules les colonnes que le workflow nomme, et le nombre des autres.
- DIAG-09 journal : 30 lignes, les plus récentes d'abord, dates illisibles écartées, 400 caractères au plus.
- DIAG-10 messages de Grist : guillemets « », " " et ' ', apostrophes du français qui n'en sont pas, nom d'un nœud conservé.
- DIAG-11 contenu illisible : sa nature (JSON ou non, version, types de nœud inconnus), jamais ses mots.
- DIAG-12 clôture du bloc plus longue que toute suite d'accents graves ; le JSON se relit à l'identique.
- DIAG-13 rien n'est modifié dans ce que le module lit, même texte deux fois, très peu d'entrée suffit.
- DIAG-14 une partie impossible (graphe en boucle, nœud abîmé) se dit `not-built` ou `null` sans arrêter le reste.
- DIAG-15 champ inconnu d'une version plus récente : masqué, ni recopié ni perdu.
- DIAG-16 lecture statique : le module ne lit ni Grist ni la page, ni rien du contenu d'une ligne.
- DIAG-17 mise en page : ce qui tient sur une ligne y reste, toute structure se relit à l'identique.
- (E2E-70 à 77, 84, 85 et STORE-13 : le tableau ci-dessous ; dans un vrai Grist : `docs/TESTS_GRIST_REEL.md`, DIAG-R1 à DIAG-R10.)

### Tests déjà écrits (état au 2026-10-12)

| Groupe | Contenu | Où |
|---|---|---|
| MODELE-01 à 10 | modèles d'automatisme de GFS (consigne 020) : `modeles/` ne tient que `modeles.json` (cinq modèles, ids figés, dans l'ordre) et leurs vignettes ; une entrée n'a que les champs de l'app (jamais `type`, que GFS fixe) ; nom (60), description (140) et étiquettes (60) dans les deux langues, d'une ligne ; aucune promesse de sécurité (règle 13) ; vignettes WebP de 240 × 320 et de 12 Ko au plus ; chaque recette (`tests/fakes/modeles.js`) couvre les cinq sortes de nœuds, se relit sans rien d'incomplet, fait dans le moteur ce que dit son nom (et rien avec un autre événement), et, vidée de ses choix comme un modèle l'ouvrira, ne garde aucun nom du document d'exemple, est refusée à l'activation (colonne ou valeur manquante) et n'écrit rien si le moteur la reçoit de force | `tests/modeles.test.js` |
| MODELE-11, 12 | les modèles tels que l'app les ouvre (consigne 021) : `js/models.js` porte les cinq mêmes `id`, dans le même ordre, et les noms du catalogue en français et en anglais (le widget ne peut pas lire son catalogue : sa politique de sécurité n'autorise aucune requête) ; le graphe de chaque modèle est la recette vidée de ses choix, relu par l'éditeur ; chaque appel en rend une copie neuve | `tests/modeles.test.js` |
| OPEN-01 à 09 | l'ouverture d'un modèle demandée par GFS (consigne 021, 0.15.4, `js/model-opening.js`) : ce que l'ouverture demande (rien pour ce qui n'est pas un modèle de départ, le modèle du catalogue, ou rien pour un identifiant inconnu, un autre type, un modèle sans identifiant) ; la personne en est avertie et rien n'est ouvert, jamais un éditeur vide à la place ; rien à remplacer : le modèle s'ouvre sans question ; un workflow déjà là, actif ou non : la question, oui ouvre, non (Annuler, Échap, une réponse qui n'en est pas une) n'ouvre rien ni n'écrit rien ; un workflow illisible ou la lecture seule : la raison est dite, rien n'est demandé ; l'éditeur n'est regardé qu'une fois le démarrage fini ; deux ouvertures qui se suivent passent l'une après l'autre ; une erreur de la page ne bloque pas la suivante ; sans la page installée, tout est faux | `tests/model-opening.test.js` |
| E2E-86 à 99 | l'app dans un faux GFS (cadre isolé) à qui GFS demande un modèle (consigne 021) : au démarrage (l'ouverture du contexte) et par `ouvrir`, le graphe entier s'affiche, relié, tenant dans 700 × 400, sans choix, sans question ni écriture, le bandeau le dit, et le premier changement l'enregistre ; un autre modèle remplace le premier sans question tant que rien n'y a changé ; un identifiant inconnu, un autre type, un modèle sans identifiant : `{ ouvert: false }`, une fenêtre le dit, l'éditeur reste vide ; la table a déjà un workflow (actif ou non) : la question avant de le remplacer, Échap ou « Garder le workflow » répond `{ ouvert: false }` sans rien changer, « Remplacer » ouvre le modèle et arrête l'exécution dans cet onglet (le verrou est rendu), le document ne change qu'au premier geste ; le workflow est dans les réglages de la vue (table refusée), ou ces réglages arrivent après la fin du démarrage : le modèle les attend ; sans la table du widget, sa question vient d'abord ; lecture seule et workflow illisible : `{ ouvert: false }` et la raison dite, jamais écrasé ; anglais ; un modèle intact ne retient pas l'app (`fermer` : oui tout de suite, rien écrit) ; une modification qui attend son enregistrement est écrite avant que le modèle la remplace | `tests/e2e/smoke.mjs` |
| E2E-100 | la barre de GFS aux quatre bords (zones mesurées à 700 × 400) : le modèle qui s'ouvre est cadré hors de la zone, aucun nœud dessous, tout le graphe dans le canevas (le bandeau « modèle ouvert » a déjà pris sa hauteur) | `tests/e2e/smoke.mjs` |
| E2E-101 à 104 | le relais des appels bloqués (consigne 024, règle S8, kit 0.25.0 ; 0.15.5) dans un faux GFS et seule : un `fetch`, une image et un script que la politique bloque arrivent à GFS avec leur hôte seul (directive, hôte, qui l'a demandé, un compte), jamais le chemin, les paramètres ni le fragment, et la même violation ne repart pas (E2E-101) ; limite mesurée : un appel bloqué pendant le chargement des scripts classiques, avant le module qui démarre le relais, est bloqué par la politique mais pas relayé (E2E-102 : si le kit change cela, le test échoue et la ligne S8 de `GFS-ETAT.md` est à relire) ; seule dans Grist, aucune écoute (E2E-103) ; sous GFS, une seule (E2E-104) | `tests/e2e/smoke.mjs` |
| E2E-112 à 117 | consigne 030 de GFS dans Chromium (0.15.7) : le navigateur en clair et Grist en sombre, l'app en « Système » est sombre (les contrôles natifs aussi), et l'inverse ; un choix explicite passe devant Grist, se garde au rechargement, et « Système » rend la main ; Grist change de mode pendant que l'app est ouverte (l'attribut), le système qui change ne compte pas tant que Grist dit son mode, sans lui le système reprend la main ; hors de Grist (aucun attribut) le mode du navigateur ; dans un faux GFS avec l'ambiance Pop, Pop sombre puis Pop clair quand Grist change, 4,5:1 des deux côtés (E2E-45 réécrit : les contrôles natifs suivent le mode de l'app, jamais le style en ligne de Grist ; l'API simulée pose le mode de Grist clair par défaut, comme Grist) | `tests/e2e/smoke.mjs` |
| E2E-118 à 121 | consigne 033 de GFS dans Chromium (0.15.7) : sans `marque=0`, les Crédits sont ceux d'avant mot pour mot et le journal d'un modèle ouvert dit « Grist Factory Suite » ; avec `?marque=0` (seule, ou à la fin de l'adresse du cadre dans un faux GFS), Réglages › Crédits n'a ni auteur ni site, ni lien, mais la licence, la version et le titre de la section (en français et en anglais), la page n'écrit « Grist Factory » nulle part, et le journal d'un modèle ouvert dit « Explorateur+ » (« Explorer+ » en anglais) | `tests/e2e/smoke.mjs` |
| E2E-122 à 125 | consigne 031 de GFS dans Chromium (0.15.7, règle 16, toujours enregistré) : une frappe continue de 4 s s'écrit pendant la frappe, au plus ~2,5 s après la première touche, et le texte entier est dans le document ; une page cachée (`visibilitychange`) ou quittée (`pagehide`) lance l'écriture de ce qui attend sans attendre les 300 ms (le simulateur répond tout de suite ; dans un vrai Grist, une page rebâtie ne l'achève pas : SAVE-R3, `docs/TESTS_GRIST_REEL.md`) ; une écriture refusée dit « Non enregistré » (bandeau), se réessaie toute seule (1 s, 3 s), ne remplit pas le journal (le premier refus de la série seulement), et le bandeau s'en va quand elle passe ; un workflow neuf : rien n'est écrit sans geste, le premier nœud crée la ligne du document sans toucher aux réglages de la vue | `tests/e2e/smoke.mjs` |
| E2E-105 à 111 | consigne 028 de GFS dans Chromium (0.15.6) : un document neuf (la question nomme `Automation_Store`, la table naît avec les douze colonnes anglaises et la formule d'auteur, tout s'y écrit sous ces noms) ; un document d'avant (aucune question, graphe et journal relus, écritures sous les noms français, aucune table de plus ni colonne renommée) ; la table renommée pendant l'ouverture (l'écriture relit les noms et recommence une fois, sans message) ; la table disparue (« Rechargez la page » dit une fois, plus aucune écriture) ; les deux tables dans le document (celle qui a des lignes sert, la nouvelle si les deux en ont, aucune n'est créée ni renommée) ; `E2E_NAMES=legacy` rejoue tout le fichier contre un document d'avant | `tests/e2e/smoke.mjs`, `tests/e2e/grist-stub.js` |
| VITRINE-01 à 04 | vitrine de GFS (consigne 018) : `vitrine/` ne tient que `vitrine.json` et trois captures numérotées citées dans l'ordre ; description (280 caractères) et légendes (60) dans les deux langues, d'une ligne ; aucune promesse de sécurité (règle 13 du guide de GFS) ; chaque capture en WebP de 960 × 600 et de 60 Ko au plus | `tests/vitrine.test.js` |
| DIAG-01 à 17 | diagnostic (0.15.2) : forme du texte, anonymisation (aucun nom, aucune valeur saisie, aucun contenu de ligne, avec les vrais messages du moteur), pseudonymes constants, mode complet, types de colonnes, problèmes dits, tables illisibles ou très larges, journal, contenu illisible, clôture du bloc, rien de modifié, parties impossibles, champs inconnus, module qui ne lit ni Grist ni la page, mise en page | `tests/diagnostic.test.js` |
| STORE-13 | le contenu enregistré d'une table de vue, tel quel (`Store.configText`), pour dire la nature d'un contenu illisible | `tests/store.test.js` |
| E2E-70 à 77 | Réglages > Diagnostic dans Chromium : anonymisé à l'ouverture (aucun nom du document, aucune valeur de ligne, effets du test absents du texte alors qu'ils sont dans le journal à l'écran), « Complet », Copier (presse-papiers, puis copie refusée : texte sélectionné et dit), focus sur Copier puis rendu à l'ouvreur, rien d'écrit ni de journalisé ; workflow illisible (table, réglages de la vue) dit par sa nature ; types lus dans les métadonnées de Grist (référence, formule, colonne vide) et colonne disparue ; hors de Grist ; lecture seule ; petit cadre (700×400) en anglais | `tests/e2e/smoke.mjs` |
| CLOSE-01 à 18 | `fermer` de GFS (consigne 010, 0.15.1) : rien n'attend (oui tout de suite), une écriture ou une exécution en cours attendue avant le oui, l'écriture qui échoue (question, Annuler, Échap, Abandonner, Enregistrer qui réessaie), verrou rendu sans retenir l'app, attente bornée, suivi des promesses, réponse stricte ; `rester` de GFS (consigne 016, 0.15.3) : reprise stricte, derrière la fermeture qui finit et derrière le verrou qui se rend, une seule à la fois, deux `fermer` à la fois joints, ordre des appels, reprise qui traîne ou échoue | `tests/closing.test.js` |
| E2E-63 à 69, 78 à 83 | l'app dans un faux GFS (cadre isolé) à qui GFS demande `fermer`, puis `rester` (78 à 83) : rien n'attend (oui pour chaque raison, sans fenêtre), lecture seule (oui, rien d'écrit), une modification en attente (écrite avant le oui, sans question, écriture plus longue que la réponse), écriture refusée (la question, Annuler et Échap gardent l'app, Enregistrer réessaie), Abandonner, une colonne indispensable disparue puis revenue (la question dit laquelle, Enregistrer écrit), un workflow actif pendant une exécution (effet et journal écrits avant le oui, verrou rendu) ; `rester` (0.15.3) : le verrou et le battement repris et une ligne reçue de nouveau traitée (le journal ne dit pas « autre onglet » pour un verrou rendu), pendant que le verrou se rend encore (rendu puis repris, jamais l'inverse), sans rien à reprendre ou plusieurs fois (un seul battement, une seule exécution), un autre onglet qui a pris le verrou (`{ repris: false }`, rien écrit, en veille), lecture seule (`{ repris: false }`, rien écrit), workflow inactif (battement seul, aucun verrou) | `tests/e2e/smoke.mjs` |
| E2E-84, 85 | dans le cadre de GFS (consigne 017) : le courtier refuse `_grist_Tables` et `_grist_Tables_column` (le manifeste ne les déclare pas) : le diagnostic s'ouvre, dit `gfs: true`, montre les colonnes sans leur type (`null`, anonymisé et Complet), rien ne casse ; Copier par l'API du presse-papiers (le cadre a `allow="clipboard-write"`), puis par la commande du navigateur quand l'API est refusée (« Write permission denied ») | `tests/e2e/smoke.mjs` |
| DIFF, TRG, COND, ACT, DRY, SEC-02 | moteur (voir plus haut), tests listés comme « partiels » ; le moteur parcourt un graphe (conditions en série = ET) | `tests/engine.test.js` |
| SEC-04, 06 à 08, E2E-62 | une ligne reçue par un lien public est du texte non fiable (consigne 009 de GFS, 0.15.1) : écrite telle quelle, jamais évaluée ni substituée deux fois, une clé qui ne vise que la table du graphe, des comparaisons sans expression régulière, « Infinity » qui reste un texte ; dans Chromium, un texte en HTML se lit dans le journal et le test à blanc sans qu'aucune balise naisse | `tests/engine.test.js`, `tests/e2e/smoke.mjs` |
| GRAPH-01 à 10 | ajout, liens (sortie vers entrée, pas de cycle, une entrée = un lien), suppression, validation, aller-retour JSON | `tests/graph.test.js` |
| I18N-01 à 10 | clés fr/en identiques et dans le même ordre (`js/i18n-texts.js`), clés utilisées existantes, aucune clé inutilisée, pluriels, langue initiale, vocabulaire ; textes écrits en dur dans `index.html` égaux à ceux du français (depuis la 0.13.0) ; depuis la 0.15.7 (consigne 033) : aucun texte ne porte « GFS » (hors `GFS_`) ni « Grist Factory » en dur, seulement `{nom.suite}` ou `{nom.gfs}` (I18N-09), et le kit met le nom, avant les variables : « Grist Factory Suite » sans le paramètre, « Explorateur+ » (fr) et « Explorer+ » (en) avec `?marque=0` (I18N-10) | `tests/i18n.test.js` |
| THEME-01 à 03 | `js/theme.js` joué sans navigateur (page et stockage de pacotille, consigne 030) : le mode affiché est le choix de la personne, puis le mode de Grist (`data-grist-appearance`, seules `light` et `dark` comptent), puis le système, pour les 32 combinaisons ; Grist change de mode en cours de route, le système aussi, un choix explicite ne bouge pas ; `Theme.set('system')` rend la main à Grist, `Theme.mode` dit le choix et jamais le mode affiché | `tests/theme.test.js` |
| SRCH-01 à 04 | recherche par mots (ordre libre, accents, ponctuation) | `tests/search-select.test.js` |
| CTR-01 à 03 | contrastes des jetons, clair et sombre | `tests/contrast.test.js` |
| HYG-01 à 09 | aucun réseau, police, image ou style externe ; pas d'`innerHTML` ; pas d'emoji ; politique de sécurité (images du site du widget et `data:` seulement, depuis la 0.14.0 ; depuis la 0.15.5, les règles S2 à S4 du guide des apps : `object-src`, `base-uri` et `form-action` à `'none'`, aucune directive d'appel ouverte, le script de Grist par son adresse entière) ; pas de couleur en dur (le blanc d'un bouton plein compris, depuis la 0.12.0) ; pas de compte personnel ; stockage limité à la langue, au thème et à la prise en main vue (`localStorage`, `ab_tuto` depuis la 0.14.0) et à l'identifiant d'onglet du verrou (`sessionStorage`, depuis la 0.13.0), dits dans le README | `tests/hygiene.test.js` |
| HYG-18 | chaque script et feuille de l'app demandé avec `?v=<version>` (la même dans `js/version.js` et `package.json`), chaque fichier demandé existe, chaque script de `js/` est chargé | `tests/hygiene.test.js` |
| STORE-01 à 10 | table du widget du document (`Automation_Store`) : colonnes, création avec repli sans formule, graphe par table (upsert), journal, cohabitation des deux types de lignes | `tests/store.test.js` |
| LKP-01 à 06, TRG-08 à 10 | nœud Lecture (seuil, absent, doublon, colonne inconnue, table courante), valeurs `{Colonne}` et `{var}` dans les conditions, déclencheur à ligne précise | `tests/engine.test.js` |
| STORE-08, 12 | pages du journal, curseur stable | `tests/store.test.js` |
| ACT-09 à 15 | mise à jour par clé : trouvée, introuvable, doublon, type, colonne inconnue, autre table sans clé, dry-run, même table | `tests/engine.test.js` |
| TRF-01 à 06, VAL-04 à 06, DRY-05 | nœud Transformation (concaténation, calculs, formatage, chaîne, erreurs, code non exécuté), valeurs `{Colonne}` | `tests/engine.test.js` |
| COND-09 à 11, ELSE-01 à 04 | vérifications multiples (ET, OU, erreur), branche « sinon » (vrai, faux, sans lien, chaînes de conditions) | `tests/engine.test.js` |
| GRAPH-11 à 22 | vérifications non partagées, deux sorties, lien « sinon » réservé à la condition, migration v2 vers v3, lecture | `tests/graph.test.js` |
| GRD-01 à 10 (echo) | écho des écritures du widget reconnu et consommé, modification mixte, expiration, filet « trop d'exécutions » | `tests/echo.test.js` |
| MUL-01 à 09 | exécutant unique : prise, renouvellement, relais après délai, libération, prises simultanées, décalage d'horloge, un verrou par table | `tests/executor.test.js` |
| MUL-10 à 13 | identifiant d'onglet gardé le temps d'un rechargement (`Executor.tabIdentity`) : l'onglet rechargé reprend son verrou sans attendre, un onglet dupliqué n'en hérite pas, une clé par table, contenu inattendu ou stockage refusé, retour du cache de navigation | `tests/executor.test.js` |
| GFS-01 à 13 | règles 3 et 4 du guide des apps de GFS : nom de table pris à la casse près, identifiant réel relu après `AddTable`, colonnes indispensables et facultatives, colonne supprimée en cours de route, colonnes inconnues tolérées ; graphe lisible qui garde l'inconnu, contenu illisible jamais réécrit (couvrent STO-04 et STO-06) | `tests/gfs.test.js` |
| GFS-14 à 29 | consigne 028 de GFS (tout en anglais, sous le préfixe `Automation_` ; 0.15.6) : un document neuf prend `Automation_Store` et les douze colonnes anglaises avec la formule déclenchée d'`Author` ; un document d'avant (`Automation`, colonnes françaises) est lu sans écriture et écrit sous ses noms, la table anglaise n'étant jamais créée ; les deux tables dans un document (celle qui a des lignes, la nouvelle sinon) ; une colonne qui garde son nom d'avant, ou qui porte les deux noms (l'anglais fait foi) ; colonnes manquantes dites sous les noms de la table ; `automation` (casse différente) ne bloque pas la création ; une table ou une colonne « introuvable » (`KeyError`, « Table not found ») relit les noms et recommence une fois, une seconde fois dit `names-changed` et n'écrit ni ne lit plus ; un refus de Grist qui n'est pas un nom (droits, ligne absente, nom que les noms relus ne changent pas) n'est jamais refait | `tests/gfs.test.js` |
| HYG-10, 11 | règle 12 : aucun `z-index` en dur (jetons `--z-*`), un seul bleu d'accent (pas de vert de succès) | `tests/hygiene.test.js` |
| BAR-01 à 07 | barre de GFS (consigne 003) : rectangles qui se recouvrent, déplacement le plus court qui sort de la zone aux quatre bords (journal, menus), marge laissée à une fenêtre, marges d'un graphe qu'on cadre dans le canevas (la profondeur de la zone du côté de la barre, rien ailleurs ni sans barre ; consigne 021) ; zones mesurées par GFS à 700 × 400 | `tests/keep-clear.test.js` |
| HYG-20 à 22 | règles S7 et S9 du guide des apps et page `GFS-ETAT.md` (consigne 023) : `.github/dependabot.yml` suit le kit (sous-module) et chaque autre sorte de dépendance que le dépôt a (`npm` si `package.json` en liste, `github-actions` si un workflow existe), et rien de plus ; `SECURITY.md` à la racine dit où signaler une faille, en privé ; les sections « Adresses que l'app appelle » et « Sécurité » de la page se lisent comme le contrôle de GFS les lit (neuf règles, un état connu, 200 caractères au plus par ligne) et disent vrai de la politique de la page (les adresses dites sont celles que la politique ouvre aux appels) | `tests/hygiene.test.js` |
| GREY-01 à 06 | consigne 035 de GFS (le grisé commun, `js/greyed.js`) : sans le kit un bouton grisé garde `disabled`, la classe `.gf-greyed` et la raison en infobulle ; avec `Grey` du kit il passe à `aria-disabled` sans `disabled` ; la raison suit la langue (`langchange`) ; défaire rend le bouton ; un élément retiré de la page n'est plus suivi ; un clic redit la raison dans une fenêtre | `tests/greyed.test.js` |
| E2E-126 à 130 | consigne 035 de GFS dans Chromium (0.15.8, règle 18), mesurée à 700 × 400, à la souris, en clair et en sombre, en français et en anglais (quatre passes chacune) : l'écran principal n'a qu'un bleu plein (« Activer »), les boutons du kit à 26 px dans la barre et 24 px dans une ligne, aucun bouton hors du kit sauf les broches du graphe et les listes, la feuille du kit chargée, le titre de section du kit (E2E-126) ; la lecture seule : un seul rendu grisé (pointillé, opacité 1, 4,5:1 au moins, la raison en infobulle, `aria-disabled` jamais `disabled` pour un bouton), la raison redite au clic et au clavier, rien d'écrit (E2E-127) ; Réglages, Diagnostic, prise en main (dernier écran compris) et une question qui détruit : un bleu plein au plus par fenêtre, boutons de 30 px, « Fermer » et « Annuler » neutres, le rouge pour détruire (E2E-128) ; les écrans vides du kit : canevas sans nœud (son bouton ouvre le menu d'ajout), workflow conservé tel quel, accès complet à accorder, boutons grisés qui disent pourquoi (E2E-129) ; la question « Modifications non enregistrées » (E2E-130) ; E2E-118 relit aussi le lien « Site » des Crédits (`target`, `rel`) | `tests/e2e/smoke.mjs` |
| HYG-24 | consigne 035 de GFS (règle 18, composants communs) : les feuilles de l'app n'ont plus de style de bouton, de titre (`h2`, `h3`), d'écran vide ni d'onglet à elles (ni `button` seul, ni `.primary`, `.icon-only`, `.locked`, `.canvas-hint`) ; les seules règles qui nomment une classe du kit sont six (cinq mises en place, et l'état enfoncé d'un bouton à bascule) ; la feuille du kit est chargée après les jetons et avant celles de l'app ; chaque bouton de `index.html` et de `make('button', …)` est un `.gf-btn`, une broche ou un point de la prise en main ; la section « Composants communs : ce que l'app garde » de `GFS-ETAT.md` dit chaque rendu gardé | `tests/hygiene.test.js` |
| HYG-23 | consigne 037 de GFS (fenêtres et liens) : l'app n'ouvre une fenêtre ou un onglet qu'à un seul endroit, le lien « Site » des Crédits de `js/main.js` (adresse écrite par l'app, `target="_blank"`, `rel="noopener noreferrer"`, jamais écrit en marque blanche) ; ni `window.open`, ni `mailto:` ni `tel:`, ni `postMessage`, ni cadre, formulaire ou lien dans `index.html` ; la section « Fenêtres et liens » de `GFS-ETAT.md` dit l'adresse, le nouvel onglet et `noopener` | `tests/hygiene.test.js` |
| HYG-13 à 17 | règle 15 : feuilles sur des jetons définis (aucun jeton de mise en page de GFS), fond de la page `--bg` avec `--wash` ; kit en sous-module au commit cité par `js/gfs.js` ; `js/gfs.js` n'importe que six modules du kit (le lien, l'ambiance, la marque blanche, les noms, le grisé commun `grey.js`), le relais des appels bloqués (règle S8) en premier (HYG-15) ; modules du kit chargés sans réseau, `eval` ni HTML, le relais compris (HYG-16) ; liste justifiée des couleurs propres à l'app | `tests/hygiene.test.js` |
| COND-12, ACT-16 | comparaisons au texte tapé (0.15.0) : une case vaut true ou false, un texte de chiffres égale ce qui est tapé, un zéro en tête compte (01000 n'est pas 1000), dans les conditions, les colonnes clés, la Lecture et la ligne précise ; « supérieur » et « inférieur » toujours sans coercition (COND-05) ; le journal ne change pas | `tests/engine.test.js` |
| GRAPH-23 | largeur d'un nœud (`w`, 0.15.0) : bornée de 200 à 600 px, ignorée si illisible, gardée par la relecture, sans effet sur la validation | `tests/graph.test.js` |
| E2E-58 à 60 | retouches de la 0.15.0 : aucun réglage de la vue écrit quand la table `Automation` garde le graphe, même à l'activation (pas de bouton « Enregistrer » de Grist), le graphe dans les réglages sans la table (E2E-11 et 35 relisent désormais la table) ; fil lâché sur le fond (menu d'ajout sans Déclencheur, nœud relié l'entrée au bout du fil, branche « Sinon » gardée, Échap et clic ailleurs, menu entier près du bord) ; largeur des nœuds (bord tiré, liens qui suivent, bornes, Maj + flèches, double-clic, rechargement, lecture seule) | `tests/e2e/smoke.mjs` |
| TUTO-01 à 03 | prise en main (0.14.0) : version vue (`ab_tuto` : rien, un texte ou une plus ancienne la rouvre, la même ou une plus récente non), une capture WebP de 1200 × 400 par écran et par langue et aucune en trop, textes dans les deux langues et assez courts pour deux lignes | `tests/tutorial.test.js` |
| E2E-51 à 57 | prise en main (0.14.0) : ouverture d'elle-même après la question de la table, six écrans de même hauteur dans 700×400, boutons et focus, points au clavier, contrastes clair et sombre, Échap qui la retient, rechargement sans elle, Réglages > Aide par-dessus les Réglages ; jamais d'elle-même en lecture seule, sur la carte de l'accès, hors de Grist, dans le cadre de GFS (sans stockage) ni par-dessus une fenêtre ouverte pendant le démarrage ; anglais et sombre, capture qui ne vient pas | `tests/e2e/smoke.mjs` |
| E2E-45 à 50 | le widget seul dans Grist (0.13.0) : thème que Grist pose sans erreur de politique de sécurité (élément `<template id="grist-theme">`, `color-scheme` de l'app), accès complet pas encore accordé (`?access=none`), lecture seule (`?readonly=true` : rien d'écrit ni d'exécuté au bout du battement, canevas non modifiable, « Tester » gardé ; aucune question de table), onglet rechargé qui reprend tout de suite, onglet neuf qui attend l'exécutant en place | `tests/e2e/smoke.mjs` |
| E2E-36 à 44 | l'app dans un faux GFS (cadre isolé, `tests/e2e/gfs-host.html`) : seule la demande du contexte et l'annonce du relais des appels bloqués (E2E-36, depuis la 0.15.5), ambiance Pop du kit en clair et en sombre puis `null`, barre aux quatre bords à 700 × 400 (barre d'outils, journal, menu d'ajout, fenêtre des réglages, liste d'un nœud dans un canevas dézoomé), barre qui change en route, fenêtre dans un cadre de 700 × 300, kit absent | `tests/e2e/smoke.mjs` |
| E2E-27 à 35 | règles 3, 4 et 12 dans Chromium : contenu illisible (réglages de la vue, table, modification pendant le démarrage, graphe actif ailleurs) conservé et verrouillé à l'écran, nom de table pris, colonnes absentes, couleur du test à blanc, ordre des couches | `tests/e2e/smoke.mjs` |
| E2E-01 à 26 | dans Chromium avec une API Grist simulée : construction du graphe (menu d'ajout, liens au clic et au glisser), écriture, dry-run avec état des nœuds, thème et langue, fenêtres et clavier, 700×400, hors Grist, activation refusée, suppression, déplacement et zoom, sauvegarde et rechargement, accord de création des tables, refus, relecture du graphe et du journal | `tests/e2e/smoke.mjs` (`npm run test:e2e`) |

Les E2E ne remplacent pas les scénarios IT du Grist réel (`docs/GRIST_TEST_DOC.md`).

### Groupes ajoutés par les règles UI/UX et Grist.Gouv (à compléter au fil des fonctionnalités)

- **MODAL** : largeurs, trois zones, fenêtre empilée au-dessus, voile qui ne ferme rien, retour du focus.
- **A11Y** : navigation clavier complète, noms accessibles, `aria-expanded` sur les listes, contrastes mesurés sur les éléments réels.
- **CONSENT** : création des table `Automation` demandée d'abord, redemandée à chaque action en cas de refus.
- **BOOT** : fenêtres de démarrage (réseau bloqué, chargement long, erreur) en plus du cas « hors de Grist ».

## 4. Intégration (Grist réel)

Liste de scénarios manuels dans `docs/TESTS_GRIST_REEL.md`, jouée par Antoine sur son Grist et enrichie à chaque fonctionnalité (voir sa règle de maintenance). Le document de test est décrit dans `docs/GRIST_TEST_DOC.md`.

## 5. Quand lancer quoi

| Changement | Lancer |
|---|---|
| Micro-changement dans un module | le module concerné + `SEC` |
| Nouvelle feature | modules touchés + `GRD` + `MUL` + intégration |
| Avant chaque livraison / audit | tout |
| Bug corrigé | ajouter un test dans le module concerné, puis le module |
| Fonctionnalité livrée | Ajouter ses scénarios dans `docs/TESTS_GRIST_REEL.md`, et renvoyer vers les nouveaux ou modifiés dans le message de livraison |
