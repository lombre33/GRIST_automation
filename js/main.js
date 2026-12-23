// Couche Grist du widget : branche le canevas (js/canvas.js), le graphe (js/graph.js) et le moteur (js/engine.js) sur l'API Grist.
// Le graphe est gardé dans la table du widget du document (Automation_Store, ou Automation dans un document d'avant la 0.15.6), créée avec l'accord de la personne ; sans elle (refus, table inutilisable), dans les options
// du widget (grist.setOption), que Grist garde comme une modification de la vue à enregistrer. Le graphe d'options déjà enregistrées se relit toujours.
// Ce que Grist accorde se lit dans l'adresse du cadre : sans l'accès complet, le widget le dit et attend (Grist recharge le cadre quand il est accordé) ;
// en lecture seule, le workflow se voit et se teste, rien ne s'écrit ni ne s'exécute dans cet onglet.
// GFS peut aussi ouvrir l'app sur un modèle de départ (« Nouveau > Depuis un modèle », js/model-opening.js) : il se montre sans rien écrire, et le premier changement de la personne l'enregistre.
'use strict';

const $ = (id) => document.getElementById(id);
const t = I18n.t;
const Engine = window.AutomationEngine;

let graph = Graph.create();
let canvas = null;
let loaded = false;
let tableId = null;
let cache = null;
let lastRecords = [];
let cursorRecord = null;       // ligne sélectionnée dans Grist (pour « Tester »)
const echo = Echo.create();
let executor = null;           // élection de l'exécutant entre onglets ; null tant que la table du widget n'existe pas
let tab = null;                // l'identifiant de cet onglet pour le verrou (Executor.tabIdentity), connu avec la table de la vue
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, '0')).join('');
let heartbeat = null;
const HEARTBEAT_MS = 6000;
const OPTIONS_WAIT_MS = 1500;   // au plus, l'attente de la première lecture des réglages de la vue avant d'ouvrir un modèle (Grist la donne tout de suite)
let tables = [];
let tablesAvailable = false;   // la table du widget existe dans le document
const columnsByTable = new Map();
let shownModel = null;         // le modèle de départ que l'éditeur montre, tant que rien n'y a changé : rien n'en est enregistré (js/model-opening.js)
let modelShown = false;        // un modèle a été ouvert dans cette page : les réglages de la vue ne remplacent plus ce que l'éditeur montre

// Grist dit dans l'adresse du cadre le niveau d'accès accordé au widget (access : none, read table ou full) et si la personne peut modifier le document (readonly).
// Sans ces paramètres (une version de Grist qui ne les donne pas), on fait comme avant : accès complet, modification permise.
const frameParams = new URLSearchParams(location.search);
const accessGranted = !frameParams.has('access') || frameParams.get('access') === 'full';
const readOnly = frameParams.get('readonly') === 'true';

// Les écritures dans le document et les exécutions en cours sont suivies : GFS qui demande à l'app de partir (`fermer`, js/closing.js) attend leur fin avant de répondre.
const busy = Closing.tracker();
const gristApi = { fetchTable: (name) => grist.docApi.fetchTable(name), applyUserActions: (actions) => busy.track(grist.docApi.applyUserActions(actions)) };
const docApi = Object.assign({ listTables: () => grist.docApi.listTables() }, gristApi);

// Les lignes du journal telles que le diagnostic (js/diagnostic.js) les reprend : les plus récentes seulement, et sans ce qui touche aux données du document.
const diagnosticLog = [];
const DIAGNOSTIC_LOG_MAX = 200;

// append : entrée de l'historique relue du document (plus ancienne que celles déjà affichées) ; sinon la plus récente va en haut.
// forDiagnostic : ce que le diagnostic retient de la ligne quand elle montre plus que ça (l'auteur d'une exécution, les effets d'un test).
function addLog(message, date = new Date(), append = false, forDiagnostic = message) {
  const li = document.createElement('li');
  li.textContent = `[${date.toLocaleString()}] ${message}`;
  if (append) $('log-list').append(li);
  else $('log-list').prepend(li);
  diagnosticLog.push({ date, message: forDiagnostic });
  if (diagnosticLog.length > DIAGNOSTIC_LOG_MAX) diagnosticLog.shift();
}

/* ---------- Schéma du document (colonnes et tables proposées dans les nœuds) ---------- */

function isUserColumn(name) {
  return name !== 'id' && name !== 'manualSort' && !name.startsWith('gristHelper_');
}

async function loadColumns(table) {
  if (columnsByTable.has(table)) return columnsByTable.get(table);
  try {
    const columns = await grist.docApi.fetchTable(table);
    columnsByTable.set(table, Object.keys(columns).filter(isUserColumn));
  } catch (err) {
    addLog(t('log.schemaError', { table, error: err.message }));
    columnsByTable.set(table, []);
  }
  return columnsByTable.get(table);
}

const schema = { currentTable: () => tableId, tables: () => tables, columns: loadColumns };

async function loadSchema() {
  tables = (await grist.docApi.listTables()).filter((name) => !Store.isOwnTable(name));
  await canvas.refreshSchema();
}

/* ---------- Contenu enregistré illisible (règle 3 de GFS) ---------- */

let locked = false;   // le workflow enregistré vient d'une version plus récente ou est abîmé : on le laisse tel quel, rien n'est écrit à sa place

// Les boutons qui modifieraient le graphe ou son exécution : grisés, jamais masqués, quand le workflow est conservé tel quel, et en lecture seule
// (« Tester » reste alors : il n'écrit rien). Le grisé est celui du kit (js/greyed.js : `aria-disabled`, la raison en infobulle, un clic la redit dans une fenêtre) ; la raison suit la langue.
function syncButtons() {
  const why = locked ? 'grey.locked' : readOnly ? 'grey.readOnly' : null;
  Greyed.set($('add-node'), why);
  Greyed.set($('toggle-active'), why);
  Greyed.set($('test-workflow'), locked ? 'grey.locked' : null);
}

// L'explication prend la place du canevas (vide).
function setLocked(value) {
  locked = value;
  $('locked').hidden = !value;
  $('canvas').inert = value;
  if (value) clearTimeout(saveTimer);   // plus rien ne s'écrit, pas même un nouvel essai
  syncButtons();
  syncSaveNotice();
}

// Ce que le canevas montre et ce qui s'exécute : rien. Un graphe déjà lu ailleurs (les réglages de la vue) ne doit pas continuer de tourner à la place de l'illisible.
function lockWorkflow() {
  if (locked) return;
  graph = Graph.create();
  canvas.load(graph);
  refreshState();
  setLocked(true);
  addLog(t('log.badConfig'));
}

// Message du journal pour une erreur ou un problème de la table du document (les codes viennent de js/store.js).
function storeMessage(err) {
  if (err.code === 'name-taken') return t('log.tableNameTaken', { table: err.table });
  if (err.code === 'renamed') return t('log.tableRenamed', { table: err.table });
  if (err.code === 'missing-columns') return t('log.tableColumns', { table: err.table, columns: err.columns.join(', ') });
  if (err.code === 'unreadable-graph') return t('log.badConfig');
  if (err.code === 'names-changed') return t('log.namesChanged');
  return t('log.storeError', { error: err.message });
}

// Dit dans le journal l'erreur d'une lecture ou d'une écriture de la table du document, et rend son message. « Rechargez la page » (les noms de la table ont changé, js/store.js n'écrit plus rien)
// ne se dit qu'une fois : le battement du verrou et chaque exécution le redemanderaient sinon.
let namesChangedShown = false;
function logStoreError(err) {
  const message = storeMessage(err);
  if (err.code === 'names-changed') {
    if (namesChangedShown) return message;
    namesChangedShown = true;
  }
  addLog(message);
  return message;
}

/* ---------- Sauvegarde ---------- */

let saveTimer = null;
let savePending = false;
// Toujours enregistré (règle 16 du guide des apps, consigne 031) : chaque geste est écrit sans bouton, un instant après le dernier (SAVE_DELAY_MS) et au plus tard SAVE_MAX_WAIT_MS après le premier
// geste pas encore écrit (une frappe continue s'écrit quand même), une écriture refusée se réessaie après SAVE_RETRY_MS (puis chaque geste de plus réessaie) et se dit tant qu'elle n'est pas écrite.
// Mêmes durées que `Autosave` du kit (js/autosave.js, kit 0.42.0), dont l'app n'a pas besoin : elle garde son moteur.
const SAVE_DELAY_MS = 300;
const SAVE_MAX_WAIT_MS = 2500;
const SAVE_RETRY_MS = [1000, 3000, 8000];
let unsavedSince = 0;   // l'instant du premier geste pas encore écrit, 0 quand rien n'attend
let saveFailures = 0;   // les écritures refusées à la suite, 0 dès qu'une réussit
let startupDone = false;   // le contenu déjà enregistré a été examiné : avant, on ne sait pas encore s'il faut le laisser intact
// Résolue (jamais rejetée) en même temps que startupDone : ce qui doit attendre la fin du démarrage, comme l'ouverture d'un modèle (js/model-opening.js).
let finishStartup = () => { startupDone = true; };
const startup = new Promise((resolve) => { finishStartup = () => { startupDone = true; resolve(); }; });
// Ce que GFS qui demande à l'app de partir (`fermer`, js/closing.js) veut savoir : editGen compte les modifications du graphe, savedGen la dernière dont l'écriture a réussi
// (les modifications ne sont pas écrites tant que savedGen est en retard), lastSaveError le dernier message d'échec. Les écritures du graphe se font une à la fois (writing).
let editGen = 0;
let savedGen = 0;
let lastSaveError = '';
let writing = Promise.resolve();

// Une écriture du graphe. Réussie quand le document l'a reçue, ou, sans la table du widget, quand les réglages de la vue l'ont reçue.
async function persist() {
  if (!startupDone) {
    saveTimer = setTimeout(save, SAVE_DELAY_MS);
    return;
  }
  unsavedSince = 0;   // ce qui attend part maintenant : un geste fait pendant l'écriture ouvre une nouvelle attente
  const generation = editGen;
  let stored = false;
  let failed = false;
  if (!locked) {
    try {
      if (tablesAvailable) {
        await Store.saveGraph(docApi, graph, tableId, Graph.summarize(graph, t));
        stored = true;
      }
    } catch (err) {
      failed = true;
      lastSaveError = saveFailures === 0 ? logStoreError(err) : storeMessage(err);   // le journal dit le premier refus de la série, pas chaque nouvel essai
      if (err.code === 'unreadable-graph') setLocked(true);   // un autre onglet vient d'y mettre un contenu que cette version ne lit pas
    }
  }
  // Les réglages de la vue ne prennent le graphe que s'il n'a pas pu aller dans la table : Grist y voit une modification de la vue à enregistrer
  // (son bouton « Enregistrer », en haut de la vue), que la personne devrait sinon presser à chaque changement.
  let kept = stored;
  if (!locked && !stored) {
    try {
      await Promise.race([grist.setOption('workflow', JSON.stringify(graph)), new Promise((resolve) => setTimeout(resolve, 2000))]);
      kept = !failed;   // si la table existe mais n'a rien reçu, le graphe du document, que la relecture préfère, reste l'ancien : ce n'est pas enregistré
    } catch (err) {
      lastSaveError = storeMessage(err);
    }
  }
  if (kept) {
    savedGen = Math.max(savedGen, generation);
    lastSaveError = '';
    saveFailures = 0;
  } else if (!locked && !readOnly) {
    // Refusée : réessayée un peu plus tard (et par chaque geste de plus), dite par le bandeau tant que ce qui a été fait n'est pas écrit.
    saveFailures += 1;
    if (SAVE_RETRY_MS[saveFailures - 1] !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, SAVE_RETRY_MS[saveFailures - 1]);
    }
  }
  savePending = false;
  syncSaveNotice();
}

// Le bandeau « Non enregistré » : tant qu'une écriture refusée laisse des changements qui ne sont pas dans le document (jamais en lecture seule, ni quand le contenu est conservé tel quel : ces états disent leur raison),
// avec la raison du refus, celle que le journal dit (une table renommée, des colonnes absentes, ce que Grist répond).
function syncSaveNotice() {
  const shown = saveFailures > 0 && editGen > savedGen && !locked && !readOnly;
  $('save-notice').hidden = !shown;
  $('save-reason').textContent = shown ? lastSaveError : '';
}

// Une constante plutôt qu'une fonction déclarée : rien d'autre dans la page ne peut la remplacer avant que la minuterie ne l'appelle.
const save = () => {
  const run = writing.then(persist).catch((err) => { lastSaveError = logStoreError(err); });
  writing = run;
  return run;
};

// Le graphe est toujours gardé dans les options du widget ; il l'est aussi dans le document quand la table existe.
function scheduleSave() {
  if (locked || readOnly) return;
  clearTimeout(saveTimer);
  savePending = true;
  editGen += 1;
  const now = Date.now();
  if (!unsavedSince) unsavedSince = now;
  saveTimer = setTimeout(save, Math.max(0, Math.min(SAVE_DELAY_MS, unsavedSince + SAVE_MAX_WAIT_MS - now)));
}

// La page est cachée (autre onglet) ou quittée (rechargée, reconstruite par Grist) : ce qui attend est lancé tout de suite, sans le délai de 300 ms. Une page cachée reste en vie, l'écriture aboutit ;
// une page que Grist rebâtit n'achève rien (mesuré dans un vrai Grist, SAVE-R3 : même un seul message, sans relecture, n'arrive pas) : les frappes des 300 derniers ms avant la reconstruction sont perdues, d'où ce délai court.
function flushWhenLeaving() {
  const leave = () => { if (editGen > savedGen && !locked && !readOnly) void flushSave(); };
  window.addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leave(); });
}

// Enregistre tout de suite ce qui attend, sans la minuterie, et rend quand l'écriture est finie ; vrai quand tout est écrit (pour `fermer`, js/closing.js).
async function flushSave() {
  // Avant la fin du démarrage rien ne s'écrit (persist attend) : on lui laisse le temps de finir, mais seulement s'il y a quelque chose à écrire.
  if (editGen > savedGen) for (let waited = 0; !startupDone && waited < 5000; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
  clearTimeout(saveTimer);
  saveTimer = null;
  if (editGen > savedGen && !locked && !readOnly) await save();
  else await writing;
  return editGen <= savedGen;
}

let lastStoreIssue = null;   // le code du dernier problème de la table du document (Store.problem), que le diagnostic redit

// Dit dans le journal pourquoi la table du document ne peut pas servir (nom déjà pris, colonnes absentes) ; true s'il y a un problème.
async function storeProblem() {
  const problem = await Store.problem(docApi);
  lastStoreIssue = problem ? problem.code : null;
  if (problem) addLog(storeMessage(problem));
  return Boolean(problem);
}

// Demande l'accord de créer la table ; true si elle existe à la fin. Un refus ne se retient pas : la question revient à l'activation (et aux enregistrements qui en ont besoin).
async function ensureStore() {
  if (tablesAvailable) return true;
  if (readOnly) return false;   // créer la table demande de pouvoir modifier le document : la question n'aurait pas de sens
  if (await storeProblem()) return false;
  const accepted = await Modal.confirm({
    title: t('consent.title'),
    message: t('consent.body'),
    confirmLabel: t('consent.create'),
    cancelLabel: t('consent.decline'),
  });
  if (!accepted) return false;
  try {
    await Store.ensureTables(docApi);
    tablesAvailable = true;
    addLog(t('log.tablesCreated'));
    startExecutor();
    scheduleSave();
  } catch (err) {
    logStoreError(err);
  }
  return tablesAvailable;
}

// La question de l'app quand GFS va la remplacer (`fermer`, js/closing.js) et que le graphe n'a pas pu être enregistré : 'save', 'discard' ou 'cancel'.
// Annuler et Échap gardent l'app telle qu'elle est ; GFS laisse la question à l'écran tant que la personne n'y a pas répondu.
function askBeforeLeaving() {
  return new Promise((resolve) => {
    const body = document.createElement('p');
    body.textContent = t('close.body') + (lastSaveError ? ' ' + lastSaveError : '');
    Modal.create({
      title: t('close.title'),
      body,
      buttons: [
        { label: t('close.cancel'), onClick: () => resolve('cancel') },
        { label: t('close.discard'), danger: true, onClick: () => resolve('discard') },
        { label: t('close.save'), primary: true, onClick: () => resolve('save') },
      ],
      onClose: () => resolve('cancel'),
    });
  });
}

// Au démarrage : lit le graphe du document s'il y est, sinon pose la question une fois.
async function initStore() {
  const exists = (await Store.missingTables(docApi)).length === 0;
  tablesAvailable = exists && !(await storeProblem());
  if (!exists) await ensureStore();   // en lecture seule, rien n'est demandé : le workflow reste celui des options de la vue
  if (!tablesAvailable) return;
  const stored = await Store.readGraph(docApi, tableId);
  if (stored.state === 'unreadable') {
    lockWorkflow();
  } else if (stored.state === 'ok') {
    setLocked(false);   // le graphe du document passe avant celui des options, même si celui-ci était illisible
    graph = stored.graph;
    loaded = true;
    canvas.load(graph);
    refreshState();
  }
  await loadOlderLogs();
  startExecutor();
  await electExecutor();
}

// Historique du document : une page à la fois, des plus récentes aux plus anciennes, ajoutée sous les lignes déjà affichées.
const LOG_PAGE = 20;
let oldestLogId = null;

async function loadOlderLogs() {
  try {
    const page = await Store.logsPage(docApi, tableId, LOG_PAGE, oldestLogId);
    for (const entry of page.rows) {
      // Le diagnostic ne reprend pas l'auteur (une adresse e-mail) : line('') donne la ligne sans lui.
      const line = (author) => (entry.Event === 'activate' || entry.Event === 'deactivate'
        ? t(entry.Event === 'activate' ? 'log.activated' : 'log.deactivated') + author
        : t('log.event', { event: t('event.' + entry.Event), row: entry.Row, status: t('result.' + entry.Result) + author }));
      addLog(line(entry.Author ? ` (${entry.Author})` : ''), new Date(entry.Date * 1000), true, line(''));
      oldestLogId = entry.id;
    }
    $('logs-more').hidden = !page.more;
  } catch (err) {
    logStoreError(err);
  }
}

// Activation et désactivation sont tracées dans le journal du document (CDC §3.5), avec l'auteur.
async function recordToggle() {
  if (!tablesAvailable) return;
  try {
    await Store.appendLog(docApi, { table: tableId, event: graph.active ? 'activate' : 'deactivate', row: null, result: 'success' });
  } catch (err) {
    logStoreError(err);
  }
}

async function recordRun(result) {
  if (!tablesAvailable) return;
  try {
    await Store.appendLog(docApi, {
      table: tableId,
      event: result.event,
      row: result.rowId,
      result: result.status,
      detail: result.error || JSON.stringify(result.effects),
    });
  } catch (err) {
    logStoreError(err);
  }
}

// Sans la table du widget il n'y a pas de verrou partagé : cet onglet exécute seul (risque de doublon si le document est ouvert ailleurs).
// En lecture seule, jamais : Grist refuserait chaque écriture, et c'est l'onglet d'une personne qui peut modifier le document qui exécute.
const canExecute = () => !readOnly && (!executor || executor.isExecutor());

// holder : l'onglet qui tient le verrou à présent. Un verrou rendu (`fermer`, js/closing.js) n'est pas un autre onglet qui exécute : la veille ne se dit que s'il y en a un.
function onExecutorChange(isExecutor, holder) {
  if (graph.active && (isExecutor || holder)) addLog(t(isExecutor ? 'executor.active' : 'executor.standby'));
  refreshState();
}

// Une autre personne a désactivé le workflow dans le document : cet onglet ne doit pas reprendre l'exécution à sa place.
async function deactivatedElsewhere() {
  const saved = await Store.loadGraph(docApi, tableId);
  if (!saved || saved.active) return false;
  graph.active = false;
  refreshState();
  addLog(t('log.deactivatedElsewhere'));
  await executor.release();
  return true;
}

// Les événements reçus pendant une élection attendent son résultat au lieu d'être perdus.
let electing = null;

// Une constante, comme save : la minuterie du battement (startExecutor) appelle toujours celle-ci.
const electExecutor = () => {
  if (!executor) return Promise.resolve();
  electing = elect().finally(() => { electing = null; });
  return electing;
};

async function elect() {
  try {
    if (graph.active && !savePending && await deactivatedElsewhere()) return;
    if (graph.active) await executor.tick();
    else await executor.release();
  } catch (err) {
    logStoreError(err);
  }
}

// En lecture seule, pas d'élection : prendre le verrou est une écriture, que Grist refuserait toutes les 6 secondes.
function startExecutor() {
  if (!tablesAvailable || executor || readOnly) return;
  executor = Executor.create(docApi, tableId, tab.id, { onChange: onExecutorChange });
  heartbeat = setInterval(electExecutor, HEARTBEAT_MS);
}

// Pour `fermer` (js/closing.js) : le verrou d'exécution est rendu tout de suite, pour que l'onglet qui attend reprenne sans attendre son expiration, et le battement s'arrête.
async function releaseExecutor() {
  clearInterval(heartbeat);
  heartbeat = null;
  if (electing) await electing;
  if (executor) await executor.release();
}

// Pour `rester` (js/closing.js) : GFS garde l'app après son oui à `fermer`. Elle reprend ce que releaseExecutor avait arrêté : le battement, puis le verrou par l'élection habituelle (les lignes reçues se
// traitent de nouveau quand elle le tient ; celles qui sont venues entre-temps ne sont pas rejouées, comme pour toute vue fermée). Le battement n'est jamais doublé : deux reprises, ou une reprise sans rien d'arrêté, sont sans danger.
// Vrai quand l'app est de nouveau comme avant `fermer` (elle tient le verrou, ou aucun workflow n'est actif) ; faux quand un autre onglet tient le travail, ou qu'il n'y a rien à reprendre ici (lecture seule, pas de table du widget).
async function resumeExecutor() {
  if (!executor) return false;
  if (!heartbeat) heartbeat = setInterval(electExecutor, HEARTBEAT_MS);
  await electExecutor();
  return !graph.active || executor.isExecutor();
}

function refreshState() {
  const active = graph.active;
  $('toggle-active').textContent = t(active ? 'toggle.deactivate' : 'toggle.activate');
  $('toggle-active').setAttribute('aria-pressed', String(active));
  const standby = active && executor && !executor.isExecutor() && executor.holder() !== '';
  $('open-tab-warning').hidden = !active || readOnly;   // en lecture seule, cet onglet n'exécute jamais : le bandeau de lecture seule le dit
  $('open-tab-warning').dataset.i18n = standby ? 'app.otherTab' : 'app.openTab';
  $('open-tab-warning').textContent = t(standby ? 'app.otherTab' : 'app.openTab');
  canvas.setActive(active);
  syncModelNotice();
}

// Le premier changement fait du modèle le workflow de la table : il s'enregistre comme tout graphe, et le bandeau s'en va.
function onGraphChange() {
  if (shownModel) {
    shownModel = null;
    syncModelNotice();
  }
  scheduleSave();
}

/* ---------- Modèle de départ ouvert depuis GFS (js/model-opening.js) ---------- */

// Le bandeau « modèle ouvert » : tant que rien n'a changé dans le modèle.
function syncModelNotice() {
  $('model-notice').hidden = shownModel === null;
  if (shownModel) $('model-notice').textContent = t('model.notice', { name: Models.nameOf(shownModel.id, I18n.lang) });
}

// Ce que l'éditeur montre : s'il y a un workflow (enregistré ou non, jamais un modèle encore intact), le modèle le remplacerait.
const modelStatus = () => ({ readOnly, locked, hasWork: shownModel === null && graph.nodes.length > 0, active: graph.active });

// La question quand la table a déjà un workflow : vrai pour remplacer, faux pour Annuler et Échap (le focus est sur « Garder le workflow »).
const askReplace = (model, active) => Modal.confirm({
  title: t('model.replaceTitle'),
  message: t(active ? 'model.replaceBodyActive' : 'model.replaceBody', { name: Models.nameOf(model.id, I18n.lang) }),
  confirmLabel: t('model.replace'),
  cancelLabel: t('model.keep'),
  danger: true,
});

// Pourquoi rien n'est ouvert (un identifiant inconnu, un workflow illisible, la lecture seule) : GFS n'ajoute rien à `{ ouvert: false }`, c'est à l'app de le dire.
function sayWhyNoModel(reason) {
  const body = document.createElement('p');
  body.textContent = t('model.' + reason);
  Modal.create({ title: t('model.refusedTitle'), body });
}

// Charge le modèle dans l'éditeur sans rien écrire (comme tout chargement) : seul le premier changement de la personne enregistre (onGraphChange). Ce que la personne avait modifié juste avant,
// et que la minuterie n'a pas encore écrit, l'est d'abord : l'enregistrement ne doit pas prendre le modèle pour son graphe.
async function showModel(model) {
  await flushSave();
  graph = Models.graphOf(model.id);
  shownModel = model;
  modelShown = true;
  canvas.load(graph);
  refreshState();   // le bandeau prend de la hauteur au canevas : le graphe se cadre après, et hors de ce que la barre de GFS recouvre
  const area = $('canvas').getBoundingClientRect();
  canvas.fit(KeepClear.margins(KeepClear.current(), { x: area.left, y: area.top, largeur: area.width, hauteur: area.height }));
  addLog(t('log.modelOpened', { name: Models.nameOf(model.id, I18n.lang) }));
}

/* ---------- Exécution ---------- */

async function handleEvents(events) {
  for (const event of events) {
    if (!echo.allowRun(event.rowId)) {
      addLog(t('log.loopStopped', { row: event.rowId }));
      continue;
    }
    let expected = null;
    const result = await Engine.runWorkflow(graph, event, gristApi, {
      currentTable: tableId,
      beforeApply: (effects) => { expected = echo.expect(effects.filter((effect) => effect.table === tableId)); },
    });
    if (result.status === 'error' && expected !== null) echo.cancel(expected);
    if (result.status === 'skipped' || result.status === 'condition-false') continue;
    const status = t('result.' + result.status) + (result.error ? ' — ' + result.error : '');
    addLog(t('log.event', { event: t('event.' + result.event), row: result.rowId, status }));
    await recordRun(result);
  }
}

async function onRecords(records) {
  lastRecords = records;
  const { events, next } = Engine.diff(cache, records);
  cache = next;
  // Les modifications qui ne sont que l'écho de nos propres écritures ne redéclenchent rien (js/echo.js).
  const own = echo.filter(events);
  if (!graph.active || own.length === 0 || readOnly) return;
  if (electing) await electing;
  if (!canExecute()) return;
  await handleEvents(own);
}

// Simule sur la première ligne de la vue l'événement du premier déclencheur, sans rien écrire.
async function dryRun() {
  const record = cursorRecord || lastRecords[0];
  const trigger = graph.nodes.find((node) => node.type === 'trigger');
  if (!record) return addLog(t('log.dryNoRow'));
  if (!trigger) return addLog(t('log.cannotActivate', { issue: t('issue.noTrigger') }));
  const { action, column } = trigger.config;
  const event = action === 'update'
    ? { type: 'update', rowId: record.id, record, changed: column ? { [column]: { from: null, to: record[column] } } : {} }
    : { type: action, rowId: record.id, record };
  const result = await Engine.runWorkflow(graph, event, gristApi, { dryRun: true, currentTable: tableId });
  canvas.showTrace(result.trace);
  const status = t('result.' + result.status) + (result.error ? ' — ' + result.error : '');
  const summary = t('log.dryRun', { row: record.id, status, n: result.effects.length });
  addLog(summary + ' ' + JSON.stringify(result.effects), new Date(), false, summary);   // le diagnostic n'a pas les effets : ce sont des valeurs de la ligne
}

async function toggleActive() {
  if (!graph.active) {
    const issues = Graph.validate(graph, { currentTable: tableId });
    if (issues.length) {
      $('logs').hidden = false;
      $('toggle-logs').setAttribute('aria-pressed', 'true');
      for (const issue of issues) addLog(t('log.cannotActivate', { issue: t(issue.key, { node: issue.node ? canvas.nodeLabel(issue.node) : '' }) }));
      return;
    }
    if (!(await ensureStore())) addLog(t('log.noTables'));
  }
  graph.active = !graph.active;
  refreshState();
  scheduleSave();
  addLog(t(graph.active ? 'log.activated' : 'log.deactivated'));
  recordToggle();
  await electExecutor();
}

function toggleLogs() {
  const logs = $('logs');
  logs.hidden = !logs.hidden;
  $('toggle-logs').setAttribute('aria-pressed', String(!logs.hidden));
}

/* ---------- Réglages et crédits ---------- */

function segmented(values, current, labelOf, onPick) {
  const group = document.createElement('div');
  group.className = 'segmented';
  for (const value of values) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'gf-btn gf-btn-lg';   // le bouton du kit, d'une fenêtre ; l'état enfoncé (aria-pressed) est le seul réglage de l'app (css/style.css)
    button.textContent = labelOf(value);
    button.setAttribute('aria-pressed', String(value === current));
    button.addEventListener('click', () => {
      onPick(value);
      group.querySelectorAll('button').forEach((other, index) => other.setAttribute('aria-pressed', String(values[index] === value)));
    });
    group.append(button);
  }
  return group;
}

function definition(term, content) {
  const dt = document.createElement('dt');
  dt.textContent = term;
  const dd = document.createElement('dd');
  dd.append(content);
  return [dt, dd];
}

function openSettings() {
  const body = document.createElement('div');
  const list = document.createElement('dl');
  // Aide : la prise en main (js/tutorial.js), qui s'ouvre par-dessus les Réglages et leur rend le focus quand elle se ferme.
  const help = document.createElement('button');
  help.type = 'button';
  help.className = 'gf-btn gf-btn-lg';
  help.id = 'open-tutorial';
  help.textContent = t('tuto.title');
  help.setAttribute('aria-haspopup', 'dialog');
  help.addEventListener('click', () => Tutorial.open());
  // Diagnostic : la fenêtre du texte à copier pour demander de l'aide (js/diagnostic-window.js), par-dessus les Réglages.
  const diagnostic = document.createElement('button');
  diagnostic.type = 'button';
  diagnostic.className = 'gf-btn gf-btn-lg';
  diagnostic.id = 'open-diagnostic';
  diagnostic.textContent = t('diag.open');
  diagnostic.setAttribute('aria-haspopup', 'dialog');
  diagnostic.addEventListener('click', openDiagnostic);
  list.append(
    ...definition(t('settings.language'), segmented(I18n.LANGS, I18n.lang, (code) => code.toUpperCase(), (code) => I18n.set(code))),
    ...definition(t('settings.theme'), segmented(Theme.MODES, Theme.mode, (mode) => t('theme.' + mode), (mode) => Theme.set(mode))),
    ...definition(t('settings.help'), help),
    ...definition(t('settings.diagnostic'), diagnostic),
  );
  const credits = document.createElement('dl');
  const heading = document.createElement('h2');
  heading.className = 'gf-section-title';   // le titre de section du kit (13 px, demi-gras)
  heading.textContent = t('credits.title');
  // Marque blanche (`?marque=0`, consigne 033) : js/gfs.js appelle `Marque.start()` du kit, qui pose `data-marque="blanche"` sur <html> ; l'auteur et le site ne se disent plus, rien n'est mis à leur place,
  // et la licence reste (comme la version et le titre de la section). Sans le paramètre, les Crédits sont ceux d'avant, mot pour mot.
  if (document.documentElement.dataset.marque !== 'blanche') {
    const site = document.createElement('a');
    site.href = 'https://grist-factory.fr';
    site.target = '_blank';
    site.rel = 'noopener noreferrer';
    site.textContent = 'grist-factory.fr';
    credits.append(
      ...definition(t('credits.author'), document.createTextNode('Grist Factory')),
      ...definition(t('credits.site'), site),
    );
  }
  credits.append(
    ...definition(t('credits.license'), document.createTextNode('GNU GPL v3.0')),
    ...definition(t('credits.version'), document.createTextNode(t('credits.versionValue', { version: window.APP_VERSION }))),
  );
  body.append(list, heading, credits);
  Modal.create({ title: t('settings.title'), width: 'form', body });
}

/* ---------- Diagnostic (Réglages > Diagnostic) ---------- */

let lastOptionsWorkflow = '';   // le workflow que les réglages de la vue ont donné, lisible ou non : pour dire ce qu'un contenu illisible contient

// Une lecture dans Grist qui ne répond pas ne doit pas empêcher d'obtenir le reste du diagnostic.
function within(read, ms = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    Promise.resolve().then(read).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

// Les tables du document et, pour celles que le workflow nomme (used), leurs colonnes et leur type, lus dans les tables de métadonnées de Grist (_grist_Tables, _grist_Tables_column).
// Si elles ne se lisent pas, les colonnes seules, lues dans les tables. Ce qui ne se lit pas du tout manque (tables : null) ; rien ne s'écrit dans le journal.
async function readSchema(used) {
  const info = { tables: null, columns: {}, types: {} };
  try {
    info.tables = (await within(() => grist.docApi.listTables())).filter((name) => !Store.isOwnTable(name));
  } catch (err) {
    return info;
  }
  const present = used.filter((table) => info.tables.includes(table));
  try {
    const [metaTables, metaColumns] = await within(() => Promise.all([grist.docApi.fetchTable('_grist_Tables'), grist.docApi.fetchTable('_grist_Tables_column')]));
    for (const table of present) {
      const parent = metaTables.id[metaTables.tableId.indexOf(table)];
      const rows = metaColumns.id.map((id, at) => at).filter((at) => metaColumns.parentId[at] === parent && isUserColumn(String(metaColumns.colId[at])));
      if (metaColumns.parentPos) rows.sort((a, b) => metaColumns.parentPos[a] - metaColumns.parentPos[b]);
      info.columns[table] = rows.map((at) => metaColumns.colId[at]);
      // Une colonne « formule » dont la formule est vide est une colonne vide de Grist (pas encore de type de saisie) : elle ne compte pas comme une formule.
      const isFormula = (at) => Boolean(metaColumns.isFormula && metaColumns.isFormula[at]) && String((metaColumns.formula || [])[at] || '') !== '';
      info.types[table] = Object.fromEntries(rows.map((at) => [metaColumns.colId[at], { type: String(metaColumns.type[at]), formula: isFormula(at) }]));
    }
  } catch (err) {
    await Promise.all(present.map(async (table) => {
      try {
        info.columns[table] = columnsByTable.has(table) ? columnsByTable.get(table) : Object.keys(await within(() => grist.docApi.fetchTable(table))).filter(isUserColumn);
      } catch (error) { /* colonnes illisibles : la table est citée sans elles */ }
    }));
  }
  return info;
}

// Ce que dit le contenu enregistré que cette version ne sait pas lire, sans le recopier (Diagnostic.inspectConfig) : celui du document, sinon celui des réglages de la vue.
async function unreadableContent() {
  const stored = tablesAvailable ? await Store.configText(docApi, tableId) : null;
  const fromDocument = stored !== null && !Graph.parse(stored);
  return { source: fromDocument ? 'document' : 'widget-options', ...Diagnostic.inspectConfig(fromDocument ? stored : lastOptionsWorkflow) };
}

// Qui exécuterait les workflows actifs : 'read-only' (jamais), 'alone' (pas de table du widget, donc pas de verrou partagé), 'this-tab', 'other-tab' ou 'none' (personne ne tient le verrou).
const executorState = () => (readOnly ? 'read-only' : !executor ? 'alone' : executor.isExecutor() ? 'this-tab' : executor.holder() !== '' ? 'other-tab' : 'none');

// Ce que le widget sait de lui-même, dans la forme que Diagnostic.build lit (js/diagnostic.js). Le graphe est copié : le diagnostic ne change rien au widget.
async function collectDiagnostic() {
  const shown = locked ? null : JSON.parse(JSON.stringify(graph));
  const [schemaInfo, unreadable] = await Promise.all([
    readSchema(Diagnostic.tablesUsed(shown, tableId)),
    locked ? within(unreadableContent).catch(() => ({ source: 'unknown' })) : null,
  ]);
  return {
    version: window.APP_VERSION,
    language: I18n.lang,
    browser: navigator.userAgent,
    generatedAt: new Date(),
    viewTable: tableId,
    graph: shown,
    unreadable,
    journal: diagnosticLog.slice(),
    t,
    frame: { grist: typeof grist !== 'undefined', gfs: /[?&]gfs=\d/.test(location.search), access: frameParams.get('access') || 'unspecified', readOnly },
    state: {
      workflow: locked ? 'unreadable' : graph.nodes.length ? 'present' : 'empty',
      loadedFromStorage: loaded,
      executor: executorState(),
      automationTable: tablesAvailable,
      storeIssue: lastStoreIssue,
      unsaved: editGen > savedGen,
      rowsInView: lastRecords.length,
    },
    schema: schemaInfo,
  };
}

function openDiagnostic() {
  DiagnosticWindow.open({ collect: collectDiagnostic, segmented, definition });
}

/* ---------- Démarrage ---------- */

// Adresse du dossier de la page, sans nom de fichier, paramètres ni ancre.
function widgetAddress() {
  return location.origin + location.pathname.replace(/[^/]*$/, '');
}

function showOutsideGrist() {
  const body = document.createElement('div');
  const intro = document.createElement('p');
  intro.textContent = t('firstContact.body');
  const how = document.createElement('p');
  how.textContent = t('firstContact.how');
  const label = document.createElement('label');
  label.textContent = t('firstContact.address');
  const field = document.createElement('input');
  field.type = 'text';
  field.readOnly = true;
  field.value = widgetAddress();
  field.setAttribute('aria-label', t('firstContact.address'));
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'gf-btn gf-btn-lg';
  copy.textContent = t('modal.copy');
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(field.value); copy.textContent = t('modal.copied'); } catch (err) { field.select(); }
  });
  const row = document.createElement('div');
  row.className = 'copy-row';
  row.append(field, copy);
  body.append(intro, how, label, row);
  Modal.create({ title: t('firstContact.title'), width: 'form', body });
}

// L'accès complet n'est pas (encore) accordé : Grist ne répond pas à la lecture de la table de la vue et refuse le reste. On le dit à la place du canevas,
// au lieu d'un widget qui a l'air de marcher et n'enregistre rien ; Grist recharge le cadre quand la personne accepte.
function showAccessNeeded() {
  $('access-needed').hidden = false;
  $('canvas').inert = true;
  for (const id of ['add-node', 'test-workflow', 'toggle-active']) Greyed.set($(id), 'grey.access');
  finishStartup();
}

// Lecture seule : le canevas se déplace et se zoome mais ne se modifie pas (js/canvas.js) ; « Tester » reste, il n'écrit rien.
function showReadOnly() {
  $('read-only-notice').hidden = false;
  syncButtons();
}

// L'identifiant de cet onglet, gardé le temps d'un rechargement (js/executor.js, tabIdentity) : une clé par table de vue, deux vues du widget dans la même page ne se le prennent pas.
function rememberTab(table) {
  tab = Executor.tabIdentity(() => sessionStorage, 'ab_executor_' + table, randomId);
  window.addEventListener('pagehide', () => tab.keep());
  window.addEventListener('pageshow', (event) => { if (event.persisted) tab.forget(); });
}

function start() {
  I18n.apply();
  canvas = Canvas.create($('canvas'), graph, schema, onGraphChange, { readOnly });
  I18n.apply();
  refreshState();
  $('open-settings').addEventListener('click', openSettings);
  document.addEventListener('langchange', refreshState);

  if (typeof grist === 'undefined') {
    finishStartup();
    return showOutsideGrist();
  }

  $('add-node').addEventListener('click', () => canvas.openAddMenu());
  $('toggle-active').addEventListener('click', toggleActive);
  $('test-workflow').addEventListener('click', dryRun);
  $('toggle-logs').addEventListener('click', toggleLogs);
  $('logs-more').addEventListener('click', loadOlderLogs);
  flushWhenLeaving();
  window.addEventListener('beforeunload', (event) => {
    if (graph.active && !readOnly) {
      event.preventDefault();
      event.returnValue = '';
    }
    if (executor) executor.release();   // au mieux : sinon l'autre onglet attend l'expiration du verrou
  });

  grist.ready({ requiredAccess: 'full' });
  if (!accessGranted) return showAccessNeeded();
  if (readOnly) showReadOnly();
  let optionsKnown = () => {};
  const optionsFirst = new Promise((resolve) => { optionsKnown = resolve; });   // la première lecture des réglages de la vue : un modèle attend de savoir s'ils portent un workflow
  grist.onOptions((options) => {
    optionsKnown();
    if (options && options.workflow) lastOptionsWorkflow = options.workflow;
    if (loaded || modelShown || locked || !options || !options.workflow) return;
    const saved = Graph.parse(options.workflow);
    if (!saved) return lockWorkflow();
    loaded = true;
    graph = saved;
    canvas.load(graph);
    refreshState();
  });
  grist.onRecords(busy.wrap(onRecords), { includeColumns: 'all' });
  grist.onRecord((record) => { cursorRecord = record; }, { includeColumns: 'all' });
  // GFS qui va remplacer l'app (`fermer`, répondu par js/gfs.js) : ce qui attend est écrit, et ce qui s'écrit est fini, avant de répondre oui (js/closing.js) ; s'il garde l'app (`rester`), elle reprend son verrou.
  Closing.install(Closing.create({
    flush: flushSave,
    unsaved: () => editGen > savedGen,
    busy: busy.idle,
    ask: askBeforeLeaving,
    release: releaseExecutor,
    resume: resumeExecutor,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }));
  // GFS qui ouvre un modèle de départ (répondu par js/gfs.js) : après le démarrage et la première lecture des réglages de la vue, pour savoir si la table porte déjà un workflow ; la question se pose avant de remplacer.
  ModelOpening.install(ModelOpening.create({
    ready: () => startup.then(() => Promise.race([optionsFirst, new Promise((resolve) => setTimeout(resolve, OPTIONS_WAIT_MS))])),
    status: modelStatus,
    ask: askReplace,
    show: showModel,
    say: sayWhyNoModel,
  }));
  grist.selectedTable.getTableId().then(async (id) => {
    tableId = id;
    rememberTab(id);
    try {
      await initStore();
    } finally {
      finishStartup();
    }
    // La prise en main, la première fois, pour qui peut modifier le document : après la question de la table (initStore l'attend), jamais par-dessus elle.
    if (!readOnly) Tutorial.openFirstTime();
    await loadSchema();
  }).catch((err) => {
    finishStartup();
    throw err;
  });
}

start();
