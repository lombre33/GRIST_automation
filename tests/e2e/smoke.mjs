// Scénario de base de bout en bout (Chromium + API Grist simulée) : npm run test:e2e
// Prérequis : Playwright installé hors du dépôt (tests/e2e/harness.mjs : le site servi, l'API Grist simulée, Chromium).
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { root, stubSource, serve, launch, routeApi, tutorialSeen, addNode, pick, waitSchema } from './harness.mjs';

const { server, url } = await serve();
const browser = await launch();
let failures = 0;
// Deux jeux de noms (consigne 028 de GFS) : par défaut le document des scénarios est neuf (table `Automation_Store`, colonnes anglaises) ; avec E2E_NAMES=legacy, c'est un document
// d'avant la 0.15.6 (table `Automation`, colonnes françaises) : les mêmes scénarios, jouent la lecture et l'écriture sous les anciens noms. Quand l'app crée la table (noTables), elle est toujours anglaise.
// key(nom) : le nom, dans le document des scénarios, de l'une des six colonnes qui ont changé. Les lignes préchargées (__preloadRows) se disent en noms anglais : le simulateur les traduit.
const LEGACY_RUN = process.env.E2E_NAMES === 'legacy';
const LEGACY_KEYS = { Active: 'Actif', Summary: 'Resume', Event: 'Evenement', Row: 'Ligne', Result: 'Resultat', Author: 'Auteur' };
const key = (name) => (LEGACY_RUN && LEGACY_KEYS[name]) || name;
// host : { context, fallback, query } joue l'app dans un faux GFS (tests/e2e/gfs-host.html), un cadre isolé comme chez GFS, qui rend `context` à l'appel `contexte` (query : ce qui s'ajoute à l'adresse du cadre) ; run(page, app) reçoit alors aussi le cadre de l'app
//   (`app`), dans lequel on lit et on clique (`page` reste la page de l'hôte : souris, clavier, captures). Sans host, `app` est la page. `fallback` garde le garde-fou de 2 s de l'attente de l'ambiance.
// blocked : adresses (globs) dont la requête échoue ; tolerated : messages de la console attendus dans ce scénario.
// query : ce que Grist ajoute à l'adresse du cadre (`?access=none`, `?access=full&readonly=true`…), lu par js/main.js.
// E2E_ONLY=<expression régulière> ne joue que les scénarios dont le nom lui correspond (E2E_ONLY='E2E-3[6-9]|E2E-4').
// colorScheme : 'light' ou 'dark', la préférence du système que le navigateur déclare (clair sans lui) ; le thème de Grist, lui, est celui de `init: { __gristAppearance }` (clair sans lui) : consigne 030, les deux peuvent différer.
// tutorial : la prise en main s'ouvre d'elle-même, comme dans un navigateur qui ne l'a jamais vue ; sinon, elle est déjà vue et ne gêne pas le scénario.
// intervals : les minuteries du battement du verrou (6 s) encore en route sont comptées dans `window.__heartbeats.live` (un ensemble d'identifiants), dans la page comme dans le cadre de l'app.
// initScript : une fonction jouée dans chaque cadre avant les scripts de la page ; routes : [[glob, (route) => …]] pour répondre autrement à une demande (une page qu'on veut piéger, un script qui en fait un de plus).
// E2E_TIMEOUT=<millisecondes> : le temps qu'un scénario a pour finir (90 s par défaut) ; au-delà il échoue avec un message, au lieu de laisser tout l'essai suspendu (une app muette, une attente sans fin).
async function scenario(name, run, { grist = true, colorScheme = null, viewport = { width: 1100, height: 700 }, noTables = false, foreignLock = false, preloadLogs = 0, init = null, host = null, blocked = [], tolerated = [], query = '', tutorial = false, intervals = false, initScript = null, routes = [] } = {}) {
  if (process.env.E2E_ONLY && !new RegExp(process.env.E2E_ONLY).test(name)) return;
  const context = await browser.newContext({ viewport, locale: 'fr-FR', ...(colorScheme ? { colorScheme } : {}) });
  if (!tutorial) await tutorialSeen(context);
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  if (preloadLogs) await page.addInitScript((n) => { window.__preloadLogs = n; }, preloadLogs);
  if (foreignLock) await page.addInitScript(() => { window.__foreignLock = true; });
  if (noTables) await page.addInitScript(() => { window.__noTables = true; });
  if (LEGACY_RUN) await page.addInitScript(() => { window.__legacyNames = true; });
  if (init) await page.addInitScript((values) => Object.assign(window, values), init);
  if (intervals) {
    await page.addInitScript(() => {
      const live = new Set();
      window.__heartbeats = { live };
      const set = window.setInterval.bind(window);
      const clear = window.clearInterval.bind(window);
      window.setInterval = (fn, ms, ...args) => { const id = set(fn, ms, ...args); if (ms === 6000) live.add(id); return id; };
      window.clearInterval = (id) => { live.delete(id); return clear(id); };
    });
  }
  if (host) await page.addInitScript((value) => { window.__context = value; }, host.context ?? {});
  if (host && host.query) await page.addInitScript((value) => { window.__frameQuery = value; }, host.query);
  if (host && !host.fallback) {
    // Le garde-fou de 2 s de js/theme.js est coupé : si l'ambiance ne levait pas l'attente, la page resterait cachée et l'essai échouerait, au lieu de passer grâce au garde-fou.
    await page.addInitScript(() => {
      const set = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...args) => (ms === 2000 ? 0 : set(fn, ms, ...args));
    });
  }
  for (const glob of blocked) await page.route(glob, (route) => route.abort());
  if (initScript) await page.addInitScript(initScript);
  for (const [glob, handler] of routes) await page.route(glob, handler);
  await routeApi(page, grist);
  const limit = Number(process.env.E2E_TIMEOUT) || 90000;
  let timer = null;
  try {
    await page.goto(host ? `${url}tests/e2e/gfs-host.html` : url + query);
    let app = page;
    if (host) {
      app = await (await page.waitForSelector('#app')).contentFrame();
      await app.waitForSelector('#add-node');
    }
    await Promise.race([
      run(page, app),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`Le scénario dépasse ${limit / 1000} s : une attente qui ne finit pas ?`)), limit); }),
    ]);
    clearTimeout(timer);
    assert.deepEqual(problems.filter((p) => !/Failed to load resource/.test(p) && !tolerated.some((t) => t.test(p))), [], 'erreurs console ou violations de la politique de sécurité');
    console.log('ok   ', name);
  } catch (err) {
    failures += 1;
    console.log('FAIL ', name, '\n', err.message);
    await shot(page, `echec-${name.slice(0, 6)}`).catch(() => {});
  }
  clearTimeout(timer);
  await context.close();
}

// E2E_SHOTS=<dossier> : range des captures d'écran des scénarios dans un GFS simulé, à regarder à la main (rien n'est écrit sans cette variable).
async function shot(page, name) {
  if (!process.env.E2E_SHOTS) return;
  fs.mkdirSync(process.env.E2E_SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(process.env.E2E_SHOTS, `${name}.png`) });
}

// Le nœud action-1 ajoute une ligne dans Archive, colonne Motif = value.
async function archiveAction(page, value) {
  await pick(page, 'action-1-type', 'ajouter');
  await pick(page, 'action-1-table', 'archive');
  await pick(page, 'action-1-column', 'motif');
  await page.fill('#action-1-value', value);
}

// Fait passer les lignes de la vue par ces états, l'un après l'autre.
async function push(page, ...records) {
  for (const record of records) await page.evaluate((r) => window.__stub.pushRecords([r]), record);
}

// Active le workflow puis fait passer la ligne 1 de « Nouveau » à « Clos » ; attend les deux lignes du journal (activation, exécution).
async function activateAndClose(page) {
  await page.click('#toggle-active');
  await push(page, { id: 1, Nom: 'A', Statut: 'Nouveau' }, { id: 1, Nom: 'A', Statut: 'Clos' });
  await page.waitForFunction(() => window.__stub.store.rows.filter((r) => r.Type === 'Log').length === 2);
}

// La ligne illisible de la table du widget est toujours seule et intacte, et les réglages de la vue n'ont rien reçu.
async function assertUntouched(target, message) {
  const rows = await target.evaluate(() => window.__stub.store.rows);
  assert.deepEqual(rows.map((row) => [row.Type, row.Config]), [['Workflow', newerGraph]], message);
  assert.equal(await target.evaluate(() => window.__stub.options.workflow), undefined, 'rien dans les réglages de la vue non plus');
}

// Un bouton grisé comme le kit le veut (consigne 035) : `aria-disabled="true"`, la classe `.gf-greyed`, la raison en infobulle ; jamais `disabled`, qui sortirait le bouton du clavier et du clic.
// (Les champs, eux, gardent `disabled` : le kit ne grise que des boutons et des liens.)
const isGreyed = (target, selector) => target.locator(selector).evaluate((element) => element.getAttribute('aria-disabled') === 'true' && element.classList.contains('gf-greyed') && !element.disabled && element.title.length > 0);

// Déclencheur -> condition -> action, entièrement configurés (premier lien au clic puis clic, second au glisser).
async function buildFlow(page) {
  await addNode(page, 'Déclencheur', 40, 120);
  await addNode(page, 'Condition', 330, 120);
  await addNode(page, 'Action', 620, 120);
  await waitSchema(page);
  await pick(page, 'trigger-1-column', 'statut');
  await pick(page, 'condition-1-column', 'statut');
  await page.fill('#condition-1-value', 'Clos');
  await archiveAction(page, 'clos');
  await page.locator('.node-trigger .pin-out').click();
  await page.locator('.node-condition .pin-in').click();
  const out = await page.locator('.node-condition .pin-out[data-branch=then]').boundingBox();
  const inn = await page.locator('.node-action .pin-in').boundingBox();
  await page.mouse.move(out.x + 7, out.y + 7);
  await page.mouse.down();
  await page.mouse.move(inn.x + 7, inn.y + 7, { steps: 5 });
  await page.mouse.up();
}

await scenario('E2E-01 scénario de base : trois nœuds reliés, activation, écriture dans Archive', async (page) => {
  assert.equal(await page.locator('.canvas-empty .gf-empty-title').first().isVisible(), true, 'invite sur un fond vide');
  await buildFlow(page);
  assert.equal(await page.locator('.wire-group').count(), 2);
  await page.click('#toggle-active');
  assert.equal(await page.locator('#open-tab-warning').isVisible(), true, 'bandeau « onglet ouvert requis »');
  await page.evaluate(() => window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: 'Nouveau' }]));
  await page.evaluate(() => window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: 'Clos' }]));
  await page.waitForFunction(() => window.__stub.applied.length > 0);
  assert.deepEqual(await page.evaluate(() => window.__stub.applied), [['AddRecord', 'Archive', null, { Motif: 'clos' }]]);
  await page.click('#toggle-logs');
  assert.match(await page.locator('#log-list li').first().innerText(), /modification ligne 1 : réussi/);
});

await scenario('E2E-02 dry-run : état de chaque nœud, aucune écriture', async (page) => {
  await buildFlow(page);
  await page.evaluate(() => window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: 'Clos' }]));
  await page.click('#test-workflow');
  assert.equal(await page.locator('.node-trigger .node-state').innerText(), 'Passé');
  assert.equal(await page.locator('.node-condition .node-state').innerText(), 'Passé');
  assert.equal(await page.locator('.node-action .node-state').innerText(), 'Action prévue');
  assert.deepEqual(await page.evaluate(() => window.__stub.applied), []);
  await page.fill('#condition-1-value', 'Autre');
  await page.click('#test-workflow');
  assert.equal(await page.locator('.node-condition .node-state').innerText(), 'Bloqué par la condition');
  assert.equal(await page.locator('.node-action .node-state').isHidden(), true);
});

await scenario('E2E-03 thème clair/sombre et langue fr/en depuis les Réglages', async (page) => {
  await page.click('#open-settings');
  const light = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.getByRole('button', { name: 'Sombre' }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), light);
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  assert.equal(await page.locator('h1').innerText(), 'Grist Automation Builder');
  assert.equal(await page.locator('#toggle-active').innerText(), 'Turn on');
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
});

await scenario('E2E-04 fenêtre : focus piégé, Échap ferme, focus rendu à l\'ouvreur', async (page) => {
  await page.click('#open-settings');
  assert.equal(await page.locator('[role=dialog]').count(), 1);
  for (let i = 0; i < 8; i += 1) await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.closest('[role=dialog]') !== null), true, 'le focus reste dans la fenêtre');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[role=dialog]').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open-settings');
});

await scenario('E2E-05 liste avec recherche dans un nœud : Échap ferme la liste seule', async (page) => {
  await addNode(page, 'Condition', 100, 120);
  await waitSchema(page);
  const host = page.locator('#condition-1-column').locator('xpath=..');
  await host.locator('.ss-button').click();
  await host.locator('input').fill('nom');
  assert.equal(await host.locator('.ss-options li[role=option]').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await host.locator('.ss-panel').isHidden(), true);
  assert.equal(await page.locator('.node-condition').count(), 1, 'le nœud reste');
});

await scenario('E2E-06 tient dans 700×400 : en-tête complet, pas de défilement', async (page) => {
  const fits = await page.evaluate(() => [...document.querySelectorAll('.app-header button')].every((b) => b.getBoundingClientRect().right <= window.innerWidth));
  assert.equal(fits, true, 'tous les boutons de l\'en-tête sont visibles');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth && document.documentElement.scrollHeight <= document.documentElement.clientHeight), true);
}, { viewport: { width: 700, height: 400 } });

await scenario('E2E-07 hors de Grist : une fenêtre dit quoi faire', async (page) => {
  await page.waitForSelector('[role=dialog]');
  assert.match(await page.locator('.modal-title').innerText(), /depuis Grist/);
  assert.match(await page.locator('.modal input').inputValue(), /^http:\/\/localhost:\d+\/$/);
}, { grist: false });

await scenario('E2E-08 activation refusée tant que le graphe est incomplet', async (page) => {
  await addNode(page, 'Déclencheur', 60, 120);
  await page.click('#toggle-active');
  assert.equal(await page.locator('#open-tab-warning').isHidden(), true);
  assert.match(await page.locator('#log-list li').first().innerText(), /Activation impossible : Ajoutez un nœud Action/);
});

await scenario('E2E-09 suppression : lien sélectionné + Suppr, bouton du nœud', async (page) => {
  await buildFlow(page);
  await page.locator('.wire-hit').first().dispatchEvent('pointerdown');
  await page.keyboard.press('Delete');
  assert.equal(await page.locator('.wire-group').count(), 1);
  await page.locator('.node-condition .node-delete').click();
  assert.equal(await page.locator('.node-condition').count(), 0);
  assert.equal(await page.locator('.wire-group').count(), 0, 'les liens du nœud partent avec lui');
});

await scenario('E2E-10 déplacement du fond, zoom à la molette, déplacement d\'un nœud', async (page) => {
  await addNode(page, 'Action', 200, 200);
  const transform = () => page.locator('.world').evaluate((w) => w.style.transform);
  const before = await transform();
  await page.mouse.move(700, 500);
  await page.mouse.down();
  await page.mouse.move(760, 540, { steps: 4 });
  await page.mouse.up();
  const panned = await transform();
  assert.notEqual(panned, before);
  await page.mouse.move(500, 400);
  await page.mouse.wheel(0, -200);
  assert.notEqual(await transform(), panned);
  const head = await page.locator('.node-action .node-head').boundingBox();
  const start = await page.locator('.node-action').boundingBox();
  await page.mouse.move(head.x + 30, head.y + 8);
  await page.mouse.down();
  await page.mouse.move(head.x + 130, head.y + 58, { steps: 4 });
  await page.mouse.up();
  const end = await page.locator('.node-action').boundingBox();
  assert.ok(end.x > start.x + 50 && end.y > start.y + 25);
});

// Le graphe de la table du widget (sans identifiant de ligne), une fois que son dernier état y est écrit.
const savedRows = async (page, done) => {
  await page.waitForFunction(done);
  return page.evaluate(() => window.__stub.store.rows.map(({ id, ...row }) => row));
};
const workflowSaved = (test) => `(() => { const row = window.__stub.store.rows.find((r) => r.Type === 'Workflow'); return Boolean(row) && (${test})(JSON.parse(row.Config)); })()`;

await scenario('E2E-11 sauvegarde automatique et rechargement du graphe', async (page) => {
  await buildFlow(page);
  const saved = await savedRows(page, workflowSaved('(graph) => graph.edges.length === 2'));
  const copy = await page.context().newPage();
  await copy.addInitScript((rows) => { window.__preloadRows = rows; }, saved);
  await routeApi(copy);
  await copy.goto(url);
  await copy.waitForSelector('.node-action');
  assert.equal(await copy.locator('.node').count(), 3);
  assert.equal(await copy.locator('.wire-group').count(), 2);
  await copy.waitForFunction(() => document.querySelector('#action-1-column') && document.querySelector('#action-1-column').value === 'Motif');
  assert.equal(await copy.locator('#action-1-value').inputValue(), 'clos');
});

await scenario('E2E-12 tables du document : accord demandé au démarrage, graphe et journal enregistrés', async (page) => {
  await page.waitForSelector('[role=dialog]');
  assert.match(await page.locator('.modal-title').innerText(), /Créer la table du widget/);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Créer la table', 'le focus est sur l\'action');
  await page.getByRole('button', { name: 'Créer la table' }).click();
  assert.deepEqual(await page.evaluate(() => Object.keys(window.__stub.docTables)), ['Automation_Store']);
  await buildFlow(page);
  await page.waitForFunction(() => window.__stub.store.rows.some((r) => r.Type === 'Workflow') && JSON.parse(window.__stub.store.rows.find((r) => r.Type === 'Workflow').Config).edges.length === 2);
  const row = await page.evaluate(() => window.__stub.store.rows.find((r) => r.Type === 'Workflow'));
  assert.equal(row.Type, 'Workflow');
  assert.equal(row.Table, 'Contacts');
  assert.match(row.Summary, /Déclencheur : modifiée \(Statut\) → Condition : Statut est égal à Clos → Action/);
  await activateAndClose(page);
  const log = await page.evaluate(() => window.__stub.store.rows.find((r) => r.Type === 'Log' && r.Event === 'update'));
  const toggle = await page.evaluate(() => window.__stub.store.rows.find((r) => r.Type === 'Log' && r.Event === 'activate'));
  assert.equal(toggle.Table, 'Contacts', 'l\'activation est tracée dans le journal');
  assert.deepEqual([log.Table, log.Event, log.Row, log.Result], ['Contacts', 'update', 1, 'success']);
}, { noTables: true });

await scenario('E2E-13 accord refusé : le widget marche sans tables, la question revient à l\'activation', async (page) => {
  await page.waitForSelector('[role=dialog]');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[role=dialog]').count(), 0);
  assert.deepEqual(await page.evaluate(() => Object.keys(window.__stub.docTables)), []);
  await buildFlow(page);
  await page.click('#toggle-active');
  await page.waitForSelector('[role=dialog]');
  await page.getByRole('button', { name: 'Ne pas créer' }).click();
  assert.equal(await page.locator('#open-tab-warning').isVisible(), true, 'activé malgré le refus');
  await page.click('#toggle-logs');
  assert.match(await page.locator('#log-list').innerText(), /Non enregistré : la table du widget/);
  assert.deepEqual(await page.evaluate(() => Object.keys(window.__stub.docTables)), []);
}, { noTables: true });

await scenario('E2E-14 le graphe du document est relu au démarrage, avec le journal', async (page) => {
  await buildFlow(page);
  await activateAndClose(page);
  await page.waitForTimeout(400);
  const tables = await page.evaluate(() => JSON.stringify(window.__stub.docTables));
  const copy = await page.context().newPage();
  await copy.addInitScript((saved) => { window.__restore = JSON.parse(saved); }, tables);
  await routeApi(copy, true, stubSource.replace('window.__stub = {', 'Object.assign(docTables, window.__restore || {}); window.__stub = {'));
  await copy.goto(url);
  await copy.waitForSelector('.node-action');
  assert.equal(await copy.locator('.node').count(), 3);
  assert.equal(await copy.locator('#toggle-active').innerText(), 'Désactiver', 'état actif relu');
  await copy.click('#toggle-logs');
  assert.match(await copy.locator('#log-list').innerText(), /modification ligne 1 : réussi/);
});

async function buildSelfUpdate(page) {
  await addNode(page, 'Déclencheur', 40, 120);
  await addNode(page, 'Action', 400, 120);
  await waitSchema(page);
  await pick(page, 'trigger-1-column', 'statut');
  await pick(page, 'action-1-column', 'statut');
  await page.fill('#action-1-value', 'Clos');
  await page.locator('.node-trigger .pin-out').click();
  await page.locator('.node-action .pin-in').click();
}

await scenario('E2E-15 anti-boucle précis : notre propre écriture ne redéclenche pas, la modification d\'une personne oui', async (page) => {
  await buildSelfUpdate(page);
  await page.click('#toggle-active');
  const pushStatus = (value) => page.evaluate((v) => window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: v }]), value);
  await pushStatus('Nouveau');
  await pushStatus('En cours');
  await page.waitForFunction(() => window.__stub.applied.length === 1);
  assert.deepEqual(await page.evaluate(() => window.__stub.applied[0]), ['UpdateRecord', 'Contacts', 1, { Statut: 'Clos' }]);
  await pushStatus('Clos');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.__stub.applied.length), 1, 'l\'écho de notre écriture est ignoré');
  await pushStatus('Nouveau');
  await page.waitForFunction(() => window.__stub.applied.length === 2);
}, { });

await scenario('E2E-16 exécution unique : l\'onglet prend le verrou, le libère à la désactivation', async (page) => {
  await buildFlow(page);
  await page.click('#toggle-active');
  const lock = () => page.evaluate(() => window.__stub.store.rows.find((r) => r.Type === 'Lock'));
  await page.waitForFunction(() => window.__stub.store.rows.some((r) => r.Type === 'Lock' && r.Config));
  assert.equal(await page.locator('#open-tab-warning').innerText().then((x) => /un autre onglet/.test(x)), false);
  await page.click('#toggle-active');
  await page.waitForFunction(() => window.__stub.store.rows.some((r) => r.Type === 'Lock' && r.Config === ''));
  assert.equal((await lock()).Config, '');
});

await scenario('E2E-17 un autre onglet exécute déjà : celui-ci reste en veille et n\'écrit rien', async (page) => {
  await buildFlow(page);
  await page.click('#toggle-active');
  await page.waitForFunction(() => /un autre onglet/.test(document.getElementById('open-tab-warning').textContent), null, { timeout: 8000 });
  await page.evaluate(() => window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: 'Nouveau' }]));
  await page.evaluate(() => window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: 'Clos' }]));
  await page.waitForTimeout(500);
  assert.deepEqual(await page.evaluate(() => window.__stub.applied), []);
}, { foreignLock: true });

await scenario('E2E-18 condition à deux vérifications (OU) et branche « sinon »', async (page) => {
  await buildFlow(page);
  await page.click('.node-condition .check-add');
  await pick(page, 'condition-1-column-2', 'montant');
  await pick(page, 'condition-1-operator-2', 'supérieur');
  await page.fill('#condition-1-value-2', '100');
  assert.equal(await page.locator('#condition-1-join').isDisabled(), false, 'le champ « Combiner » s\'active avec deux vérifications');
  await pick(page, 'condition-1-join', 'une au moins');
  await addNode(page, 'Action', 620, 390);
  await pick(page, 'action-2-type', 'ajouter');
  await pick(page, 'action-2-table', 'archive');
  await pick(page, 'action-2-column', 'motif');
  await page.fill('#action-2-value', 'autre');
  await page.locator('.node-condition .pin-out[data-branch=else]').click();
  await page.locator('#action-2-value').locator('xpath=ancestor::div[contains(@class,"node")]').locator('.pin-in').click();
  assert.equal(await page.locator('.wire-else').count(), 1);
  await page.click('#toggle-active');
  await push(page, { id: 1, Nom: 'A', Statut: 'Nouveau', Montant: 10 }, { id: 1, Nom: 'A', Statut: 'Ouvert', Montant: 500 });
  await page.waitForFunction(() => window.__stub.applied.length === 1);
  assert.deepEqual(await page.evaluate(() => window.__stub.applied[0]), ['AddRecord', 'Archive', null, { Motif: 'clos' }], 'OU : le montant suffit');
  await push(page, { id: 1, Nom: 'A', Statut: 'En cours', Montant: 5 });
  await page.waitForFunction(() => window.__stub.applied.length === 2);
  assert.deepEqual(await page.evaluate(() => window.__stub.applied[1]), ['AddRecord', 'Archive', null, { Motif: 'autre' }], 'faux : branche « sinon »');
  await page.click('#test-workflow');
  assert.match(await page.locator('.node-condition .node-state').innerText(), /sinon/);
});

await scenario('E2E-19 nœud Transformation : concaténation utilisée dans l\'action avec {nom}', async (page) => {
  await addNode(page, 'Déclencheur', 40, 120);
  await addNode(page, 'Transformation', 330, 120);
  await addNode(page, 'Action', 620, 120);
  await waitSchema(page);
  await pick(page, 'trigger-1-column', 'statut');
  assert.equal(await page.locator('#transform-1-b').isDisabled(), false);
  await page.fill('#transform-1-name', 'titre');
  await page.fill('#transform-1-a', '{Nom} / ');
  await page.fill('#transform-1-b', '{Statut}');
  await pick(page, 'transform-1-op', 'majuscules');
  assert.equal(await page.locator('#transform-1-b').isDisabled(), true, 'valeur B grisée pour une opération à une valeur');
  await pick(page, 'transform-1-op', 'accolé');
  await archiveAction(page, 'Fiche {titre}');
  await page.locator('.node-trigger .pin-out').click();
  await page.locator('.node-transform .pin-in').click();
  await page.locator('.node-transform .pin-out').click();
  await page.locator('.node-action .pin-in').click();
  await page.click('#toggle-active');
  await page.evaluate(() => window.__stub.pushRecords([{ id: 1, Nom: 'Ada', Statut: 'Nouveau' }]));
  await page.evaluate(() => window.__stub.pushRecords([{ id: 1, Nom: 'Ada', Statut: 'Clos' }]));
  await page.waitForFunction(() => window.__stub.applied.length === 1);
  assert.deepEqual(await page.evaluate(() => window.__stub.applied[0]), ['AddRecord', 'Archive', null, { Motif: 'Fiche Ada / Clos' }]);
});

await scenario('E2E-20 transformation incomplète : activation refusée avec la raison', async (page) => {
  await addNode(page, 'Déclencheur', 40, 120);
  await addNode(page, 'Transformation', 330, 120);
  await addNode(page, 'Action', 620, 120);
  await waitSchema(page);
  await pick(page, 'action-1-column', 'motif');
  await page.locator('.node-trigger .pin-out').click();
  await page.locator('.node-transform .pin-in').click();
  await page.locator('.node-transform .pin-out').click();
  await page.locator('.node-action .pin-in').click();
  await page.click('#toggle-active');
  assert.match(await page.locator('#log-list').innerText(), /il manque une valeur/);
});

await scenario('E2E-21 mise à jour d\'une ligne d\'une autre table repérée par une clé', async (page) => {
  await addNode(page, 'Déclencheur', 40, 120);
  await addNode(page, 'Action', 400, 60);
  await waitSchema(page);
  await pick(page, 'trigger-1-column', 'statut');
  await pick(page, 'action-1-table', 'archive');
  assert.equal(await page.locator('#action-1-matchValue').isDisabled(), true, 'valeur clé grisée tant que la colonne clé est vide');
  await pick(page, 'action-1-matchColumn', 'motif');
  assert.equal(await page.locator('#action-1-matchValue').isDisabled(), false);
  await page.fill('#action-1-matchValue', '{Nom}');
  await pick(page, 'action-1-column', 'source');
  await page.fill('#action-1-value', 'vu');
  await page.locator('.node-trigger .pin-out').click();
  await page.locator('.node-action .pin-in').click();
  await page.click('#toggle-active');
  await push(page, { id: 1, Nom: 'a', Statut: 'Nouveau' }, { id: 1, Nom: 'b', Statut: 'Clos' });
  await page.waitForFunction(() => window.__stub.applied.length === 1);
  assert.deepEqual(await page.evaluate(() => window.__stub.applied[0]), ['UpdateRecord', 'Archive', 2, { Source: 'vu' }]);
  await push(page, { id: 1, Nom: 'zzz', Statut: 'Nouveau' });
  await page.click('#toggle-logs');
  await page.waitForFunction(() => /Ligne introuvable dans Archive/.test(document.getElementById('log-list').innerText));
  assert.equal(await page.evaluate(() => window.__stub.applied.length), 1);
});

await scenario('E2E-22 mise à jour d\'une autre table sans clé : activation refusée', async (page) => {
  await addNode(page, 'Déclencheur', 40, 120);
  await addNode(page, 'Action', 400, 60);
  await waitSchema(page);
  await pick(page, 'action-1-table', 'archive');
  await pick(page, 'action-1-column', 'source');
  await page.locator('.node-trigger .pin-out').click();
  await page.locator('.node-action .pin-in').click();
  await page.click('#toggle-active');
  assert.match(await page.locator('#log-list').innerText(), /colonne qui repère la ligne/);
});

await scenario('E2E-23 nœud Lecture : un seuil lu dans une autre table sert dans la condition', async (page) => {
  await addNode(page, 'Déclencheur', 20, 100);
  await addNode(page, 'Lecture', 290, 100);
  await addNode(page, 'Condition', 560, 100);
  await addNode(page, 'Action', 830, 100);
  await waitSchema(page);
  await pick(page, 'trigger-1-column', 'statut');
  await page.fill('#lookup-1-name', 'seuil');
  await pick(page, 'lookup-1-table', 'archive');
  await pick(page, 'lookup-1-matchColumn', 'motif');
  await page.fill('#lookup-1-matchValue', '{Nom}');
  await pick(page, 'lookup-1-column', 'source');
  await pick(page, 'condition-1-column', 'montant');
  await pick(page, 'condition-1-operator', 'supérieur');
  await page.fill('#condition-1-value', '{seuil}');
  await archiveAction(page, 'dépassé {seuil}');
  for (const [from, to] of [['trigger', 'lookup'], ['lookup', 'condition'], ['condition', 'action']]) {
    await page.locator(`.node-${from} .pin-out[data-branch=then]`).click();
    await page.locator(`.node-${to} .pin-in`).click();
  }
  await page.click('#toggle-active');
  await push(page, { id: 1, Nom: 'a', Statut: 'Nouveau', Montant: 20 }, { id: 1, Nom: 'a', Statut: 'Clos', Montant: 20 });
  await page.waitForFunction(() => window.__stub.applied.length === 1);
  assert.deepEqual(await page.evaluate(() => window.__stub.applied[0]), ['AddRecord', 'Archive', null, { Motif: 'dépassé 10' }]);
  await push(page, { id: 1, Nom: 'b', Statut: 'Nouveau', Montant: 20 });
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.__stub.applied.length), 1, 'seuil de b = 500 : 20 ne le dépasse pas');
}, { viewport: { width: 1400, height: 800 } });

await scenario('E2E-24 déclencheur sur une ligne précise : les autres lignes sont ignorées', async (page) => {
  await addNode(page, 'Déclencheur', 40, 100);
  await addNode(page, 'Action', 400, 100);
  await waitSchema(page);
  await pick(page, 'trigger-1-column', 'statut');
  assert.equal(await page.locator('#trigger-1-targetValue').isDisabled(), true, 'valeur clé grisée sans colonne clé');
  await pick(page, 'trigger-1-targetColumn', 'nom');
  await page.fill('#trigger-1-targetValue', 'Ada');
  await archiveAction(page, 'vu');
  await page.locator('.node-trigger .pin-out').click();
  await page.locator('.node-action .pin-in').click();
  await pick(page, 'trigger-1-action', 'créée');
  assert.equal(await page.locator('#trigger-1-targetColumn').isDisabled(), true, 'ligne précise grisée pour une création');
  await page.click('#toggle-active');
  assert.match(await page.locator('#log-list').innerText(), /ne s'applique qu'à une modification/);
  await pick(page, 'trigger-1-action', 'modifiée');
  await page.click('#toggle-active');
  const pushView = (records) => page.evaluate((r) => window.__stub.pushRecords(r), records);   // toutes les lignes de la vue à la fois
  await pushView([{ id: 1, Nom: 'Ada', Statut: 'a' }, { id: 2, Nom: 'Bob', Statut: 'a' }]);
  await pushView([{ id: 1, Nom: 'Ada', Statut: 'b' }, { id: 2, Nom: 'Bob', Statut: 'b' }]);
  await page.waitForFunction(() => window.__stub.applied.length >= 1);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.__stub.applied.length), 1, 'seule la ligne Ada déclenche');
});

await scenario('E2E-25 test à blanc sur la ligne sélectionnée dans Grist', async (page) => {
  await buildFlow(page);
  await page.evaluate(() => {
    window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: 'Nouveau' }, { id: 2, Nom: 'B', Statut: 'Clos' }]);
    window.__stub.pushRecord({ id: 2, Nom: 'B', Statut: 'Clos' });
  });
  await page.click('#test-workflow');
  await page.click('#toggle-logs');
  assert.match(await page.locator('#log-list li').first().innerText(), /Dry-run ligne 2 : réussi/, 'la ligne sélectionnée (2), pas la première');
  assert.deepEqual(await page.evaluate(() => window.__stub.applied), []);
});

await scenario('E2E-26 historique par pages : les plus récentes d\'abord, « plus anciennes » à la demande', async (page) => {
  await page.click('#toggle-logs');
  await page.waitForFunction(() => document.querySelectorAll('#log-list li').length >= 20);
  const entries = () => page.locator('#log-list li', { hasText: 'modification ligne' });
  assert.equal(await entries().count(), 20);
  assert.match(await entries().first().innerText(), /ligne 25 : réussi \(moi@exemple.fr\)/, 'la plus récente en haut');
  assert.equal(await page.locator('#logs-more').isVisible(), true);
  await page.click('#logs-more');
  await page.waitForFunction(() => document.querySelectorAll('#log-list li').length >= 25);
  assert.equal(await entries().count(), 25);
  assert.match(await entries().last().innerText(), /ligne 1 : réussi/, 'la plus ancienne en bas');
  assert.equal(await page.locator('#logs-more').isVisible(), false, 'plus rien à charger');
}, { preloadLogs: 25 });

// GFS (guide des apps, 1.1) : règle 3, un contenu que cette version ne lit pas reste intact ; règle 4, la table du document n'est créée ni utilisée de travers ; règle 12, charte.
const newerGraph = JSON.stringify({ version: 4, active: true, nodes: [{ id: 'boucle-1', type: 'boucle', x: 0, y: 0, config: {} }], edges: [], vue: { zoom: 2 } });
const readableGraph = JSON.stringify({ version: 3, active: false, nodes: [{ id: 'trigger-1', type: 'trigger', x: 40, y: 120, config: { action: 'update', column: 'Statut', targetColumn: '', targetValue: '' } }], edges: [] });

await scenario('E2E-27 workflow d\'une version plus récente dans les réglages de la vue : conservé tel quel, rien n\'est écrit', async (page) => {
  await page.waitForSelector('#locked:not([hidden])');
  assert.match(await page.locator('#locked h2').innerText(), /Workflow conservé tel quel/);
  for (const id of ['add-node', 'test-workflow', 'toggle-active']) assert.equal(await isGreyed(page, '#' + id), true, `${id} est grisé, pas masqué`);
  assert.equal(await page.locator('#canvas').evaluate((element) => element.inert), true, 'le canevas ne reçoit ni clic ni focus');
  await page.click('#toggle-logs');
  assert.match(await page.locator('#log-list').innerText(), /Configuration illisible : elle est conservée telle quelle/);
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => window.__stub.options.workflow), newerGraph, 'les réglages de la vue sont intacts');
  assert.deepEqual(await page.evaluate(() => window.__stub.store.rows), [], 'rien n\'est écrit dans le document');
}, { init: { __preloadOptions: { workflow: newerGraph } } });

await scenario('E2E-28 workflow illisible dans la table du widget : conservé tel quel, la ligne n\'est pas touchée', async (page) => {
  await page.waitForSelector('#locked:not([hidden])');
  await page.click('#toggle-logs');
  assert.match(await page.locator('#log-list').innerText(), /Configuration illisible/);
  await page.waitForTimeout(700);
  await assertUntouched(page, 'même contenu, aucune ligne ajoutée (ni verrou)');
}, { init: { __preloadRows: [{ Type: 'Workflow', Table: 'Contacts', Active: true, Version: 4, Config: newerGraph }] } });

await scenario('E2E-29 le graphe du document passe avant des réglages de vue illisibles', async (page) => {
  await page.waitForSelector('.node-trigger');
  assert.equal(await page.locator('#locked').isVisible(), false);
  assert.equal(await page.locator('#toggle-active').getAttribute('aria-disabled'), null);
  assert.equal(await page.locator('#canvas').evaluate((element) => element.inert), false);
}, { init: { __preloadOptions: { workflow: newerGraph }, __preloadRows: [{ Type: 'Workflow', Table: 'Contacts', Config: readableGraph }] } });

await scenario('E2E-30 table dont le nom ne diffère que par la casse : aucune question, aucune création, la raison est dite', async (page) => {
  await page.click('#toggle-logs');
  await page.waitForFunction(() => /déjà une table « automation_store »/.test(document.querySelector('#log-list').innerText));
  assert.equal(await page.locator('[role=dialog]').count(), 0, 'pas de question : la création est impossible');
  await buildFlow(page);
  await page.click('#toggle-active');
  assert.equal(await page.locator('[role=dialog]').count(), 0);
  assert.match(await page.locator('#log-list').innerText(), /Non enregistré : la table du widget/);
  await page.waitForFunction(() => window.__stub.options.workflow && JSON.parse(window.__stub.options.workflow).edges.length === 2);
  assert.deepEqual(await page.evaluate(() => Object.keys(window.__stub.docTables)), ['automation_store'], 'rien n\'a été créé');
}, { noTables: true, init: { __preloadTables: { automation_store: ['Nom'] } } });

await scenario('E2E-31 table du widget sans les colonnes attendues : non utilisée, rien n\'y est écrit', async (page) => {
  await page.click('#toggle-logs');
  await page.waitForFunction(() => /La table Automation_Store du document n'a pas les colonnes attendues \(Config, Event, Result\)/.test(document.querySelector('#log-list').innerText));
  assert.equal(await page.locator('[role=dialog]').count(), 0);
  await buildFlow(page);
  await page.click('#toggle-active');
  await page.waitForFunction(() => window.__stub.options.workflow && JSON.parse(window.__stub.options.workflow).edges.length === 2);
  assert.equal(await page.locator('#open-tab-warning').isVisible(), true, 'activé quand même : le graphe reste dans les réglages de la vue');
  await page.waitForTimeout(500);
  assert.deepEqual(await page.evaluate(() => window.__stub.store.rows), [], 'aucune écriture dans la table incomplète');
}, { noTables: true, init: { __preloadTables: { Automation_Store: ['Type', 'Table', 'Date', 'Active', 'Version', 'Summary', 'Detail'] } } });

await scenario('E2E-32 test à blanc : l\'action est signalée par l\'accent bleu de la charte (bandeau doux, trait plein), plus en vert, et sans bleu plein : celui-là est à « Activer »', async (page) => {
  await buildFlow(page);
  await page.evaluate(() => {
    window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: 'Clos' }]);
    window.__stub.pushRecord({ id: 1, Nom: 'A', Statut: 'Clos' });
  });
  await page.click('#test-workflow');
  await page.waitForSelector('.trace-action .node-state');
  const colors = await page.evaluate(() => {
    const state = getComputedStyle(document.querySelector('.trace-action .node-state'));
    return { background: state.backgroundColor, color: state.color, border: getComputedStyle(document.querySelector('.trace-action')).borderTopColor };
  });
  // Consigne 035 : un seul bleu plein par écran, à l'action (« Activer ») ; le bandeau de l'action est donc le bleu doux de la charte, son encre et son trait en accent.
  assert.deepEqual(colors, { background: 'rgb(232, 240, 254)', color: 'rgb(37, 88, 196)', border: 'rgb(47, 111, 237)' });
});

await scenario('E2E-33 les couches gardent leur ordre grâce aux jetons --z-*', async (page) => {
  await page.click('#toggle-logs');
  await page.click('#open-settings');
  await page.waitForSelector('.modal');
  const z = (selector) => page.evaluate((s) => getComputedStyle(document.querySelector(s)).zIndex, selector);
  assert.deepEqual([await z('.stage-cover'), await z('.logs'), await z('.modal')], ['20', '40', '2000'], 'voile < journal < fenêtre');
});

await scenario('E2E-34 modification faite pendant le démarrage, avant la découverte d\'un contenu illisible : il n\'est pas écrasé', async (page) => {
  await addNode(page, 'Déclencheur', 40, 120);
  await page.waitForSelector('#locked:not([hidden])');
  await page.waitForTimeout(1500);
  await assertUntouched(page, 'la ligne illisible est intacte');
}, { init: { __fetchDelay: 400, __preloadRows: [{ Type: 'Workflow', Table: 'Contacts', Active: true, Version: 4, Config: newerGraph }] } });

await scenario('E2E-35 contenu du document illisible, graphe actif dans les réglages de la vue : rien ne s\'exécute à sa place', async (page) => {
  await buildFlow(page);
  await page.click('#toggle-active');
  // Un graphe actif ne va plus dans les réglages de la vue quand la table est là : il y est mis comme l'aurait laissé une version plus ancienne.
  const saved = (await savedRows(page, workflowSaved('(graph) => graph.active === true'))).find((row) => row.Type === 'Workflow').Config;
  const copy = await page.context().newPage();
  await copy.addInitScript((init) => Object.assign(window, init), { __preloadOptions: { workflow: saved }, __preloadRows: [{ Type: 'Workflow', Table: 'Contacts', Active: true, Version: 4, Config: newerGraph }] });
  await routeApi(copy);
  await copy.goto(url);
  await copy.waitForSelector('#locked:not([hidden])');
  assert.equal(await copy.locator('.node').count(), 0, 'le graphe des réglages de la vue n\'est plus affiché');
  assert.equal(await copy.locator('#open-tab-warning').isVisible(), false, 'rien n\'est actif');
  await push(copy, { id: 1, Nom: 'A', Statut: 'Nouveau' }, { id: 1, Nom: 'A', Statut: 'Clos' });
  await copy.waitForTimeout(1500);
  assert.deepEqual(await copy.evaluate(() => window.__stub.applied), [], 'aucune écriture dans Archive');
  const rows = await copy.evaluate(() => window.__stub.store.rows);
  assert.deepEqual(rows.map((row) => [row.Type, row.Config]), [['Workflow', newerGraph]], 'ni verrou ni journal ajoutés, la ligne illisible est intacte');
});

/* ---------- App hébergée par GFS (consignes 003 et 006) ----------
   Un faux GFS (tests/e2e/gfs-host.html) ouvre l'app dans un cadre isolé comme chez GFS, lui rend le contexte et lui envoie des événements, comme le ferait GFS. */
// La version que le relais dit à GFS : la constante du kit (`KIT_VERSION`, js/violations-message.js), pas le `package.json` du kit. Au commit 122a1ee (0.44.0) la constante disait encore « 0.42.0 » (le kit ne l'a avancée qu'à la 0.45.0), à 1eb83c1 elle dit « 0.52.0 » ;
// le test lit donc ce que le relais envoie vraiment.
const KIT_VERSION = /KIT_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(root, 'kit/js/violations-message.js'), 'utf8'))[1];
const POP = JSON.parse(fs.readFileSync(path.join(root, 'kit/test/ambiance-exemple.json'), 'utf8'));   // l'ambiance Pop, message d'exemple du kit
const SMALL = { width: 700, height: 400 };
// La barre telle que GFS la mesure à 700 × 400 (consigne 003) : 124 × 34 à 4 px du bord et centrée, la zone en ajoute 4 autour.
const BARS = {
  haut: { bord: 'haut', epaisseur: 42, zone: { x: 284, y: 0, largeur: 132, hauteur: 42 } },
  bas: { bord: 'bas', epaisseur: 42, zone: { x: 284, y: 358, largeur: 132, hauteur: 42 } },
  gauche: { bord: 'gauche', epaisseur: 42, zone: { x: 0, y: 134, largeur: 42, hauteur: 132 } },
  droite: { bord: 'droite', epaisseur: 42, zone: { x: 658, y: 134, largeur: 42, hauteur: 132 } },
};
const send = (page, nom, data) => page.evaluate((message) => window.hote.event(message.nom, message.data), { nom, data });
// Deux images passées : la mesure de keep-clear.js (une image après le changement du DOM) est faite.
const settled = (app) => app.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
// Ce que l'app doit laisser libre : la barre d'outils, le journal, les menus et listes, les bulles, les fenêtres, l'avertissement.
const KEPT_CLEAR = '.app-header h1, .app-header button, .logs, .add-menu, .ss-panel, .canvas-connect-hint, .modal-box, .warning';
const covering = (app, zone) => app.evaluate(({ zone, selector }) => {
  const hits = [];
  for (const element of document.querySelectorAll(selector)) {
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height || getComputedStyle(element).visibility === 'hidden') continue;
    // Un recouvrement de moins d'un demi-pixel n'en est pas un (arrondis du navigateur).
    if (box.left < zone.x + zone.largeur - 0.5 && zone.x + 0.5 < box.right && box.top < zone.y + zone.hauteur - 0.5 && zone.y + 0.5 < box.bottom) hits.push(element.id || element.className || element.tagName);
  }
  return hits;
}, { zone, selector: KEPT_CLEAR });
const insideFrame = (app, selector) => app.evaluate((s) => {
  const box = document.querySelector(s).getBoundingClientRect();
  return box.left >= 0 && box.top >= 0 && box.right <= document.documentElement.clientWidth && box.bottom <= document.documentElement.clientHeight;
}, selector);
const look = (app) => app.evaluate(() => {
  const style = (selector) => getComputedStyle(document.querySelector(selector));
  return {
    page: style('body').backgroundColor, wash: style('body').backgroundImage !== 'none',
    card: style('.node').backgroundColor, cardHead: style('.node-head').backgroundColor,
    nodeBorder: style('.node').borderTopColor, nodeRadius: style('.node').borderTopLeftRadius,
    activate: style('#toggle-active').backgroundColor, activateText: style('#toggle-active').color,
  };
});

// Les textes visibles dont le contraste avec leur fond est sous 4,5:1 (le fond : celui de l'élément, ou des parents composés jusqu'à un fond plein ; un dégradé, chacune de ses couleurs).
const unreadable = (app) => app.evaluate(() => {
  const parse = (value) => { const m = value.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
  const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const luminance = ({ r, g, b }) => { const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (high + 0.05) / (low + 0.05); };
  const weak = [];
  for (const element of document.querySelectorAll('body *')) {
    const text = [...element.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('');
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (!text || !box.width || !box.height || style.visibility === 'hidden') continue;
    let back = { r: 255, g: 255, b: 255, a: 1 };
    let stops = null;
    const chain = [];
    for (let n = element; n; n = n.parentElement) chain.unshift(n);
    for (const n of chain) {
      const s = getComputedStyle(n);
      const color = parse(s.backgroundColor);
      if (color && color.a > 0) back = over(color, back);
      if (n !== document.documentElement && n !== document.body && /gradient/.test(s.backgroundImage)) stops = [...s.backgroundImage.matchAll(/rgba?\([^)]+\)/g)].map((m) => over(parse(m[0]), back));
    }
    const lowest = Math.min(...(stops || [back]).map((b) => ratio(over(parse(style.color), b), b)));
    if (lowest < 4.5) weak.push(`${element.tagName.toLowerCase()} « ${text.slice(0, 24)} » ${lowest.toFixed(2)}`);
  }
  return weak;
});

await scenario('E2E-36 hébergée par GFS sans ambiance ni barre : l\'app a demandé le contexte et garde ses couleurs et sa disposition', async (page, app) => {
  // Tout ce que l'app dit à GFS : la demande du contexte et l'annonce de son relais des appels bloqués (consigne 024, sans réponse attendue), rien d'autre (SECURITY.md : aucune donnée du document ne part par ce lien).
  const said = await page.evaluate(() => window.hote.received());
  assert.deepEqual(said.map((m) => `${m.type}:${m.nom}`), ['appel:contexte', 'appel:securite']);
  assert.deepEqual(said[1].args, { quoi: 'relais', kit: KIT_VERSION });
  assert.equal('id' in said[1], false, 'un appel sans id : GFS n\'a rien à répondre');
  assert.equal(await app.evaluate(() => document.documentElement.hasAttribute('data-gfs-pending')), false, 'l\'attente est levée');
  assert.equal(await app.evaluate(() => 'gfsBar' in document.documentElement.dataset), false, 'pas de barre');
  await addNode(page, 'Déclencheur', 40, 120);
  await app.waitForSelector('.node');
  assert.deepEqual(await look(app), {
    page: 'rgb(244, 246, 250)', wash: false, card: 'rgb(255, 255, 255)', cardHead: 'rgb(232, 240, 254)', nodeBorder: 'rgb(195, 202, 214)', nodeRadius: '8px',
    activate: 'rgb(47, 111, 237)', activateText: 'rgb(255, 255, 255)',   // le bouton plein du kit (`.gf-btn-primary`) : --accent-solid, le bleu de la charte
  });
  await shot(page, 'seule-700x400');
}, { host: { context: { langue: 'fr', barre: null, ambiance: null } }, viewport: SMALL });

await scenario('E2E-37 ambiance Pop de GFS (message d\'exemple du kit) : les feuilles suivent les jetons, clair puis sombre ; null rend les couleurs de l\'app', async (page, app) => {
  await addNode(page, 'Déclencheur', 40, 120);
  await app.waitForSelector('.node');
  assert.deepEqual(await look(app), {
    page: 'rgb(234, 233, 255)', wash: true, card: 'rgb(255, 255, 255)', cardHead: 'rgb(238, 237, 255)', nodeBorder: 'rgb(197, 195, 237)', nodeRadius: '14px',
    activate: 'rgb(109, 79, 214)', activateText: 'rgb(255, 255, 255)',   // le bouton plein du kit prend --accent-solid (le violet de Pop) ; son dégradé --fill, le kit ne le lit pas (demandé à GFS)
  }, 'Pop clair');
  await shot(page, 'pop-clair');
  assert.deepEqual(await unreadable(app), [], 'Pop clair : chaque texte garde 4,5:1');
  await app.evaluate(() => Theme.set('dark'));
  await app.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(22, 19, 42)');
  const dark = await look(app);
  assert.deepEqual([dark.page, dark.card, dark.cardHead, dark.nodeBorder], ['rgb(22, 19, 42)', 'rgb(34, 31, 57)', 'rgb(50, 44, 86)', 'rgb(83, 77, 129)'], 'Pop sombre : le fond, une carte, son bandeau, son trait');
  await shot(page, 'pop-sombre');
  assert.deepEqual(await unreadable(app), [], 'Pop sombre : chaque texte garde 4,5:1');
  await app.click('#open-settings');
  await app.waitForSelector('.modal-box');
  assert.deepEqual(await unreadable(app), [], 'Pop sombre, fenêtre des réglages : chaque texte garde 4,5:1');
  await page.keyboard.press('Escape');
  await app.waitForSelector('.modal', { state: 'detached' });
  await send(page, 'ambiance', { ambiance: null });
  await app.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(23, 27, 35)');
  assert.deepEqual(await look(app), {
    page: 'rgb(23, 27, 35)', wash: false, card: 'rgb(30, 36, 48)', cardHead: 'rgb(36, 50, 75)', nodeBorder: 'rgb(70, 81, 102)', nodeRadius: '8px', activate: 'rgb(47, 111, 237)', activateText: 'rgb(255, 255, 255)',
  }, 'ambiance retirée : les couleurs sombres de l\'app');
  await app.evaluate(() => Theme.set('light'));
  await app.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(244, 246, 250)');
  await send(page, 'ambiance', { ambiance: POP });
  await app.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(234, 233, 255)');
}, { host: { context: { langue: 'fr', barre: null, ambiance: POP } }, viewport: SMALL });

await scenario('E2E-38 barre en haut : la barre d\'outils se partage autour de la zone, rien ne la recouvre ni ne déborde, en français et en anglais', async (page, app) => {
  assert.equal(await app.evaluate(() => document.documentElement.dataset.gfsBar), 'haut');
  for (const language of ['fr', 'en']) {
    await app.evaluate((value) => I18n.set(value), language);
    await settled(app);
    assert.deepEqual(await covering(app, BARS.haut.zone), [], `rien ne recouvre la zone (${language})`);
    assert.equal(await app.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `pas de défilement horizontal (${language})`);
    for (const id of ['add-node', 'test-workflow', 'toggle-active', 'toggle-logs', 'open-settings']) assert.equal(await insideFrame(app, `#${id}`), true, `#${id} reste dans le cadre (${language})`);
    await shot(page, `haut-${language}`);
  }
}, { host: { context: { langue: 'fr', barre: BARS.haut, ambiance: POP } }, viewport: SMALL });

await scenario('E2E-39 barre en bas : le journal ouvert quitte la zone vers le haut et reste dans le cadre', async (page, app) => {
  await app.click('#toggle-logs');
  await app.waitForSelector('#logs:not([hidden])');
  await settled(app);
  assert.deepEqual(await covering(app, BARS.bas.zone), []);
  assert.equal(await insideFrame(app, '#logs'), true, 'le journal reste dans le cadre');
  await shot(page, 'bas-journal');
  await app.click('#toggle-logs');
  await app.waitForSelector('#logs', { state: 'hidden' });
  await settled(app);
  assert.equal(await app.evaluate(() => document.querySelector('#logs').style.translate), '', 'refermé, plus rien n\'est décalé');
}, { host: { context: { langue: 'fr', barre: BARS.bas, ambiance: POP } }, viewport: SMALL });

for (const [edge, point] of Object.entries({ haut: [300, 80], bas: [300, 340], gauche: [10, 200], droite: [690, 200] })) {
  await scenario(`E2E-40 barre ${edge === 'haut' || edge === 'bas' ? 'en ' : 'à '}${edge} : le menu d'ajout et la fenêtre des réglages se posent dans la zone libre`, async (page, app) => {
    const { zone } = BARS[edge];
    await page.mouse.click(point[0], point[1], { button: 'right' });
    await app.waitForSelector('.ss-panel');
    await settled(app);
    assert.deepEqual(await covering(app, zone), [], 'le menu d\'ajout');
    assert.equal(await insideFrame(app, '.ss-panel'), true, 'le menu reste dans le cadre');
    await shot(page, `${edge}-menu`);
    await page.keyboard.press('Escape');
    await app.click('#open-settings');
    await app.waitForSelector('.modal-box');
    await settled(app);
    assert.deepEqual(await covering(app, zone), [], 'la fenêtre des réglages');
    assert.equal(await insideFrame(app, '.modal-box'), true, 'la fenêtre reste dans le cadre');
    await shot(page, `${edge}-reglages`);
  }, { host: { context: { langue: 'fr', barre: BARS[edge], ambiance: POP } }, viewport: SMALL });
}

await scenario('E2E-41 la barre change en cours de route (haut, bas, plus rien) : l\'app suit sans se recharger', async (page, app) => {
  const header = () => app.evaluate(() => document.querySelector('.app-header').getBoundingClientRect().height);
  const alone = await header();
  await send(page, 'barre', { barre: BARS.haut });
  await app.waitForFunction(() => document.documentElement.dataset.gfsBar === 'haut');
  await send(page, 'barre', { barre: BARS.bas });
  await app.waitForFunction(() => document.documentElement.dataset.gfsBar === 'bas');
  await app.click('#toggle-logs');
  await settled(app);
  assert.deepEqual(await covering(app, BARS.bas.zone), [], 'barre en bas, journal ouvert');
  await send(page, 'barre', { barre: BARS.gauche });
  await app.waitForFunction(() => document.documentElement.dataset.gfsBar === 'gauche');
  await settled(app);
  assert.deepEqual(await covering(app, BARS.gauche.zone), [], 'barre à gauche');
  await send(page, 'barre', { barre: null });
  await app.waitForFunction(() => !('gfsBar' in document.documentElement.dataset));
  await settled(app);
  assert.equal(await header(), alone, 'la barre d\'outils reprend sa place');
  assert.equal(await app.evaluate(() => document.querySelector('#logs').style.translate), '', 'le journal aussi');
  assert.equal(await app.evaluate(() => document.documentElement.style.getPropertyValue('--gfs-zone-x')), '', 'rien ne reste posé sur <html>');
}, { host: { context: { langue: 'fr', barre: null, ambiance: null } }, viewport: SMALL });

for (const edge of ['haut', 'bas']) {
  // Un cadre bas (700 × 300) : la fenêtre des réglages, centrée, recouvrirait la zone ; elle se place dans le reste du cadre.
  const bar = { bord: edge, epaisseur: 42, zone: { x: 284, y: edge === 'haut' ? 0 : 258, largeur: 132, hauteur: 42 } };
  await scenario(`E2E-42 barre ${edge === 'haut' ? 'en haut' : 'en bas'}, cadre de 700 × 300 : la fenêtre des réglages, trop haute pour tenir à côté de la zone, se réduit et se place dans le reste du cadre`, async (page, app) => {
    await app.click('#open-settings');
    await app.waitForSelector('.modal-box');
    await settled(app);
    assert.deepEqual(await covering(app, bar.zone), [], 'la fenêtre ne recouvre pas la zone');
    assert.equal(await insideFrame(app, '.modal-box'), true, 'la fenêtre reste dans le cadre');
    assert.equal(await app.evaluate((side) => document.querySelector('.modal').style.getPropertyValue(`--gfs-pad-${side}`), edge === 'haut' ? 'top' : 'bottom'), '42px', 'le voile laisse la place de la barre de son côté');
    await shot(page, `${edge}-reglages-bas`);
    await page.keyboard.press('Escape');
    await app.waitForSelector('.modal', { state: 'detached' });
    await app.click('#open-settings');
    await app.waitForSelector('.modal-box');
    assert.equal(await app.evaluate(() => document.documentElement.clientHeight), 300);
  }, { host: { context: { langue: 'fr', barre: bar, ambiance: null } }, viewport: { width: 700, height: 300 } });
}

await scenario('E2E-43 barre à gauche, canevas dézoomé : la liste d\'un nœud placé sous la barre s\'en écarte du juste nécessaire (l\'échelle du canevas est comptée)', async (page, app) => {
  await addNode(page, 'Déclencheur', 40, 120);
  await app.waitForSelector('.node');
  for (let i = 0; i < 8; i += 1) await page.mouse.wheel(0, 100).then(() => page.mouse.move(400 + i, 320));   // dézoome vers 0,5 environ
  await settled(app);
  const scale = await app.evaluate(() => { const node = document.querySelector('.node'); return node.getBoundingClientRect().width / node.offsetWidth; });
  assert.ok(scale < 0.8, `le canevas est dézoomé (${scale})`);
  // Fait glisser le fond pour que le bouton de la liste soit sous la barre.
  const button = await app.locator('.node .ss-button').first().boundingBox();
  const from = { x: 450, y: 360 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 4 - button.x, from.y + 190 - button.y, { steps: 6 });
  await page.mouse.up();
  await app.locator('.node .ss-button').first().click();
  await app.waitForSelector('.ss-panel:not([hidden])');
  await settled(app);
  const moved = await app.evaluate(() => document.querySelector('.ss-panel:not([hidden])').style.translate);
  assert.notEqual(moved, '', 'la liste a été décalée');
  assert.deepEqual(await covering(app, BARS.gauche.zone), [], 'la liste ne recouvre plus la zone');
  const edge = await app.evaluate(() => document.querySelector('.ss-panel:not([hidden])').getBoundingClientRect().left);
  assert.ok(edge >= 41.5 && edge < 43, `elle touche la zone sans s'en éloigner de plus d'un pixel (${edge})`);
  await shot(page, 'gauche-liste-dezoome');
}, { host: { context: { langue: 'fr', barre: BARS.gauche, ambiance: null } }, viewport: SMALL });

await scenario('E2E-44 le kit manque (copie du dépôt sans ses sous-modules) : l\'app s\'ouvre quand même, avec ses couleurs, une fois le garde-fou de 2 s passé', async (page, app) => {
  assert.equal(await app.evaluate(() => document.documentElement.hasAttribute('data-gfs-pending')), false, 'l\'attente est levée');
  assert.equal((await app.evaluate(() => getComputedStyle(document.body).backgroundColor)), 'rgb(244, 246, 250)', 'les couleurs de l\'app');
  await app.click('#add-node');
  await app.waitForSelector('.ss-panel');
}, { host: { context: { langue: 'fr', barre: BARS.haut, ambiance: POP }, fallback: true }, viewport: SMALL, blocked: ['**/kit/js/gfs-link.js'], tolerated: [/gfs-link/i, /ERR_FAILED/, /Failed to fetch/i, /module/i] });

/* ---------- Le widget seul dans Grist : ce que Grist accorde et pose (pré-alpha publique) ---------- */

// Un workflow actif complet (déclencheur -> action), tel qu'enregistré dans la table du widget.
const activeFlow = JSON.stringify({ version: 3, active: true, nodes: [
  { id: 'trigger-1', type: 'trigger', x: 40, y: 120, config: { action: 'update', column: 'Statut', targetColumn: '', targetValue: '' } },
  { id: 'action-1', type: 'action', x: 330, y: 120, config: { type: 'AddRecord', table: 'Archive', matchColumn: '', matchValue: '', column: 'Motif', value: 'vu' } },
], edges: [{ from: 'trigger-1', to: 'action-1' }] });
const activeRows = [{ Type: 'Workflow', Table: 'Contacts', Active: true, Version: 3, Config: activeFlow }];
const FR = { openTab: 'Automation active : elle ne s\'exécute que tant que cette vue reste ouverte dans votre navigateur, y compris si la vue du widget est réduite.', otherTab: 'Automation active : un autre onglet l\'exécute pour le moment, celui-ci prend le relais s\'il se ferme.' };

await scenario('E2E-45 le thème que Grist pose ne déclenche aucune erreur de politique de sécurité, l\'app en « système » prend son mode, et les contrôles natifs gardent le thème de l\'app (jamais le style en ligne de Grist)', async (page) => {
  await page.waitForFunction(() => document.documentElement.dataset.gristAppearance === 'dark');
  assert.equal(await page.evaluate(() => document.getElementById('grist-theme').tagName), 'TEMPLATE', 'Grist écrit dans l\'élément inerte de la page');
  assert.equal(await page.evaluate(() => document.querySelectorAll('style').length), 0, 'aucune balise <style> créée');
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('color-scheme')), 'dark', 'Grist pose bien son mode en style en ligne');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark', 'le navigateur est en clair, Grist en sombre : « système » prend le mode de Grist');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark', 'les contrôles natifs suivent le mode de l\'app');
  await page.click('#open-settings');
  await page.getByRole('button', { name: 'Clair' }).click();
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'light', 'l\'app en clair garde des contrôles clairs, quoi que Grist écrive en style en ligne');
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('color-scheme')), 'dark', 'le style en ligne de Grist est resté tel quel');
}, { init: { __gristAppearance: 'dark' }, colorScheme: 'light' });

await scenario('E2E-46 accès complet pas encore accordé dans Grist : le widget le dit à la place du canevas, ne lit ni n\'écrit rien, et ne pose aucune question', async (page) => {
  await page.waitForSelector('#access-needed:not([hidden])');
  assert.equal(await page.locator('#access-needed h2').innerText(), 'Le widget a besoin de l\'accès complet au document');
  assert.match(await page.locator('#access-needed').innerText(), /Accepter/);
  for (const id of ['add-node', 'test-workflow', 'toggle-active']) assert.equal(await isGreyed(page, '#' + id), true, id);
  assert.equal(await page.evaluate(() => document.getElementById('canvas').inert), true);
  await page.waitForTimeout(500);
  assert.deepEqual(await page.evaluate(() => window.__stub.calls), { ready: 1 }, 'grist.ready seul : Grist montre alors sa demande d\'accès');
  assert.equal(await page.locator('.modal').count(), 0, 'pas de question de table');
}, { query: '?access=none&readonly=false', noTables: true });

await scenario('E2E-47 lecture seule : le workflow se voit, se déplace et se teste ; rien ne s\'écrit, rien ne s\'exécute, même au bout du battement de 6 s', async (page) => {
  await page.waitForSelector('.node-action');
  assert.equal(await page.locator('#read-only-notice').isVisible(), true);
  assert.equal(await page.locator('#open-tab-warning').isVisible(), false, 'cet onglet n\'exécute pas : pas de bandeau d\'exécution');
  assert.equal(await isGreyed(page, '#add-node'), true);
  assert.equal(await isGreyed(page, '#toggle-active'), true);
  assert.equal(await page.locator('#test-workflow').getAttribute('aria-disabled'), null, 'Tester reste');
  assert.equal(await page.locator('.node input:not([disabled]), .node select:not([disabled]), .node button:not([disabled]):not([aria-disabled="true"])').count(), 0, 'les champs, broches et boutons des nœuds sont grisés');
  assert.equal(await page.locator('.node button.gf-btn:not([aria-disabled="true"])').count(), 0, 'les boutons des nœuds sont grisés comme le kit le veut (aria-disabled), pas désactivés');
  await page.mouse.click(700, 500, { button: 'right' });
  assert.equal(await page.locator('.add-menu').count(), 0, 'pas de menu d\'ajout');
  const before = await page.locator('.node-action').boundingBox();
  const head = await page.locator('.node-action .node-head').boundingBox();
  await page.mouse.move(head.x + 20, head.y + 8);
  await page.mouse.down();
  await page.mouse.move(head.x + 120, head.y + 80, { steps: 4 });
  await page.mouse.up();
  assert.deepEqual(await page.locator('.node-action').boundingBox(), before, 'le nœud ne bouge pas');
  await page.keyboard.press('Delete');
  assert.equal(await page.locator('.node').count(), 2, 'Suppr ne supprime rien');
  await page.evaluate(() => window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: 'Nouveau' }]));
  await page.click('#test-workflow');
  assert.equal(await page.locator('.node-action .node-state').innerText(), 'Action prévue');
  await page.evaluate(() => window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: 'Clos' }]));
  await page.waitForTimeout(7000);
  assert.deepEqual(await page.evaluate(() => window.__stub.applied), [], 'rien n\'est exécuté');
  assert.deepEqual(await page.evaluate(() => window.__stub.refused), [], 'aucune écriture tentée : ni verrou, ni journal, ni options');
  await page.click('#toggle-logs');
  assert.doesNotMatch(await page.locator('#log-list').innerText(), /No write access|impossible/);
}, { query: '?access=full&readonly=true', init: { __preloadRows: activeRows } });

await scenario('E2E-48 lecture seule dans un document sans table du widget : aucune question de création', async (page) => {
  await page.waitForSelector('#read-only-notice:not([hidden])');
  await page.waitForTimeout(800);
  assert.equal(await page.locator('.modal').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__stub.refused), []);
}, { query: '?access=full&readonly=true', noTables: true });

await scenario('E2E-49 un onglet rechargé reprend l\'exécution tout de suite : il reconnaît son verrou au lieu d\'attendre 20 s qu\'il expire', async (page) => {
  page.on('dialog', (dialog) => dialog.accept());   // « Quitter la page ? » : un workflow actif ne s'exécute que tant que la vue est ouverte
  await page.waitForFunction(() => window.__stub.store.rows.some((row) => row.Type === 'Lock' && row.Config));
  const rows = await page.evaluate(() => window.__stub.store.rows.map((row) => ({ ...row })));
  const owner = rows.find((row) => row.Type === 'Lock').Config;
  assert.match(owner, /^[0-9a-f]{16}$/);
  // Le document garde ses lignes d'un chargement à l'autre, verrou compris, comme si la page n'avait pas eu le temps de le libérer.
  await page.addInitScript((saved) => { window.__preloadRows = saved.map(({ id, ...row }) => row); }, rows);
  await page.reload();
  await page.waitForSelector('.node-action');
  await page.waitForFunction((text) => document.getElementById('open-tab-warning').textContent === text, FR.openTab, { timeout: 3000 });
  assert.equal(await page.evaluate(() => window.__stub.store.rows.find((row) => row.Type === 'Lock').Config), owner, 'même identifiant d\'onglet');
  await push(page, { id: 1, Nom: 'A', Statut: 'Nouveau' }, { id: 1, Nom: 'A', Statut: 'Clos' });
  await page.waitForFunction(() => window.__stub.applied.length > 0, null, { timeout: 3000 });
  assert.deepEqual(await page.evaluate(() => window.__stub.applied), [['AddRecord', 'Archive', null, { Motif: 'vu' }]]);
}, { init: { __preloadRows: activeRows } });

await scenario('E2E-50 un onglet neuf (dupliqué, ou une autre personne) n\'hérite pas du verrou : il attend l\'exécutant en place', async (page) => {
  await page.waitForSelector('.node-action');
  await page.waitForFunction((text) => document.getElementById('open-tab-warning').textContent === text, FR.otherTab, { timeout: 3000 });
  assert.deepEqual(await page.evaluate(() => window.__stub.applied), []);
}, { init: { __preloadRows: [...activeRows, { Type: 'Lock', Table: 'Contacts', Config: 'aaaaaaaaaaaaaaaa', Date: 1 }] } });

/* ---------- La prise en main (js/tutorial.js) ---------- */

// La prise en main telle qu'on la voit : l'écran affiché, ses boutons dans l'ordre (* : le principal), le focus, et de quoi vérifier qu'elle tient dans la fenêtre.
function tutorialState(target) {
  return target.evaluate(() => {
    const box = document.querySelector('.modal-box.w-media');
    if (!box) return null;
    const body = box.querySelector('.modal-body');
    const text = box.querySelector('.tuto-text');
    const image = box.querySelector('.tuto-shot img');
    const dots = [...box.querySelectorAll('[role=tab]')];
    const rect = box.getBoundingClientRect();
    const focus = document.activeElement;
    return {
      title: box.querySelector('.modal-title').textContent,
      index: dots.findIndex((dot) => dot.getAttribute('aria-selected') === 'true'),
      name: box.querySelector('.tuto-name').textContent,
      footer: [...box.querySelectorAll('.modal-footer > button')].filter((b) => !b.hidden).map((b) => b.textContent + (b.classList.contains('gf-btn-primary') ? '*' : '')),
      focus: focus.getAttribute('role') === 'tab' ? 'tab-' + dots.indexOf(focus) : focus.textContent,
      tabStops: dots.filter((dot) => dot.tabIndex === 0).length,
      fits: rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth && body.scrollHeight <= body.clientHeight,
      height: box.querySelector('.tuto-screen').getBoundingClientRect().height,
      lines: Math.round(text.getBoundingClientRect().height / parseFloat(getComputedStyle(text).lineHeight)),
      image: { src: image.getAttribute('src'), alt: image.alt, width: image.naturalWidth, missing: image.closest('figure').classList.contains('is-missing') },
    };
  });
}

// La prise en main, une fois l'image de l'écran affiché venue (ou refusée).
async function tutorialScreen(target) {
  await target.waitForFunction(() => { const image = document.querySelector('.tuto-shot img'); return image && image.complete; });
  return tutorialState(target);
}

// Le plus faible contraste des points de la prise en main sur le fond de la fenêtre : ce sont des commandes, 4,5:1 au moins (charte, fenêtre des nouveautés).
const dotContrast = (target) => target.evaluate(() => {
  const parse = (value) => value.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
  const luminance = (rgb) => { const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const back = luminance(parse(getComputedStyle(document.querySelector('.modal-box.w-media')).backgroundColor));
  return Math.min(...[...document.querySelectorAll('.tuto-dot')].map((dot) => {
    const front = luminance(parse(getComputedStyle(dot, '::before').backgroundColor));
    return (Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05);
  }));
});

// Le démarrage est fini (la table de la vue lue, le document examiné) ; ce que la prise en main aurait fait d'elle-même est fait.
async function startupSettled(target) {
  await target.waitForFunction(() => (window.__stub.calls.getTableId || 0) > 0);
  await target.waitForTimeout(600);
}

await scenario('E2E-51 prise en main : s\'ouvre d\'elle-même une fois, après la question de la table ; souris et clavier ; tient dans 700×400 ; Réglages > Aide la rouvre', async (page) => {
  await page.waitForSelector('[role=dialog]');
  assert.equal(await page.locator('.modal-title').innerText(), 'Créer la table du widget dans ce document ?');
  assert.equal(await page.locator('.modal-box.w-media').count(), 0, 'jamais par-dessus une autre fenêtre : elle attend la réponse');
  await page.getByRole('button', { name: 'Créer la table' }).click();
  await page.waitForSelector('.modal-box.w-media');
  assert.equal(await page.locator('[role=dialog]').count(), 1);
  const names = [];
  const heights = new Set();
  for (let i = 0; i < 6; i += 1) {
    const state = await tutorialScreen(page);
    assert.equal(state.title, 'Prise en main');
    assert.equal(state.index, i);
    assert.equal(state.fits, true, `écran ${i + 1} : la fenêtre tient dans 700×400 sans défilement`);
    assert.ok(state.lines <= 2, `écran ${i + 1} : deux lignes de texte au plus (${state.lines})`);
    assert.equal(state.image.width, 1200, `écran ${i + 1} : la capture est venue`);
    assert.match(state.image.src, /^img\/tuto\/[a-z]+-fr\.webp\?v=\d+\.\d+\.\d+$/);
    assert.equal(state.tabStops, 1, 'un seul arrêt de Tab pour les points');
    assert.deepEqual(state.footer, i === 0 ? ['Fermer', 'Suivant*'] : i < 5 ? ['Fermer', 'Précédent', 'Suivant*'] : ['Précédent', 'Fermer']);   // dernier écran : « Fermer » reste neutre (règle 18), il n'y a plus d'action à faire
    assert.equal(state.focus, i < 5 ? 'Suivant' : 'Fermer', 'le focus reste sur le bouton pressé, ou passe au principal quand il disparaît');
    names.push(state.name);
    heights.add(state.height);
    if (i < 5) await page.getByRole('button', { name: 'Suivant' }).click();
  }
  assert.equal(heights.size, 1, 'tous les écrans ont la même hauteur');
  assert.deepEqual(await unreadable(page), [], 'les textes se lisent (4,5:1), dans le thème clair');
  assert.ok(await dotContrast(page) >= 4.5, 'les points aussi');
  assert.deepEqual(names, ['Un workflow, du déclencheur à l\'action', 'Ajouter des nœuds', 'Relier les nœuds', 'Régler chaque nœud', 'Tester sans rien écrire', 'Activer, et garder la vue ouverte']);
  await page.getByRole('button', { name: 'Précédent' }).click();
  assert.equal((await tutorialState(page)).focus, 'Précédent');
  // Les points : les flèches, Début et Fin changent d'écran, le focus suit.
  await page.getByRole('tab', { name: 'Écran 5 sur 6 : Tester sans rien écrire' }).focus();
  await page.keyboard.press('Home');
  assert.deepEqual(await tutorialState(page).then((s) => [s.index, s.focus, s.footer]), [0, 'tab-0', ['Fermer', 'Suivant*']]);
  await page.keyboard.press('ArrowRight');
  assert.deepEqual(await tutorialState(page).then((s) => [s.index, s.focus]), [1, 'tab-1']);
  await page.keyboard.press('End');
  assert.deepEqual(await tutorialState(page).then((s) => [s.index, s.focus, s.footer]), [5, 'tab-5', ['Précédent', 'Fermer']]);
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual(await tutorialState(page).then((s) => [s.index, s.focus]), [4, 'tab-4']);
  await page.getByRole('tab', { name: 'Écran 3 sur 6 : Relier les nœuds' }).click();
  assert.equal((await tutorialState(page)).index, 2);
  // Échap la ferme et la retient : au rechargement, elle ne revient pas, même après la question de la table.
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[role=dialog]').count(), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('ab_tuto')), '1');
  await page.reload();
  await page.waitForSelector('[role=dialog]');
  await page.getByRole('button', { name: 'Ne pas créer' }).click();
  await startupSettled(page);
  assert.equal(await page.locator('[role=dialog]').count(), 0, 'déjà vue : elle ne s\'ouvre plus d\'elle-même');
  // Réglages > Aide : par-dessus les Réglages ; Échap ne ferme qu'elle et rend le focus au bouton qui l'a ouverte.
  await page.click('#open-settings');
  assert.equal(await page.locator('#open-tutorial').innerText(), 'Prise en main');
  await page.click('#open-tutorial');
  await page.waitForSelector('.modal-box.w-media');
  assert.equal(await page.locator('[role=dialog]').count(), 2);
  assert.equal((await tutorialScreen(page)).index, 0, 'elle rouvre sur son premier écran');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[role=dialog]').count(), 1);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open-tutorial');
}, { tutorial: true, noTables: true, viewport: SMALL });

await scenario('E2E-52 prise en main en lecture seule : jamais d\'elle-même, Réglages > Aide l\'ouvre', async (page) => {
  await page.waitForSelector('#read-only-notice:not([hidden])');
  await startupSettled(page);
  assert.equal(await page.locator('[role=dialog]').count(), 0);
  await page.click('#open-settings');
  await page.click('#open-tutorial');
  assert.equal((await tutorialScreen(page)).name, 'Un workflow, du déclencheur à l\'action');
  await page.locator('.modal-box.w-media').getByRole('button', { name: 'Fermer' }).click();
  assert.equal(await page.locator('[role=dialog]').count(), 1, 'les Réglages restent');
}, { tutorial: true, query: '?access=full&readonly=true' });

await scenario('E2E-53 prise en main : jamais sur la carte de l\'accès complet', async (page) => {
  await page.waitForSelector('#access-needed:not([hidden])');
  await page.waitForTimeout(800);
  assert.equal(await page.locator('[role=dialog]').count(), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('ab_tuto')), null, 'rien n\'est retenu : elle s\'ouvrira une fois l\'accès accordé');
}, { tutorial: true, query: '?access=none&readonly=false' });

await scenario('E2E-54 prise en main hors de Grist : seule la fenêtre qui dit quoi faire', async (page) => {
  await page.waitForSelector('[role=dialog]');
  await page.waitForTimeout(600);
  assert.equal(await page.locator('[role=dialog]').count(), 1);
  assert.equal(await page.locator('.modal-box.w-media').count(), 0);
}, { tutorial: true, grist: false });

await scenario('E2E-55 prise en main dans le cadre de GFS, qui ne retient rien : jamais d\'elle-même (elle reviendrait à chaque chargement), Réglages > Aide l\'ouvre', async (page, app) => {
  await startupSettled(app);
  assert.equal(await app.locator('[role=dialog]').count(), 0);
  assert.equal(await app.evaluate(() => { try { localStorage.getItem('x'); return 'lisible'; } catch (err) { return 'refusé'; } }), 'refusé', 'le cadre isolé de GFS n\'a pas de stockage');
  await app.click('#open-settings');
  await app.click('#open-tutorial');
  const state = await tutorialScreen(app);
  assert.equal(state.image.width, 1200, 'les captures viennent du site du widget, même dans le cadre isolé');
  assert.equal(state.fits, true);
  await page.keyboard.press('Escape');
  assert.equal(await app.locator('[role=dialog]').count(), 1);
}, { tutorial: true, host: { context: { langue: 'fr', barre: null, ambiance: null } }, viewport: SMALL });

await scenario('E2E-56 prise en main : jamais par-dessus une fenêtre ouverte pendant le démarrage', async (page) => {
  await page.click('#open-settings');
  await page.waitForFunction(() => window.__stub.calls.getTableId > 0);
  await page.waitForTimeout(1800);   // la lecture du document (__fetchDelay) est finie
  assert.equal(await page.locator('[role=dialog]').count(), 1, 'les Réglages seuls');
  assert.equal(await page.locator('.modal-box.w-media').count(), 0);
}, { tutorial: true, init: { __fetchDelay: 800 } });

await scenario('E2E-57 prise en main en anglais et en sombre : captures et textes anglais ; une capture qui ne vient pas laisse sa place', async (page) => {
  await page.click('#open-settings');
  await page.getByRole('button', { name: 'Sombre' }).click();
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await page.click('#open-tutorial');
  let state = await tutorialScreen(page);
  assert.deepEqual([state.title, state.name, state.footer], ['Getting started', 'A workflow, from trigger to action', ['Close', 'Next*']]);
  assert.match(state.image.src, /^img\/tuto\/graphe-en\.webp\?v=/);
  assert.match(state.image.alt, /^Three connected nodes/);
  const height = state.height;
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  state = await tutorialScreen(page);
  assert.equal(state.name, 'Connect the nodes');
  assert.equal(state.image.missing, true, 'la capture refusée disparaît');
  assert.equal(state.height, height, 'sa place reste : la fenêtre ne saute pas');
  assert.equal(state.lines <= 2 && state.fits, true);
  assert.equal(await page.getByRole('tab', { name: 'Screen 3 of 6: Connect the nodes' }).getAttribute('aria-selected'), 'true');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.deepEqual(await unreadable(page), [], 'les textes se lisent (4,5:1), dans le thème sombre');
  assert.ok(await dotContrast(page) >= 4.5, 'les points aussi');
}, { blocked: ['**/img/tuto/relier-en.webp*'], viewport: SMALL });

/* ---------- Retouches de la 0.15.0 ---------- */

// Grist garde les réglages écrits par grist.setOption comme une modification de la vue, à enregistrer par son bouton « Enregistrer » :
// le widget n'y écrit le graphe que s'il ne peut pas le garder dans la table du widget.
await scenario('E2E-58 graphe gardé dans la table : rien dans les réglages de la vue, même à l\'activation ; sans la table, les réglages le gardent', async (page) => {
  await buildFlow(page);
  await page.click('#toggle-active');
  await page.waitForFunction(workflowSaved('(graph) => graph.active === true && graph.edges.length === 2'));
  await page.click('#toggle-active');
  await page.waitForFunction(workflowSaved('(graph) => graph.active === false'));
  assert.deepEqual(await page.evaluate(() => window.__stub.options), {}, 'aucun réglage de la vue écrit : Grist n\'a rien à faire enregistrer');
  const refused = await page.context().newPage();
  await refused.addInitScript(() => { window.__noTables = true; });
  await routeApi(refused);
  await refused.goto(url);
  await refused.waitForSelector('[role=dialog]');
  await refused.keyboard.press('Escape');
  await buildFlow(refused);
  await refused.waitForFunction(() => window.__stub.options.workflow && JSON.parse(window.__stub.options.workflow).edges.length === 2);
  assert.deepEqual(await refused.evaluate(() => Object.keys(window.__stub.docTables)), [], 'accord refusé : aucune table, le graphe est dans les réglages de la vue');
});

// Glisse un fil depuis la sortie `from` (un sélecteur) et le lâche en (x, y).
async function dropWire(page, from, x, y) {
  const out = await page.locator(from).boundingBox();
  await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.up();
}
const center = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

await scenario('E2E-59 fil lâché sur le fond : menu d\'ajout à cet endroit, sans Déclencheur ; le nœud choisi est relié, son entrée au bout du fil ; Échap ou un clic ailleurs abandonnent', async (page) => {
  await addNode(page, 'Déclencheur', 40, 120);
  const drop = { x: 420, y: 200 };
  await dropWire(page, '.node-trigger .pin-out', drop.x, drop.y);
  await page.waitForSelector('.add-menu .ss-panel:not([hidden])');
  assert.deepEqual(await page.locator('.add-menu [role=option]').allInnerTexts(), ['Condition', 'Lecture', 'Transformation', 'Action'], 'seulement les nœuds qui ont une entrée');
  assert.equal(await page.locator('.wire-temp').getAttribute('visibility'), 'visible', 'le fil reste tracé jusqu\'au menu');
  assert.equal(await page.locator('.canvas-connect-hint').isVisible(), false, 'le menu parle à la place de l\'invite');
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.add-menu input')), true, 'la recherche a le focus');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.add-menu').count(), 0);
  assert.equal(await page.locator('.wire-temp').getAttribute('visibility'), 'hidden', 'Échap : le fil disparaît');
  assert.equal(await page.locator('.node').count(), 1, 'rien n\'est ajouté');

  await dropWire(page, '.node-trigger .pin-out', drop.x, drop.y);
  await page.keyboard.type('cond');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.node-condition');
  assert.equal(await page.locator('.wire-group').count(), 1, 'le nouveau nœud est relié');
  const pin = center(await page.locator('.node-condition .pin-in').boundingBox());
  assert.ok(Math.abs(pin.x - drop.x) <= 1.5 && Math.abs(pin.y - drop.y) <= 1.5, `l'entrée est au bout du fil (${pin.x}, ${pin.y})`);
  assert.equal(await page.locator('.wire-temp').getAttribute('visibility'), 'hidden');

  const elseOut = center(await page.locator('.node-condition .pin-out[data-branch=else]').boundingBox());
  await dropWire(page, '.node-condition .pin-out[data-branch=else]', elseOut.x + 120, elseOut.y + 90);
  await page.locator('.add-menu [role=option]', { hasText: 'Action' }).click();
  await page.waitForSelector('.node-action');
  assert.equal(await page.locator('.wire-group.wire-else').count(), 1, 'depuis « Sinon », le lien garde sa branche');
  const saved = await savedRows(page, workflowSaved('(graph) => graph.edges.length === 2'));
  assert.deepEqual(JSON.parse(saved.find((row) => row.Type === 'Workflow').Config).edges, [{ from: 'trigger-1', to: 'condition-1' }, { from: 'condition-1', to: 'action-1', branch: 'else' }]);

  const canvas = await page.locator('#canvas').boundingBox();
  await dropWire(page, '.node-condition .pin-out[data-branch=then]', canvas.x + canvas.width - 12, canvas.y + canvas.height - 12);
  await page.waitForSelector('.add-menu .ss-panel:not([hidden])');
  const panel = await page.locator('.add-menu .ss-panel').boundingBox();
  assert.ok(panel.x >= canvas.x && panel.x + panel.width <= canvas.x + canvas.width + 0.5 && panel.y >= canvas.y && panel.y + panel.height <= canvas.y + canvas.height + 0.5, 'près du bord, le menu reste dans le canevas');
  await page.mouse.click(300, 450);
  assert.equal(await page.locator('.add-menu').count(), 0);
  assert.equal(await page.locator('.wire-temp').getAttribute('visibility'), 'hidden', 'un clic ailleurs abandonne le fil');
  assert.equal(await page.locator('.node').count(), 3);
  await page.mouse.click(canvas.x + 30, canvas.y + canvas.height - 40, { button: 'right' });
  await page.waitForSelector('.add-menu .ss-panel:not([hidden])');
  assert.equal(await page.locator('.add-menu [role=option]').count(), 5, 'le clic droit propose toujours les cinq nœuds');
});

// Tire le bord droit d'un nœud de dx px, à mi-hauteur (loin des broches).
async function dragEdge(page, selector, dx) {
  const box = await page.locator(selector).boundingBox();
  await page.mouse.move(box.x + box.width - 0.5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 0.5 + dx, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
}
const widthOf = (page, selector) => page.locator(selector).evaluate((element) => element.offsetWidth);

await scenario('E2E-60 largeur d\'un nœud : son bord se tire, au clavier aussi ; gardée dans le graphe, bornée, remise à l\'origine d\'un double-clic ; pas en lecture seule', async (page) => {
  await addNode(page, 'Déclencheur', 40, 120);
  await addNode(page, 'Action', 420, 120);
  await page.locator('.node-trigger .pin-out').click();
  await page.locator('.node-action .pin-in').click();
  assert.equal(await widthOf(page, '.node-action'), 232, 'largeur d\'origine');
  const wire = await page.locator('.wire-group .wire').getAttribute('d');
  await dragEdge(page, '.node-trigger', 120);
  assert.equal(await widthOf(page, '.node-trigger'), 352);
  assert.notEqual(await page.locator('.wire-group .wire').getAttribute('d'), wire, 'le lien suit la sortie déplacée');
  const saved = await savedRows(page, workflowSaved('(graph) => graph.nodes[0].w === 352 && graph.edges.length === 1'));
  assert.equal(JSON.parse(saved.find((row) => row.Type === 'Workflow').Config).nodes[1].w, undefined, 'un nœud qu\'on n\'a pas élargi n\'a pas de largeur gardée');

  await dragEdge(page, '.node-action', -400);
  assert.equal(await widthOf(page, '.node-action'), 200, 'pas plus étroit que 200 px');
  await page.locator('.node-action .node-head').focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  assert.equal(await widthOf(page, '.node-action'), 240, 'Maj + flèche droite : 20 px de plus');
  await page.keyboard.press('Shift+ArrowLeft');
  assert.equal(await widthOf(page, '.node-action'), 220);
  await page.waitForFunction(workflowSaved('(graph) => graph.nodes[1].w === 220'));

  const action = await page.locator('.node-action').boundingBox();
  await page.mouse.dblclick(action.x + action.width - 0.5, action.y + action.height / 2);
  assert.equal(await widthOf(page, '.node-action'), 232, 'double-clic : largeur d\'origine');
  const reset = await savedRows(page, workflowSaved('(graph) => graph.nodes[1].w === undefined && graph.nodes[0].w === 352'));

  const copy = await page.context().newPage();
  await copy.addInitScript((rows) => { window.__preloadRows = rows; }, reset);
  await routeApi(copy);
  await copy.goto(url + '?access=full&readonly=true');
  await copy.waitForSelector('.node-trigger');
  assert.equal(await widthOf(copy, '.node-trigger'), 352, 'la largeur revient au rechargement, en lecture seule aussi');
  assert.equal(await copy.locator('.node-grip').first().isVisible(), false, 'en lecture seule, pas de bord à tirer');
  await dragEdge(copy, '.node-trigger', 80);
  assert.equal(await widthOf(copy, '.node-trigger'), 352, 'ni à la souris');
});

await scenario('E2E-62 une ligne reçue dont les valeurs sont du HTML (un lien public) : écrite telle quelle, journal et test à blanc la montrent en texte, rien n\'entre dans la page', async (page) => {
  const hostile = '<img src=x onerror="document.title=\'pwned\'"><script>document.title=\'pwned\'</script> {Statut}';
  await buildFlow(page);
  await page.fill('#action-1-value', '{Nom}');
  await page.click('#toggle-active');
  await push(page, { id: 1, Nom: hostile, Statut: 'Nouveau' }, { id: 1, Nom: hostile, Statut: 'Clos' });
  await page.waitForFunction(() => window.__stub.store.rows.filter((r) => r.Type === 'Log').length === 2);
  assert.deepEqual(await page.evaluate(() => window.__stub.applied), [['AddRecord', 'Archive', null, { Motif: hostile }]], 'écrite telle quelle : ni évaluée, ni substituée une seconde fois');
  await page.click('#toggle-logs');
  await page.click('#test-workflow');
  await page.waitForFunction(() => /Dry-run ligne 1/.test(document.getElementById('log-list').innerText));
  assert.ok((await page.locator('#log-list').innerText()).includes('<img src=x onerror='), 'le texte reçu se lit dans le journal, balises comprises');
  assert.equal(await page.evaluate(() => document.querySelectorAll('img[src="x"]').length), 0, 'aucune image n\'est née du texte');
  assert.equal(await page.locator('#log-list img, #log-list script').count(), 0, 'ni balise dans le journal');
  assert.notEqual(await page.title(), 'pwned');
  const details = await page.evaluate(() => window.__stub.store.rows.filter((r) => r.Type === 'Log').map((r) => r.Detail));
  assert.ok(details.some((text) => text.includes(JSON.stringify(hostile).slice(1, -1))), 'le journal du document garde la valeur comme texte');
});

/* ---------- L'appel `fermer` de GFS (consigne 010), joué dans le faux GFS (tests/e2e/gfs-host.html) ---------- */

// La réponse de l'app à `fermer` (type, data et l'heure à laquelle elle est venue) ; holdClose laisse l'appel en route, pour répondre à la question de l'app, et closeAnswer en rend la réponse.
const askClose = (page, raison = 'app') => page.evaluate((reason) => window.hote.call('fermer', { raison: reason }), raison);
const holdClose = (page, raison = 'app') => page.evaluate((reason) => { window.__closing = window.hote.call('fermer', { raison: reason }); }, raison);
const closeAnswer = (page) => page.evaluate(() => window.__closing);
// Une modification du graphe : un nœud Déclencheur posé au clic droit sur le fond.
async function addTrigger(page, app) {
  await page.mouse.click(300, 300, { button: 'right' });
  await app.waitForSelector('.ss-panel');
  await page.keyboard.type('Déclencheur');
  await page.keyboard.press('Enter');
  await app.waitForSelector('.node-trigger');
}
const workflowRow = (app) => app.evaluate(() => window.__stub.store.rows.find((row) => row.Type === 'Workflow') || null);
const hasTrigger = (row) => Boolean(row) && JSON.parse(row.Config).nodes.some((node) => node.type === 'trigger');

await scenario('E2E-63 GFS demande de fermer et rien n\'attend : oui tout de suite, sans question, quelle que soit la raison', async (page, app) => {
  const reply = await askClose(page, 'app');
  assert.deepEqual([reply.type, reply.data], ['reponse', { ferme: true }]);
  for (const raison of ['explorateur', 'nouveau', 'importer', 'lire', 'lien', '']) assert.equal((await askClose(page, raison)).data.ferme, true, `raison « ${raison} »`);
  assert.equal(await app.locator('.modal').count(), 0, 'aucune question');
}, { host: { context: {} } });

await scenario('E2E-64 en lecture seule, GFS demande de fermer : oui tout de suite, rien n\'est écrit', async (page, app) => {
  assert.equal(await isGreyed(app, '#add-node'), true, 'lecture seule');
  const reply = await askClose(page);
  assert.deepEqual([reply.type, reply.data], ['reponse', { ferme: true }]);
  assert.deepEqual(await app.evaluate(() => [window.__stub.writes.length, window.__stub.refused.length]), [0, 0], 'ni écriture ni refus, pas même le verrou');
}, { host: { context: {}, query: '&access=full&readonly=true' } });

await scenario('E2E-65 une modification attend (enregistrement automatique) : GFS demande de fermer, elle est écrite, le oui vient après l\'écriture, sans question', async (page, app) => {
  await app.evaluate(() => { window.__stub.writeDelay = 1500; });
  await addTrigger(page, app);
  assert.equal(await workflowRow(app), null, 'le document est lent : rien n\'y est encore écrit');
  const reply = await askClose(page, 'app');
  assert.deepEqual([reply.type, reply.data], ['reponse', { ferme: true }]);
  assert.equal(hasTrigger(await workflowRow(app)), true, 'le graphe est dans le document au moment du oui');
  const lastWrite = await app.evaluate(() => Math.max(...window.__stub.writes.map((write) => write.at)));
  assert.ok(lastWrite <= reply.at, 'aucune écriture après le oui');
  assert.equal(await app.locator('.modal').count(), 0, 'pas de question : l\'enregistrement automatique décide seul');
}, { host: { context: {} } });

await scenario('E2E-66 l\'écriture échoue : GFS qui demande de fermer reçoit la question de l\'app, Annuler et Échap gardent l\'app, Enregistrer réessaie', async (page, app) => {
  await app.evaluate(() => { window.__stub.failWith = 'Droits insuffisants'; });
  await addTrigger(page, app);
  await holdClose(page, 'lien');
  await app.waitForSelector('.modal-box');
  assert.equal(await app.locator('.modal-title').innerText(), 'Modifications non enregistrées');
  assert.deepEqual(await app.locator('.modal-footer button').allInnerTexts(), ['Annuler', 'Abandonner', 'Enregistrer']);
  assert.match(await app.locator('.modal-body').innerText(), /Droits insuffisants/, 'la question dit pourquoi');
  assert.equal(await app.evaluate(() => document.activeElement.textContent), 'Enregistrer', 'le focus est sur Enregistrer');
  await app.locator('.modal-footer button', { hasText: 'Annuler' }).click();
  assert.equal((await closeAnswer(page)).data.ferme, false, 'Annuler : l\'app reste');
  assert.equal(await app.locator('.modal').count(), 0);
  assert.equal(await app.locator('.node-trigger').count(), 1, 'tout reste en place');

  await holdClose(page, 'app');
  await app.waitForSelector('.modal-box');
  await page.keyboard.press('Escape');
  assert.equal((await closeAnswer(page)).data.ferme, false, 'Échap : l\'app reste aussi');

  await holdClose(page, 'app');
  await app.waitForSelector('.modal-box');
  await app.locator('.modal-footer button', { hasText: 'Enregistrer' }).click();
  await app.waitForSelector('.modal-box');
  assert.equal(await workflowRow(app), null, 'le document refuse encore : Enregistrer a réessayé, la question revient');
  await app.evaluate(() => { window.__stub.failWith = ''; });
  await app.locator('.modal-footer button', { hasText: 'Enregistrer' }).click();
  const reply = await closeAnswer(page);
  assert.deepEqual([reply.type, reply.data], ['reponse', { ferme: true }]);
  assert.equal(hasTrigger(await workflowRow(app)), true, 'écrit avant le oui');
  assert.equal(await app.locator('.modal').count(), 0);
}, { host: { context: {} } });

await scenario('E2E-67 l\'écriture échoue : Abandonner laisse partir l\'app, sans rien écrire', async (page, app) => {
  await app.evaluate(() => { window.__stub.failWith = 'Droits insuffisants'; });
  await addTrigger(page, app);
  await holdClose(page, 'nouveau');
  await app.waitForSelector('.modal-box');
  await app.locator('.modal-footer button', { hasText: 'Abandonner' }).click();
  const reply = await closeAnswer(page);
  assert.deepEqual([reply.type, reply.data], ['reponse', { ferme: true }]);
  assert.equal(await workflowRow(app), null, 'rien n\'a été écrit');
}, { host: { context: {} } });

const activeGraph = JSON.stringify({ version: 3, active: true, nodes: [
  { id: 'trigger-1', type: 'trigger', x: 40, y: 120, config: { action: 'update', column: 'Statut' } },
  { id: 'action-1', type: 'action', x: 400, y: 120, config: { type: 'AddRecord', table: 'Archive', column: 'Motif', value: 'fait' } },
], edges: [{ from: 'trigger-1', to: 'action-1' }] });
await scenario('E2E-68 un workflow actif : GFS demande de fermer pendant une exécution, l\'effet et le journal sont écrits avant le oui, et le verrou est rendu', async (page, app) => {
  await app.waitForFunction(() => /exécute maintenant/.test(document.getElementById('log-list').innerText));
  await app.evaluate(() => {
    window.__stub.writeDelay = 500;
    window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: 'Nouveau' }]);
    window.__stub.pushRecords([{ id: 1, Nom: 'A', Statut: 'Clos' }]);
  });
  const reply = await askClose(page, 'app');
  assert.deepEqual([reply.type, reply.data], ['reponse', { ferme: true }]);
  const state = await app.evaluate(() => ({ applied: window.__stub.applied, rows: window.__stub.store.rows }));
  assert.deepEqual(state.applied, [['AddRecord', 'Archive', null, { Motif: 'fait' }]], 'l\'effet du workflow est écrit avant le oui');
  assert.equal(state.rows.filter((row) => row.Type === 'Log').length, 1, 'la ligne du journal aussi');
  assert.equal(state.rows.find((row) => row.Type === 'Lock').Config, '', 'le verrou est rendu : un autre onglet reprend sans attendre son expiration');
}, { host: { context: {} }, init: { __preloadRows: [{ Type: 'Workflow', Table: 'Contacts', Active: true, Version: 3, Config: activeGraph }] } });

await scenario('E2E-69 une colonne indispensable de la table disparaît pendant la session : la question de l\'app dit laquelle, et Enregistrer écrit dès qu\'elle est revenue', async (page, app) => {
  const columns = await app.evaluate(() => {
    const table = window.__stub.store;
    const all = table.columns.slice();
    table.columns = all.filter((column) => column !== 'Config');   // comme une colonne renommée dans Grist
    return all;
  });
  await addTrigger(page, app);
  await holdClose(page, 'importer');
  await app.waitForSelector('.modal-box');
  assert.match(await app.locator('.modal-body').innerText(), /Config/, 'la question dit quelle colonne manque');
  assert.equal(await workflowRow(app), null, 'rien n\'est écrit tant qu\'elle manque');
  await app.evaluate((all) => { window.__stub.store.columns = all; }, columns);
  await app.locator('.modal-footer button', { hasText: 'Enregistrer' }).click();
  const reply = await closeAnswer(page);
  assert.deepEqual([reply.type, reply.data], ['reponse', { ferme: true }]);
  assert.equal(hasTrigger(await workflowRow(app)), true, 'écrit une fois la colonne revenue, avant le oui');
}, { host: { context: {} } });

/* ---------- Le diagnostic (Réglages > Diagnostic, js/diagnostic.js) ---------- */

// Ouvre Réglages > Diagnostic et rend la main quand le texte est prêt (Copier n'est plus grisé).
async function openDiagnostic(target) {
  await target.click('#open-settings');
  await target.click('#open-diagnostic');
  await target.waitForSelector('#diagnostic-copy:not([aria-disabled="true"])');
}
// Le diagnostic affiché : le texte tel qu'il se copie, et son JSON (sans la clôture du bloc de code).
async function diagnosticShown(target) {
  const text = await target.locator('#diagnostic-text').inputValue();
  const lines = text.split('\n');
  assert.match(lines[0], /^`{3,}json$/, 'un bloc de code JSON');
  assert.match(lines[lines.length - 1], /^`{3,}$/);
  return { text, json: JSON.parse(lines.slice(1, -1).join('\n')) };
}
const pressed = (target, name) => target.getByRole('button', { name, exact: true }).getAttribute('aria-pressed');
const NAMES = /\b(Contacts|Archive|Statut|Motif|Nom|Montant|Source|Clos|Nouveau|SECRET-LIGNE)\b/;

await scenario('E2E-70 Réglages > Diagnostic : anonymisé d\'abord (ni nom du document ni contenu de ligne), « Complet » rend les noms, Copier met le texte dans le presse-papiers, Échap rend le focus', async (page) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
  await buildFlow(page);
  await page.fill('#action-1-value', '{Nom}');
  await page.click('#toggle-active');
  await push(page, { id: 1, Nom: 'SECRET-LIGNE', Statut: 'Nouveau' }, { id: 1, Nom: 'SECRET-LIGNE', Statut: 'Clos' });
  await page.waitForFunction(() => window.__stub.store.rows.filter((r) => r.Type === 'Log').length === 2);
  await page.click('#toggle-logs');
  await page.click('#test-workflow');
  await page.waitForFunction(() => /(Dry-run ligne|Test sur la ligne) 1/.test(document.getElementById('log-list').innerText));   // « Test sur la ligne » depuis la 0.16.0
  assert.ok((await page.locator('#log-list').innerText()).includes('SECRET-LIGNE'), 'le journal à l\'écran montre les effets du test, valeur de la ligne comprise');
  const before = await page.evaluate(() => [window.__stub.writes.length, document.querySelectorAll('#log-list li').length]);

  await openDiagnostic(page);
  assert.equal(await page.locator('[role=dialog]').count(), 2, 'par-dessus les Réglages');
  assert.equal(await page.locator('#open-diagnostic').getAttribute('aria-haspopup'), 'dialog');
  assert.equal(await page.locator('.modal-title').last().innerText(), 'Diagnostic');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'diagnostic-copy', 'le focus est sur Copier quand le texte est prêt');
  assert.equal(await page.locator('#diagnostic-text').getAttribute('readonly'), '');
  const { text, json } = await diagnosticShown(page);
  assert.equal(json.mode, 'anonymized', 'anonymisé à l\'ouverture');
  assert.equal(await pressed(page, 'Anonymisé'), 'true');
  assert.equal(await pressed(page, 'Complet'), 'false');
  assert.equal(json.widget.version, await page.evaluate(() => window.APP_VERSION));
  assert.deepEqual([json.widget.grist, json.widget.readOnly, json.state.workflow, json.state.loadedFromStorage, json.state.automationTable, json.state.executor], [true, false, 'present', false, true, 'this-tab']);
  assert.equal(json.viewTable, 'T1');
  assert.deepEqual(Object.keys(json.tables), ['T1', 'T2']);
  assert.equal(Object.keys(json.tables.T1).length, 3, 'les trois colonnes de Contacts, sans id ni colonnes internes de Grist');
  assert.equal(json.workflow.active, true);
  assert.deepEqual(json.workflow.problems, []);
  assert.deepEqual(json.workflow.nodes.map((node) => node.type), ['trigger', 'condition', 'action']);
  assert.doesNotMatch(text, NAMES, 'aucun nom de table ou de colonne, aucune valeur saisie, aucun contenu de ligne');
  const lines = json.journal.map((entry) => entry.message);
  assert.ok(lines.some((line) => /^(Dry-run ligne|Test sur la ligne) 1 : réussi — 1 (effet|écriture prévue)$/.test(line)), `le test à blanc, sans ses effets : ${lines.join(' | ')}`);
  assert.ok(lines.some((line) => /^modification ligne 1 : réussi$/i.test(line)), 'l\'exécution, sans l\'auteur');
  assert.match(await page.locator('.diag-note').innerText(), /Relisez le texte avant de le publier/);

  // « Complet » : les noms et les valeurs saisies reviennent, le contenu des lignes jamais.
  await page.getByRole('button', { name: 'Complet', exact: true }).click();
  const full = await diagnosticShown(page);
  assert.equal(full.json.mode, 'full');
  assert.equal(await pressed(page, 'Complet'), 'true');
  assert.equal(full.json.viewTable, 'Contacts');
  assert.deepEqual(Object.keys(full.json.tables), ['Contacts', 'Archive']);
  assert.ok(Object.keys(full.json.tables.Contacts).includes('Statut'));
  assert.equal(full.json.workflow.nodes[2].config.table, 'Archive');
  assert.equal(full.json.workflow.nodes[2].config.value, '{Nom}');
  assert.doesNotMatch(full.text, /SECRET-LIGNE/, 'même complet, aucune valeur d\'une ligne');
  assert.match(await page.locator('.diag-note').innerText(), /à réserver à une personne qui vous aide en privé/);
  await page.getByRole('button', { name: 'Anonymisé', exact: true }).click();
  assert.equal((await diagnosticShown(page)).text, text, 'revenir à anonymisé redonne le même texte');

  // Copier : le texte du champ, dans le presse-papiers, et la fenêtre le dit.
  await page.click('#diagnostic-copy');
  await page.waitForFunction(() => /Copié/.test(document.querySelector('.diag-status').innerText));
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), text);

  // Échap ne ferme que le diagnostic et rend le focus au bouton qui l'a ouvert ; ouvrir le diagnostic n'a rien écrit ni rien ajouté au journal.
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[role=dialog]').count(), 1);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open-diagnostic');
  assert.deepEqual(await page.evaluate(() => [window.__stub.writes.length, document.querySelectorAll('#log-list li').length]), before, 'rien d\'écrit, rien dans le journal');
});

await scenario('E2E-71 Diagnostic : le navigateur refuse la copie — le texte reste sélectionné et la fenêtre le dit ; changer de mode efface le message', async (page) => {
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('refusé'));
    document.execCommand = () => false;
  });
  await openDiagnostic(page);
  await page.click('#diagnostic-copy');
  assert.match(await page.locator('.diag-status').innerText(), /Le navigateur refuse la copie : le texte est sélectionné, copiez-le avec Ctrl\+C/);
  const selection = await page.locator('#diagnostic-text').evaluate((area) => ({ start: area.selectionStart, end: area.selectionEnd, length: area.value.length, focused: document.activeElement === area }));
  assert.deepEqual(selection, { start: 0, end: selection.length, length: selection.length, focused: true });
  assert.ok(selection.length > 100);
  await page.getByRole('button', { name: 'Complet', exact: true }).click();
  assert.equal(await page.locator('.diag-status').innerText(), '', 'le message de la copie d\'avant ne vaut plus pour le nouveau texte');
});

await scenario('E2E-72 Diagnostic d\'un workflow écrit par une version plus récente, dans la table : sa nature (version, types inconnus), jamais ses mots, et la ligne n\'est pas touchée', async (page) => {
  await page.waitForSelector('#locked:not([hidden])');
  await openDiagnostic(page);
  const { text, json } = await diagnosticShown(page);
  assert.equal(json.state.workflow, 'unreadable');
  assert.deepEqual(json.unreadable, { source: 'document', json: true, version: 4, nodes: 1, unknownTypes: ['boucle'] });
  assert.equal('workflow' in json, false, 'pas de workflow : cette version ne sait pas le lire');
  assert.doesNotMatch(text, /boucle-1|zoom/, 'ni identifiant de nœud ni réglage de la vue');
  await page.keyboard.press('Escape');
  await assertUntouched(page, 'le diagnostic n\'écrit rien dans la ligne illisible');
}, { init: { __preloadRows: [{ Type: 'Workflow', Table: 'Contacts', Active: true, Version: 4, Config: newerGraph }] } });

await scenario('E2E-73 Diagnostic d\'un workflow illisible dans les réglages de la vue : la nature de ce contenu, sans le recopier', async (page) => {
  await page.waitForSelector('#locked:not([hidden])');
  await openDiagnostic(page);
  const { json } = await diagnosticShown(page);
  assert.deepEqual(json.unreadable, { source: 'widget-options', json: true, version: 4, nodes: 1, unknownTypes: ['boucle'] });
  assert.equal(json.state.workflow, 'unreadable');
}, { init: { __preloadOptions: { workflow: newerGraph } } });

// Les tables de métadonnées de Grist telles que l'API les rend (colonne par colonne) : Contacts (Nom, Statut, Montant en formule), Archive (Motif, Source, une référence vers Contacts, une colonne vide).
const metaTables = {
  _grist_Tables: { id: [1, 2], tableId: ['Contacts', 'Archive'] },
  _grist_Tables_column: {
    id: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    parentId: [1, 1, 1, 1, 1, 2, 2, 2, 2],
    parentPos: [1, 2, 3, 4, 5, 1, 2, 3, 4],
    colId: ['manualSort', 'Nom', 'Statut', 'Montant', 'gristHelper_Display', 'Motif', 'Source', 'Lien', 'Vide'],
    type: ['ManualSortPos', 'Text', 'Choice', 'Numeric', 'Any', 'Text', 'Int', 'Ref:Contacts', 'Any'],
    isFormula: [false, false, false, true, true, false, false, false, true],
    formula: ['', '', '', 'SUM($Source)', '$Nom', '', '', '', ''],
  },
};
const oldColumnGraph = JSON.stringify({ version: 3, active: false, nodes: [
  { id: 'trigger-1', type: 'trigger', x: 40, y: 120, config: { action: 'update', column: 'Ancienne', targetColumn: '', targetValue: '' } },
  { id: 'action-1', type: 'action', x: 400, y: 120, config: { type: 'AddRecord', table: 'Archive', matchColumn: '', matchValue: '', column: 'Motif', value: 'x' } },
], edges: [{ from: 'trigger-1', to: 'action-1' }] });

await scenario('E2E-74 Diagnostic : les types lus dans les métadonnées de Grist (référence, formule, colonne vide), une colonne disparue du document dite avec les mêmes pseudonymes', async (page) => {
  await page.waitForSelector('.node-trigger');
  await openDiagnostic(page);
  const anonymized = (await diagnosticShown(page)).json;
  assert.deepEqual(anonymized.tables, {
    T1: { C1: 'Text', C2: 'Choice', C3: 'Numeric, formula' },
    T2: { C4: 'Text', C5: 'Int', C6: 'Ref:T1', C7: 'Any' },
  }, 'les colonnes dans l\'ordre de la table, sans les colonnes internes ; une colonne vide n\'est pas une formule ; la référence dit la table par son pseudonyme');
  assert.deepEqual(anonymized.workflow.problems, [{ node: 'trigger-1', code: 'unknown-column', field: 'column', table: 'T1', name: 'C8' }]);
  assert.deepEqual([anonymized.state.workflow, anonymized.state.loadedFromStorage], ['present', true]);
  await page.getByRole('button', { name: 'Complet', exact: true }).click();
  const full = (await diagnosticShown(page)).json;
  assert.equal(full.tables.Archive.Lien, 'Ref:Contacts');
  assert.deepEqual(full.workflow.problems, [{ node: 'trigger-1', code: 'unknown-column', field: 'column', table: 'Contacts', name: 'Ancienne' }]);
}, { init: { __metaTables: metaTables, __preloadRows: [{ Type: 'Workflow', Table: 'Contacts', Active: false, Version: 3, Config: oldColumnGraph }] } });

await scenario('E2E-75 Diagnostic hors de Grist : il s\'ouvre quand même, et dit que l\'API de Grist manque et que les tables ne sont pas lues', async (page) => {
  await page.getByRole('button', { name: 'Fermer' }).click();
  await openDiagnostic(page);
  const { json } = await diagnosticShown(page);
  assert.deepEqual([json.widget.grist, json.viewTable, json.tables, json.state.workflow], [false, null, null, 'empty']);
  assert.deepEqual(json.journal, []);
}, { grist: false });

await scenario('E2E-76 Diagnostic en lecture seule : il dit l\'accès et que cet onglet n\'exécute jamais, et ne tente aucune écriture', async (page) => {
  await page.waitForSelector('#read-only-notice:not([hidden])');
  await openDiagnostic(page);
  const { json } = await diagnosticShown(page);
  assert.deepEqual([json.widget.access, json.widget.readOnly, json.state.executor], ['full', true, 'read-only']);
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => window.__stub.refused), [], 'aucune écriture tentée');
}, { query: '?access=full&readonly=true' });

await scenario('E2E-77 Diagnostic dans un petit cadre et en anglais : la fenêtre reste dans le cadre, le texte défile, Copy et Close restent visibles ; pas de défilement de la page', async (page) => {
  await page.click('#open-settings');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.click('#open-settings');
  assert.equal(await page.locator('#open-diagnostic').innerText(), 'Copy the diagnostic…');
  await page.click('#open-diagnostic');
  await page.waitForSelector('#diagnostic-copy:not([aria-disabled="true"])');
  assert.equal(await page.locator('.modal-title').last().innerText(), 'Diagnostic');
  assert.deepEqual(await page.locator('.diag-text').evaluate((area) => [area.getAttribute('aria-label'), area.wrap]), ['Diagnostic text', 'off']);
  await page.getByRole('button', { name: 'Full', exact: true }).click();
  assert.match(await page.locator('.diag-note').innerText(), /keep this for someone helping you in private/);
  const fit = await page.evaluate(() => {
    const boxes = document.querySelectorAll('.modal-box');
    const inside = (element) => {
      const box = element.getBoundingClientRect();
      return box.left >= 0 && box.top >= 0 && box.right <= document.documentElement.clientWidth && box.bottom <= document.documentElement.clientHeight;
    };
    const area = document.querySelector('#diagnostic-text');
    return {
      box: inside(boxes[boxes.length - 1]), copy: inside(document.querySelector('#diagnostic-copy')), close: inside(boxes[boxes.length - 1].querySelector('.modal-footer').firstElementChild),
      pageScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth || document.documentElement.scrollHeight > document.documentElement.clientHeight,
      scrolls: area.scrollHeight > area.clientHeight || boxes[boxes.length - 1].querySelector('.modal-body').scrollHeight > boxes[boxes.length - 1].querySelector('.modal-body').clientHeight,
    };
  });
  assert.deepEqual(fit, { box: true, copy: true, close: true, pageScroll: false, scrolls: true });
  await page.click('#diagnostic-copy');
  await page.waitForFunction(() => /Copied|refuses to copy/.test(document.querySelector('.diag-status').innerText));
}, { viewport: SMALL });

/* ---------- L'appel `rester` de GFS (consigne 016), joué dans le faux GFS ---------- */

// La réponse de l'app à `rester` : { type, data: { repris } } ; la raison est celle du `fermer` auquel elle avait dit oui.
const askStay = (page, raison = 'explorateur') => page.evaluate((reason) => window.hote.call('rester', { raison: reason }), raison);
const lockRows = (app) => app.evaluate(() => window.__stub.store.rows.filter((row) => row.Type === 'Lock').map((row) => ({ ...row })));
const lockOwner = async (app) => ((await lockRows(app))[0] || { Config: null }).Config;
// Ce que l'app a écrit dans le verrou, dans l'ordre : son identifiant (prise ou renouvellement), ou '' (verrou rendu).
const lockWrites = (app) => app.evaluate(() => window.__stub.writes.filter((write) => write.table === window.__stub.store.name && write.values && write.values.Type === 'Lock').map((write) => write.values.Config));
const heartbeats = (app) => app.evaluate(() => window.__heartbeats.live.size);
const executions = async (app) => ((await app.locator('#log-list').innerText()).match(/exécute maintenant/g) || []).length;
const holdingLock = (app) => app.waitForFunction(() => window.__stub.store.rows.some((row) => row.Type === 'Lock' && row.Config));
const inactiveGraph = JSON.stringify({ ...JSON.parse(activeGraph), active: false });
const startedRows = [{ Type: 'Workflow', Table: 'Contacts', Active: true, Version: 3, Config: activeGraph }];
const changeStatus = (target) => push(target, { id: 1, Nom: 'A', Statut: 'Nouveau' }, { id: 1, Nom: 'A', Statut: 'Clos' });

await scenario('E2E-78 « tu restes » après un oui à « fermer » : l\'app reprend son verrou et son battement, une ligne reçue est de nouveau traitée, et elle répond { repris: true }', async (page, app) => {
  await holdingLock(app);
  const owner = await lockOwner(app);
  assert.match(owner, /^[0-9a-f]{16}$/, 'cet onglet exécute');
  assert.equal(await heartbeats(app), 1);
  assert.equal((await askClose(page, 'explorateur')).data.ferme, true);
  assert.equal(await lockOwner(app), '', 'oui : le verrou est rendu');
  assert.equal(await heartbeats(app), 0, 'et le battement est arrêté');
  assert.doesNotMatch(await app.locator('#log-list').innerText(), /autre onglet/, 'un verrou rendu n\'est pas un autre onglet qui exécute : le journal ne le dit pas');
  await changeStatus(app);
  await app.waitForTimeout(400);
  assert.deepEqual(await app.evaluate(() => window.__stub.applied), [], 'le cadre est vivant sans verrou : la ligne reçue n\'est pas traitée');
  const reply = await askStay(page, 'explorateur');
  assert.deepEqual([reply.type, reply.data], ['reponse', { repris: true }]);
  assert.equal(await lockOwner(app), owner, 'le même onglet reprend le même verrou');
  assert.equal(await heartbeats(app), 1, 'le battement est reparti, un seul');
  assert.equal(await executions(app), 2, 'le journal le dit : cet onglet exécute de nouveau');
  assert.equal(await app.locator('.modal').count(), 0, 'rien n\'est demandé à la personne');
  await push(app, { id: 1, Nom: 'A', Statut: 'Rouvert' });   // les lignes reçues pendant la pause ont déplacé le point de comparaison : un seul changement ici, un seul événement
  await app.waitForFunction(() => window.__stub.applied.length === 1);
  assert.deepEqual(await app.evaluate(() => window.__stub.applied), [['AddRecord', 'Archive', null, { Motif: 'fait' }]], 'la ligne reçue après « rester » est traitée, une fois');
  const renewed = (await lockRows(app))[0].Date;
  await app.waitForFunction((date) => window.__stub.store.rows.find((row) => row.Type === 'Lock').Date > date, renewed, { timeout: 9000 });   // le battement renouvelle le verrou
}, { host: { context: {} }, intervals: true, init: { __preloadRows: startedRows } });

await scenario('E2E-79 « tu restes » pendant que le verrou se rend encore (la réponse n\'a attendu que 3 s) : il est rendu puis repris, jamais l\'inverse', async (page, app) => {
  await holdingLock(app);
  const owner = await lockOwner(app);
  await app.evaluate(() => { window.__stub.writeDelay = 4200; });   // rendre le verrou dure plus que ce que la réponse veut attendre
  const closed = await askClose(page, 'explorateur');
  assert.equal(closed.data.ferme, true);
  assert.equal(await lockOwner(app), owner, 'la réponse est venue avant que le verrou soit rendu : il est encore en route');
  await app.evaluate(() => { window.__stub.writeDelay = 0; });
  const reply = await askStay(page, 'explorateur');
  assert.deepEqual([reply.type, reply.data], ['reponse', { repris: true }]);
  assert.equal(await lockOwner(app), owner, 'une fois la reprise répondue, le verrou est à l\'onglet');
  const written = await lockWrites(app);
  assert.deepEqual(written.slice(written.indexOf('')), ['', owner], 'rendu d\'abord, repris ensuite : la fin de la fermeture n\'efface pas la reprise');
  assert.equal(await heartbeats(app), 1);
}, { host: { context: {} }, intervals: true, init: { __preloadRows: startedRows } });

await scenario('E2E-80 « tu restes » sans rien à reprendre, ou plusieurs fois : sans danger, un seul battement, un seul exécutant', async (page, app) => {
  await holdingLock(app);
  const owner = await lockOwner(app);
  assert.deepEqual((await askStay(page, 'app')).data, { repris: true }, 'rien n\'avait été arrêté : l\'app est comme avant');
  assert.deepEqual([await lockOwner(app), await heartbeats(app)], [owner, 1]);
  assert.equal((await askClose(page, 'explorateur')).data.ferme, true);
  const [first, second] = await Promise.all([askStay(page), askStay(page)]);
  assert.deepEqual([first.data, second.data], [{ repris: true }, { repris: true }], 'deux à la fois : la même réponse');
  assert.deepEqual((await askStay(page)).data, { repris: true }, 'et une troisième, plus tard');
  assert.deepEqual([await lockOwner(app), await heartbeats(app)], [owner, 1], 'le verrou est à l\'onglet, un seul battement');
  await changeStatus(app);
  await app.waitForFunction(() => window.__stub.applied.length === 1);
  await app.waitForTimeout(600);
  assert.equal(await app.evaluate(() => window.__stub.applied.length), 1, 'la ligne est traitée une fois, pas deux');
}, { host: { context: {} }, intervals: true, init: { __preloadRows: startedRows } });

await scenario('E2E-81 « tu restes » alors qu\'un autre onglet a pris le verrou entre-temps : il tient le travail, l\'app reste en veille sans rien lui prendre et répond { repris: false }', async (page, app) => {
  await holdingLock(app);
  assert.equal((await askClose(page, 'explorateur')).data.ferme, true);
  const before = (await lockWrites(app)).length;
  await app.evaluate(() => {   // un autre onglet prend le verrou rendu et le renouvelle chaque seconde (comme `foreignLock`)
    const lock = window.__stub.store.rows.find((row) => row.Type === 'Lock');
    lock.Config = 'autre-onglet';
    lock.Date = 1;
    setInterval(() => { lock.Date += 1; }, 1000);
  });
  const reply = await askStay(page, 'explorateur');
  assert.deepEqual([reply.type, reply.data], ['reponse', { repris: false }]);
  assert.equal(await lockOwner(app), 'autre-onglet', 'le verrou de l\'autre onglet n\'est pas pris');
  assert.equal((await lockWrites(app)).length, before, 'l\'app n\'a rien écrit dans le verrou');
  assert.equal(await app.locator('#open-tab-warning').innerText(), FR.otherTab);
  assert.match(await app.locator('#log-list').innerText(), /reste en veille/);
  assert.equal(await heartbeats(app), 1, 'le battement continue : l\'app prendra le relais si l\'autre onglet disparaît');
  await changeStatus(app);
  await app.waitForTimeout(500);
  assert.deepEqual(await app.evaluate(() => window.__stub.applied), [], 'rien n\'est exécuté ici');
}, { host: { context: {} }, intervals: true, init: { __preloadRows: startedRows } });

await scenario('E2E-82 en lecture seule, GFS dit « tu restes » : rien à reprendre, { repris: false }, ni écriture, ni refus, ni battement', async (page, app) => {
  assert.equal(await isGreyed(app, '#add-node'), true, 'lecture seule');
  assert.equal((await askClose(page)).data.ferme, true);
  const reply = await askStay(page);
  assert.deepEqual([reply.type, reply.data], ['reponse', { repris: false }]);
  assert.deepEqual(await app.evaluate(() => [window.__stub.writes.length, window.__stub.refused.length, window.__heartbeats.live.size]), [0, 0, 0]);
}, { host: { context: {}, query: '&access=full&readonly=true' }, intervals: true });

await scenario('E2E-83 « tu restes » avec un workflow inactif : { repris: true }, le battement repart, et le verrou n\'est jamais écrit', async (page, app) => {
  await app.waitForSelector('.node-trigger');
  assert.equal(await heartbeats(app), 1);
  assert.equal((await askClose(page, 'explorateur')).data.ferme, true);
  assert.equal(await heartbeats(app), 0);
  const reply = await askStay(page);
  assert.deepEqual([reply.type, reply.data], ['reponse', { repris: true }]);
  assert.equal(await heartbeats(app), 1);
  assert.deepEqual(await app.evaluate(() => window.__stub.writes.map((write) => [write.kind, write.table])), [], 'aucun verrou, aucune écriture');
}, { host: { context: {} }, intervals: true, init: { __preloadRows: [{ Type: 'Workflow', Table: 'Contacts', Active: false, Version: 3, Config: inactiveGraph }] } });

/* ---------- Dans GFS : les tables internes de Grist et le presse-papiers (consigne 017) ---------- */

await scenario('E2E-84 dans GFS, le courtier refuse la lecture de _grist_Tables et _grist_Tables_column (le manifeste ne les déclare pas) : le diagnostic s\'ouvre quand même, les colonnes se lisent sans leur type, rien ne casse', async (page, app) => {
  await app.waitForSelector('.node-trigger');
  await openDiagnostic(app);
  const { json } = await diagnosticShown(app);
  assert.equal(json.widget.gfs, true);
  assert.deepEqual(json.tables, { T1: { C1: null, C2: null, C3: null }, T2: { C4: null, C5: null } }, 'les colonnes sont là, leur type manque (null) : même document que E2E-74, où les types se lisent');
  assert.deepEqual([json.state.workflow, json.workflow.problems], ['present', []], 'le reste du diagnostic est entier');
  await page.keyboard.press('Escape');   // le diagnostic, puis les Réglages
  await page.keyboard.press('Escape');
  assert.equal(await app.locator('.modal').count(), 0);
  await openDiagnostic(app);
  await app.getByRole('button', { name: 'Complet', exact: true }).click();
  const full = (await diagnosticShown(app)).json;
  assert.deepEqual(full.tables, { Contacts: { Nom: null, Statut: null, Montant: null }, Archive: { Motif: null, Source: null } }, 'en Complet aussi : les noms, pas les types');
}, { host: { context: {} }, init: { __metaTables: metaTables, __refuseGristInternal: true, __preloadRows: [{ Type: 'Workflow', Table: 'Contacts', Active: false, Version: 3, Config: inactiveGraph }] } });

await scenario('E2E-85 Diagnostic dans le cadre isolé de GFS (allow="clipboard-write", jamais allow-same-origin) : Copier copie par l\'API du presse-papiers ; si le navigateur la refuse, par la commande du navigateur', async (page, app) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await app.waitForSelector('.node-trigger');
  await openDiagnostic(app);
  const text = await app.locator('#diagnostic-text').inputValue();
  await app.evaluate(() => {
    window.__copy = { api: 0, command: 0 };
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (value) => { window.__copy.api += 1; return write(value); };
    const exec = document.execCommand.bind(document);
    document.execCommand = (name, ...rest) => { if (name === 'copy') window.__copy.command += 1; return exec(name, ...rest); };
  });
  await page.evaluate(() => navigator.clipboard.writeText('vide'));
  await app.locator('#diagnostic-copy').click();
  await app.waitForFunction(() => document.querySelector('.diag-status').innerText === 'Copié');
  assert.deepEqual(await app.evaluate(() => window.__copy), { api: 1, command: 0 }, 'le cadre laisse écrire : l\'API du presse-papiers a copié, la commande du navigateur n\'a pas servi');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), text, 'le texte collé est celui du champ');
  // Un navigateur sans accord pour le presse-papiers refuse l'API (mesuré dans Chromium sans écran : « Write permission denied ») : la commande du navigateur copie le texte sélectionné.
  await app.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError')); });
  await page.evaluate(() => navigator.clipboard.writeText('vide'));
  await app.locator('#diagnostic-copy').click();
  await app.waitForFunction(() => window.__copy.command === 1);
  assert.equal(await app.locator('.diag-status').innerText(), 'Copié');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), text, 'le même texte, copié par la commande du navigateur');
}, { host: { context: {} }, init: { __metaTables: metaTables, __refuseGristInternal: true, __preloadRows: [{ Type: 'Workflow', Table: 'Contacts', Active: false, Version: 3, Config: inactiveGraph }] } });


/* ---------- L'ouverture d'un modèle de départ (consigne 021), jouée dans le faux GFS ---------- */

// Ce que GFS passe à l'app : au démarrage, dans l'ouverture du contexte (`host.context.ouverture`) ; l'app déjà ouverte, dans les arguments de l'appel `ouvrir`.
const modelOpening = (id, extra = {}) => ({ fichier: null, type: 'automatisme', dossier: '', raison: 'modele', modele: { id }, ...extra });
// La réponse de l'app à `ouvrir` (type, data) ; holdOpen laisse l'appel en route, pour répondre à la question de l'app, et openAnswer en rend la réponse.
const askOpen = (page, args) => page.evaluate((value) => window.hote.call('ouvrir', value), args);
const holdOpen = (page, args) => page.evaluate((value) => { window.__opening = window.hote.call('ouvrir', value); }, args);
const openAnswer = (page) => page.evaluate(() => window.__opening);
// Les nœuds du graphe affiché, dans l'ordre de leur création (le type que le nom de classe porte).
const nodeTypes = (app) => app.evaluate(() => [...document.querySelectorAll('.node')].map((el) => /node-(\w+)/.exec(el.className)[1]));
// Ce que l'app a écrit pour le workflow : les lignes Workflow de la table et la clé de réglages de la vue.
const stored = (app) => app.evaluate(() => ({
  rows: (window.__stub.store ? window.__stub.store.rows : []).filter((row) => row.Type === 'Workflow').map((row) => row.Config),
  option: window.__stub.options.workflow || null,
  writes: window.__stub.writes.length,
}));
const insideCanvas = (app) => app.evaluate(() => {
  const area = document.getElementById('canvas').getBoundingClientRect();
  return [...document.querySelectorAll('.node')].every((el) => { const box = el.getBoundingClientRect(); return box.left >= area.left && box.right <= area.right && box.top >= area.top && box.bottom <= area.bottom; });
});
const modalTitle = (app) => app.locator('.modal-title').last().innerText();
// Choisit dans la liste avec recherche d'un nœud du cadre de l'app ; le clavier est celui de la page de l'hôte.
async function pickIn(page, app, id, search) {
  const field = app.locator(`#${id}`).locator('xpath=..');
  await field.locator('.ss-button').click();
  await field.locator('input').fill(search);
  await page.keyboard.press('Enter');
}
const TOTAL = 'Calculer un total à partir de deux colonnes';
const storedInactive = [{ Type: 'Workflow', Table: 'Contacts', Active: false, Version: 3, Config: inactiveGraph }];

await scenario('E2E-86 GFS ouvre l\'app sur un modèle (l\'ouverture du contexte) : le graphe entier s\'affiche, relié, sans choix, sans question ni écriture ; le premier changement l\'enregistre', async (page, app) => {
  await app.waitForSelector('.node-action');
  assert.deepEqual(await nodeTypes(app), ['trigger', 'transform', 'action']);
  assert.equal(await app.locator('.wire-group').count(), 2, 'les deux liens du modèle');
  assert.equal(await app.locator('.modal').count(), 0, 'la table n\'a pas de workflow : aucune question');
  assert.equal(await insideCanvas(app), true, 'tout le graphe tient dans le canevas');
  assert.equal(await app.locator('#model-notice').isVisible(), true);
  assert.equal(await app.locator('#model-notice').innerText(), `Modèle « ${TOTAL} » ouvert : rien n'est enregistré avant votre première modification. Choisissez ensuite vos colonnes.`);
  assert.equal(await app.locator('#toggle-active').innerText(), 'Activer', 'jamais actif à l\'ouverture');
  await app.waitForTimeout(800);   // bien plus que les 300 ms de l'enregistrement automatique
  assert.deepEqual(await stored(app), { rows: [], option: null, writes: 0 }, 'rien n\'est écrit avant un geste de la personne');
  await pickIn(page, app, 'trigger-1-column', 'statut');
  await app.waitForFunction(() => window.__stub.store.rows.some((row) => row.Type === 'Workflow'));
  const graph = JSON.parse((await stored(app)).rows[0]);
  assert.deepEqual(graph.nodes.map((node) => node.type), ['trigger', 'transform', 'action']);
  assert.equal(graph.nodes[0].config.column, 'Statut', 'le choix de la personne');
  assert.deepEqual([graph.nodes[1].config.name, graph.nodes[1].config.op, graph.nodes[2].config.value], ['total', 'mul', '{total}'], 'le modèle tel qu\'il s\'est ouvert');
  assert.equal(await app.locator('#model-notice').isHidden(), true, 'le modèle est maintenant le workflow de la table');
}, { host: { context: { ouverture: modelOpening('total-calcule') } } });

await scenario('E2E-87 l\'app est déjà ouverte : `ouvrir` montre le modèle et répond { ouvert: true } ; un autre modèle le remplace sans question tant que rien n\'y a changé', async (page, app) => {
  assert.deepEqual(await nodeTypes(app), [], 'un éditeur vide au départ');
  const first = await askOpen(page, modelOpening('seuil-a-verifier'));
  assert.deepEqual([first.type, first.data], ['reponse', { ouvert: true }]);
  assert.deepEqual(await nodeTypes(app), ['trigger', 'condition', 'action']);
  assert.match(await app.locator('#model-notice').innerText(), /^Modèle « Marquer une ligne quand un montant dépasse un seuil » ouvert/);
  const second = await askOpen(page, modelOpening('valeur-a-la-creation'));
  assert.deepEqual([second.type, second.data], ['reponse', { ouvert: true }]);
  assert.deepEqual(await nodeTypes(app), ['trigger', 'action'], 'le second modèle a pris la place du premier');
  assert.match(await app.locator('#model-notice').innerText(), /^Modèle « Remplir une colonne à la création d'une ligne » ouvert/);
  assert.equal(await app.locator('.modal').count(), 0, 'un modèle que personne n\'a modifié n\'est pas du travail à protéger : aucune question');
  assert.equal(await insideCanvas(app), true);
  await app.waitForTimeout(800);
  assert.deepEqual(await stored(app), { rows: [], option: null, writes: 0 }, 'rien n\'est écrit');
  assert.match(await app.locator('#log-list').innerText(), /Modèle « Remplir une colonne à la création d'une ligne » ouvert depuis Grist Factory Suite/, 'le journal le dit');
}, { host: { context: {} } });

await scenario('E2E-88 un identifiant inconnu, un autre type, un modèle sans identifiant : { ouvert: false }, une fenêtre le dit, et l\'éditeur reste vide (jamais un éditeur vide « à la place »)', async (page, app) => {
  const refused = [
    modelOpening('inconnu'),
    modelOpening('total-calcule', { type: 'document' }),
    { fichier: null, type: 'automatisme', dossier: '', raison: 'modele' },
  ];
  for (const args of refused) {
    const reply = await askOpen(page, args);
    assert.deepEqual([reply.type, reply.data], ['reponse', { ouvert: false }], JSON.stringify(args));
    assert.equal(await modalTitle(app), 'Modèle non ouvert');
    assert.equal(await app.locator('.modal-body').last().innerText(), 'Ce modèle n\'existe pas dans cette version d\'Automation+ : rien n\'a été ouvert.');
    await app.getByRole('button', { name: 'Fermer' }).click();
    assert.equal(await app.locator('.modal').count(), 0);
    assert.deepEqual(await nodeTypes(app), [], 'rien n\'est ouvert');
    assert.equal(await app.locator('#model-notice').isHidden(), true);
  }
  assert.deepEqual(await stored(app), { rows: [], option: null, writes: 0 });
}, { host: { context: {} } });

await scenario('E2E-89 la table a déjà un workflow : l\'app demande avant de le remplacer ; Échap garde tout et répond { ouvert: false } ; « Remplacer » ouvre le modèle, et le document ne change qu\'au premier geste', async (page, app) => {
  await app.waitForSelector('.node-action');
  const before = await stored(app);
  await holdOpen(page, modelOpening('total-calcule'));
  await app.waitForSelector('.modal');
  assert.equal(await modalTitle(app), 'Remplacer le workflow de cette table ?');
  assert.equal(await app.locator('.modal-body').last().innerText(), `Cette table a déjà un workflow. Le modèle « ${TOTAL} » le remplace dès votre première modification ; d'ici là, rien n'est enregistré.`);
  assert.equal(await app.evaluate(() => document.activeElement.textContent), 'Garder le workflow', 'le focus est sur le choix prudent');
  await page.keyboard.press('Escape');
  const refused = await openAnswer(page);
  assert.deepEqual([refused.type, refused.data], ['reponse', { ouvert: false }]);
  assert.deepEqual(await nodeTypes(app), ['trigger', 'action'], 'le workflow de la table est toujours là');
  assert.equal(await app.locator('#model-notice').isHidden(), true);
  assert.deepEqual(await stored(app), before, 'rien n\'est écrit');
  await holdOpen(page, modelOpening('total-calcule'));
  await app.getByRole('button', { name: 'Remplacer', exact: true }).click();
  const accepted = await openAnswer(page);
  assert.deepEqual([accepted.type, accepted.data], ['reponse', { ouvert: true }]);
  assert.deepEqual(await nodeTypes(app), ['trigger', 'transform', 'action'], 'le modèle est affiché');
  await app.waitForTimeout(800);
  assert.deepEqual(await stored(app), before, 'ouvert, le modèle n\'est pas enregistré : le workflow du document est intact');
  await pickIn(page, app, 'trigger-1-column', 'statut');
  await app.waitForFunction(() => JSON.parse(window.__stub.store.rows.find((row) => row.Type === 'Workflow').Config).nodes.length === 3);
  assert.equal(await app.locator('#model-notice').isHidden(), true);
}, { host: { context: {} }, init: { __preloadRows: storedInactive } });

await scenario('E2E-90 le workflow de la table est actif : la question le dit ; Annuler le laisse exécuter, « Remplacer » l\'arrête dans cet onglet (le verrou est rendu), le document garde le workflow actif jusqu\'au premier geste', async (page, app) => {
  await holdingLock(app);
  const owner = await lockOwner(app);
  await holdOpen(page, modelOpening('total-calcule'));
  await app.waitForSelector('.modal');
  assert.match(await app.locator('.modal-body').last().innerText(), /^Cette table a déjà un workflow activé\. En ouvrant le modèle/);
  await app.getByRole('button', { name: 'Garder le workflow' }).click();
  assert.equal((await openAnswer(page)).data.ouvert, false);
  assert.equal(await app.locator('#toggle-active').innerText(), 'Désactiver', 'le workflow continue');
  assert.equal(await lockOwner(app), owner, 'cet onglet garde le verrou');
  await holdOpen(page, modelOpening('total-calcule'));
  await app.getByRole('button', { name: 'Remplacer', exact: true }).click();
  assert.equal((await openAnswer(page)).data.ouvert, true);
  assert.equal(await app.locator('#toggle-active').innerText(), 'Activer', 'le modèle n\'est pas actif');
  assert.equal(await app.locator('#open-tab-warning').isHidden(), true);
  await app.waitForFunction(() => !window.__stub.store.rows.find((row) => row.Type === 'Lock').Config, null, { timeout: 9000 });   // au battement suivant, cet onglet n'exécute plus
  const row = await app.evaluate(() => window.__stub.store.rows.find((entry) => entry.Type === 'Workflow'));
  assert.deepEqual([row[key('Active')], row.Config], [true, activeGraph], 'le document n\'a rien reçu : son workflow reste enregistré comme actif');
}, { host: { context: {} }, intervals: true, init: { __preloadRows: startedRows } });

await scenario('E2E-91 l\'ouverture du contexte tombe sur une table qui a déjà un workflow : la question vient après le démarrage ; « Garder le workflow » laisse l\'app comme elle était', async (page, app) => {
  await app.waitForSelector('.modal');
  assert.equal(await modalTitle(app), 'Remplacer le workflow de cette table ?');
  assert.deepEqual(await nodeTypes(app), ['trigger', 'action'], 'le workflow de la table est affiché derrière la question');
  const before = await stored(app);
  await app.getByRole('button', { name: 'Garder le workflow' }).click();
  await app.waitForTimeout(500);
  assert.equal(await app.locator('.modal').count(), 0, 'une seule question');
  assert.deepEqual(await nodeTypes(app), ['trigger', 'action']);
  assert.equal(await app.locator('#model-notice').isHidden(), true);
  assert.deepEqual(await stored(app), before);
}, { host: { context: { ouverture: modelOpening('statut-vers-archive') } }, init: { __preloadRows: storedInactive } });

await scenario('E2E-92 sans la table du widget : sa question vient d\'abord, avant le modèle ; refusée, l\'éditeur reste utilisable avec le modèle, dont le premier changement va dans les réglages de la vue', async (page, app) => {
  await app.waitForSelector('.modal');
  assert.equal(await modalTitle(app), 'Créer la table du widget dans ce document ?');
  assert.deepEqual(await nodeTypes(app), [], 'le modèle attend la réponse');
  await app.getByRole('button', { name: 'Ne pas créer' }).click();
  await app.waitForSelector('.node-action');
  assert.deepEqual(await nodeTypes(app), ['trigger', 'condition', 'action']);
  assert.equal(await app.locator('.modal').count(), 0, 'pas de deuxième question');
  await app.waitForTimeout(800);
  assert.deepEqual(await app.evaluate(() => [window.__stub.options.workflow || null, window.__stub.writes.length]), [null, 0], 'rien n\'est écrit');
  await pickIn(page, app, 'trigger-1-column', 'montant');
  await app.waitForFunction(() => window.__stub.options.workflow);
  const graph = JSON.parse(await app.evaluate(() => window.__stub.options.workflow));
  assert.deepEqual([graph.nodes.map((node) => node.type), graph.nodes[0].config.column, graph.nodes[1].config.checks[0].operator], [['trigger', 'condition', 'action'], 'Montant', 'gt']);
  assert.equal(await app.evaluate(() => Object.keys(window.__stub.docTables)).then((names) => names.some((name) => name.startsWith('Automation'))), false, 'la table n\'a pas été créée');
}, { host: { context: { ouverture: modelOpening('seuil-a-verifier') } }, noTables: true });

await scenario('E2E-93 en lecture seule : { ouvert: false } et la raison dite, au démarrage comme par `ouvrir` ; ni écriture ni refus de Grist', async (page, app) => {
  await app.waitForSelector('.modal');
  assert.equal(await modalTitle(app), 'Modèle non ouvert');
  assert.equal(await app.locator('.modal-body').last().innerText(), 'Ce document est en lecture seule : un modèle ne peut pas y être ouvert ni enregistré.');
  await app.getByRole('button', { name: 'Fermer' }).click();
  const reply = await askOpen(page, modelOpening('total-calcule'));
  assert.deepEqual([reply.type, reply.data], ['reponse', { ouvert: false }]);
  assert.match(await app.locator('.modal-body').last().innerText(), /lecture seule/);
  assert.deepEqual(await nodeTypes(app), []);
  assert.deepEqual(await app.evaluate(() => [window.__stub.writes.length, window.__stub.refused.length]), [0, 0]);
}, { host: { context: { ouverture: modelOpening('total-calcule') }, query: '&access=full&readonly=true' } });

await scenario('E2E-94 un workflow que cette version ne lit pas : jamais écrasé par un modèle, { ouvert: false } et la raison dite', async (page, app) => {
  await app.waitForSelector('#locked:not([hidden])');
  const reply = await askOpen(page, modelOpening('total-calcule'));
  assert.deepEqual([reply.type, reply.data], ['reponse', { ouvert: false }]);
  assert.equal(await app.locator('.modal-body').last().innerText(), 'Cette table garde un workflow que cette version ne sait pas lire : le modèle n\'est pas ouvert, pour ne pas l\'écraser.');
  assert.deepEqual(await nodeTypes(app), []);
  await assertUntouched(app, 'la ligne illisible n\'est pas touchée');
}, { host: { context: {} }, init: { __preloadRows: [{ Type: 'Workflow', Table: 'Contacts', Active: true, Version: 4, Config: newerGraph }] } });

await scenario('E2E-95 en anglais, dans un cadre de 700 × 400 : le bandeau et la question suivent la langue, et tout le modèle tient dans le canevas', async (page, app) => {
  await app.click('#open-settings');
  await app.getByRole('button', { name: 'EN', exact: true }).click();
  await page.keyboard.press('Escape');
  assert.equal((await askOpen(page, modelOpening('copie-depuis-une-table'))).data.ouvert, true);
  assert.deepEqual(await nodeTypes(app), ['trigger', 'lookup', 'action']);
  assert.equal(await app.locator('#model-notice').innerText(), 'Template “Copy a value from another table” opened: nothing is saved until you make your first change. Then choose your columns.');
  assert.equal(await insideCanvas(app), true, 'à 700 × 400, le graphe est réduit pour tenir');
  assert.ok((await app.evaluate(() => getComputedStyle(document.querySelector('.world')).transform)) !== 'none');
  await pickIn(page, app, 'trigger-1-column', 'nom');
  await holdOpen(page, modelOpening('total-calcule'));
  await app.waitForSelector('.modal');
  assert.equal(await modalTitle(app), 'Replace this table\'s workflow?');
  assert.deepEqual(await app.evaluate(() => [...document.querySelectorAll('.modal-footer button')].map((button) => button.textContent)), ['Keep the workflow', 'Replace']);
  await page.keyboard.press('Escape');
  assert.equal((await openAnswer(page)).data.ouvert, false);
}, { host: { context: {} }, viewport: { width: 700, height: 400 } });

await scenario('E2E-96 un modèle que personne n\'a modifié ne retient pas l\'app : GFS demande de fermer, la réponse est oui tout de suite, rien n\'est écrit', async (page, app) => {
  assert.equal((await askOpen(page, modelOpening('total-calcule'))).data.ouvert, true);
  const reply = await askClose(page, 'explorateur');
  assert.deepEqual([reply.type, reply.data], ['reponse', { ferme: true }]);
  assert.equal(await app.locator('.modal').count(), 0);
  assert.deepEqual(await stored(app), { rows: [], option: null, writes: 0 });
}, { host: { context: {} } });


await scenario('E2E-97 sans la table du widget, le workflow est dans les réglages de la vue : il compte comme un workflow à remplacer, la question se pose, et « Remplacer » le remplace à la première modification', async (page, app) => {
  await app.waitForSelector('.modal');
  assert.equal(await modalTitle(app), 'Créer la table du widget dans ce document ?');
  await app.getByRole('button', { name: 'Ne pas créer' }).click();
  await app.waitForSelector('.modal-title:has-text("Remplacer le workflow de cette table ?")');
  assert.deepEqual(await nodeTypes(app), ['trigger', 'action'], 'le workflow des réglages est affiché derrière la question');
  assert.match(await app.locator('.modal-body').last().innerText(), /workflow activé/, 'il est actif : la question le dit');
  await app.getByRole('button', { name: 'Remplacer', exact: true }).click();
  assert.deepEqual(await nodeTypes(app), ['trigger', 'transform', 'action']);
  assert.equal(await app.evaluate(() => window.__stub.options.workflow), activeGraph, 'les réglages de la vue n\'ont rien reçu');
  await pickIn(page, app, 'trigger-1-column', 'statut');
  await app.waitForFunction((before) => window.__stub.options.workflow !== before, activeGraph);
  assert.deepEqual(JSON.parse(await app.evaluate(() => window.__stub.options.workflow)).nodes.map((node) => node.type), ['trigger', 'transform', 'action']);
}, { host: { context: { ouverture: modelOpening('total-calcule') } }, noTables: true, init: { __preloadOptions: { workflow: activeGraph } } });

await scenario('E2E-98 les réglages de la vue arrivent après la fin du démarrage : le modèle les attend, voit le workflow qu\'ils portent et demande, au lieu de l\'écraser en silence', async (page, app) => {
  await app.waitForSelector('.modal-title:has-text("Remplacer le workflow de cette table ?")');
  assert.deepEqual(await nodeTypes(app), ['trigger', 'action'], 'le workflow des réglages est chargé avant la question');
  await app.getByRole('button', { name: 'Garder le workflow' }).click();
  assert.deepEqual(await nodeTypes(app), ['trigger', 'action']);
  assert.equal(await app.evaluate(() => window.__stub.options.workflow), activeGraph);
}, { host: { context: { ouverture: modelOpening('total-calcule') } }, init: { __optionsDelay: 700, __preloadOptions: { workflow: activeGraph } } });


await scenario('E2E-99 une modification attend son enregistrement quand la personne remplace le workflow par un modèle : elle est écrite d\'abord, le modèle ne la remplace pas en silence', async (page, app) => {
  await app.evaluate(() => { window.__stub.writeDelay = 1200; });
  await addTrigger(page, app);   // l'écriture attend 300 ms, puis dure 1,2 s : le document n'a rien reçu
  assert.equal(await workflowRow(app), null);
  await holdOpen(page, modelOpening('total-calcule'));
  await app.getByRole('button', { name: 'Remplacer', exact: true }).click();
  assert.equal((await openAnswer(page)).data.ouvert, true);
  assert.deepEqual(await nodeTypes(app), ['trigger', 'transform', 'action'], 'le modèle est affiché');
  assert.deepEqual(JSON.parse((await workflowRow(app)).Config).nodes.map((node) => node.type), ['trigger'], 'le document a reçu ce que la personne avait fait avant, pas le modèle');
  await app.waitForTimeout(1000);   // la minuterie de 300 ms, si elle était restée, aurait écrit le modèle
  assert.deepEqual(JSON.parse((await workflowRow(app)).Config).nodes.map((node) => node.type), ['trigger']);
}, { host: { context: {} } });

// La barre de GFS ne recouvre pas le modèle qui s'ouvre : le graphe se cadre dans le canevas privé de ce que la barre en prend (le bandeau « modèle ouvert » a déjà pris sa hauteur).
for (const edge of ['haut', 'bas', 'gauche', 'droite']) {
  await scenario(`E2E-100 barre ${edge === 'haut' || edge === 'bas' ? 'en ' : 'à '}${edge} : le modèle s'ouvre cadré hors de la zone que la barre de GFS recouvre, tout dans le canevas`, async (page, app) => {
    await app.waitForSelector('.node-action');
    await settled(app);
    assert.deepEqual(await nodeTypes(app), ['trigger', 'condition', 'action']);
    assert.equal(await app.locator('#model-notice').isVisible(), true);
    const { zone } = BARS[edge];
    const hits = await app.evaluate((area) => [...document.querySelectorAll('.node')].filter((el) => {
      const box = el.getBoundingClientRect();
      return box.left < area.x + area.largeur - 0.5 && area.x + 0.5 < box.right && box.top < area.y + area.hauteur - 0.5 && area.y + 0.5 < box.bottom;
    }).map((el) => el.id || el.className), zone);
    assert.deepEqual(hits, [], 'aucun nœud sous la barre');
    assert.equal(await insideCanvas(app), true, 'tout le graphe tient dans le canevas');
  }, { host: { context: { barre: BARS[edge], ambiance: null, ouverture: modelOpening('statut-vers-archive') } }, viewport: SMALL });
}

/* ---------- Le relais des appels bloqués (consigne 024, règle S8 du guide des apps ; kit 0.25.0) ----------
   Le faux GFS reçoit ce que l'app lui dit quand la politique de sa page bloque un appel : l'hôte seul, jamais le chemin, les paramètres ni le fragment (contrats de GFS 5.4, point 14). */
const relayed = (page) => page.evaluate(() => window.hote.received().filter((m) => m.nom === 'securite' && m.args.quoi === 'bloque').map((m) => m.args));

await scenario('E2E-101 un appel que la politique de la page bloque (fetch, image, script) est dit à GFS avec son hôte seul : ni chemin, ni paramètres, ni fragment ; la même violation ne repart pas', async (page, app) => {
  await app.evaluate(() => {
    fetch('https://exemple.test/x?secret=1#frag').catch(() => null);
    new Image().src = 'https://img.exemple.test/pixel.png?token=2';
    const script = document.createElement('script');
    script.src = 'https://scripts.exemple.test/a.js?key=3';
    document.head.append(script);
  });
  await page.waitForFunction(() => window.hote.received().filter((m) => m.nom === 'securite' && m.args.quoi === 'bloque').length >= 3);
  const seen = await relayed(page);
  assert.deepEqual(seen.map((args) => [args.directive, args.cible]).sort(), [['connect-src', 'exemple.test'], ['img-src', 'img.exemple.test'], ['script-src-elem', 'scripts.exemple.test']]);
  for (const args of seen) {
    assert.deepEqual(Object.keys(args).sort(), ['cible', 'directive', 'disposition', 'fois', 'quoi', 'source']);
    assert.equal(args.disposition, 'enforce');
    assert.equal(args.fois, 1);
  }
  assert.doesNotMatch(JSON.stringify(await page.evaluate(() => window.hote.received())), /secret|frag|pixel|token|a\.js|key=3|\/x\b/, 'ni chemin, ni paramètres, ni fragment dans ce que GFS a reçu');
  await app.evaluate(() => fetch('https://exemple.test/x?secret=1#frag').catch(() => null));
  await app.waitForTimeout(500);
  assert.equal((await relayed(page)).length, 3, 'la même violation ne repart pas à la deuxième fois');
}, { host: { context: {} }, tolerated: [/exemple\.test/] });

// Limite mesurée, dite à GFS (GFS-ETAT.md, S8) : les scripts classiques de la page s'évaluent avant le module qui démarre le relais (un module n'est évalué qu'une fois la page lue). Un appel que l'un d'eux
// fait en se chargeant (ici, une ligne de plus en tête de js/theme.js, le premier script de la page) est bloqué par la politique, vu par une écoute posée dès le départ, et pas relayé.
await scenario('E2E-102 limite connue : un appel bloqué pendant le chargement des scripts classiques, avant le module du relais, n\'est pas relayé (la politique le bloque quand même) ; celui d\'après l\'est', async (page, app) => {
  await app.evaluate(() => fetch('https://after-module.test/y?secret=2').catch(() => null));
  await page.waitForFunction(() => window.hote.received().some((m) => m.nom === 'securite' && m.args.quoi === 'bloque'));
  await app.waitForTimeout(300);
  assert.ok((await app.evaluate(() => window.__early)).some((uri) => uri.startsWith('https://early-classic.test/')), 'la politique a bien bloqué l\'appel d\'avant le module (une écoute posée dès le départ l\'a vu)');
  assert.deepEqual((await relayed(page)).map((args) => args.cible), ['after-module.test'], 'seul l\'appel d\'après le module est relayé ; si celui d\'avant l\'est aussi, le kit a changé : relire la ligne S8 de GFS-ETAT.md et la question qui l\'accompagne');
}, {
  host: { context: {} }, tolerated: [/early-classic\.test|after-module\.test/],
  initScript: () => { window.__early = []; document.addEventListener('securitypolicyviolation', (event) => window.__early.push(event.blockedURI)); },
  routes: [['**/js/theme.js*', async (route) => {
    const reply = await route.fetch();
    await route.fulfill({ response: reply, body: `fetch('https://early-classic.test/a?secret=1').catch(() => {});\n${await reply.text()}` });
  }]],
});

// Combien d'écoutes de `securitypolicyviolation` la page pose : seule, aucune ; sous GFS, la seule du relais.
const countViolationListeners = () => {
  window.__violationListeners = 0;
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, ...rest) {
    if (type === 'securitypolicyviolation') window.__violationListeners += 1;
    return add.call(this, type, ...rest);
  };
};
await scenario('E2E-103 seule dans Grist, la page n\'écoute aucune violation de sa politique : il n\'y a personne à qui la dire', async (page) => {
  await page.waitForSelector('#add-node');
  assert.equal(await page.evaluate(() => window.__violationListeners), 0);
}, { initScript: countViolationListeners });

await scenario('E2E-104 sous GFS, la page n\'a qu\'une écoute des violations de sa politique, celle du relais', async (page, app) => {
  assert.equal(await app.evaluate(() => window.__violationListeners), 1);
}, { host: { context: {} }, initScript: countViolationListeners });

/* ---------- Consigne 028 de GFS : tout en anglais, sous le préfixe `Automation_` ---------- */
// Un document neuf prend la table `Automation_Store` et les colonnes anglaises ; un document d'avant la 0.15.6 garde `Automation` et ses colonnes françaises, que l'app lit et écrit
// sous ces noms, sans rien renommer. Ces scénarios fixent eux-mêmes le jeu de noms du document (`__legacyNames`), quel que soit E2E_NAMES.

const ENGLISH_COLUMNS = ['Type', 'Table', 'Date', 'Active', 'Version', 'Summary', 'Config', 'Event', 'Row', 'Result', 'Detail', 'Author'];
const FRENCH_COLUMNS = Object.values(LEGACY_KEYS);
const ENGLISH_SIX = Object.keys(LEGACY_KEYS);
const tableNames = (app) => app.evaluate(() => Object.keys(window.__stub.docTables));
const widgetRows = (app, name) => app.evaluate((table) => window.__stub.docTables[table].rows.map((row) => ({ ...row })), name);
const widgetWrites = (app) => app.evaluate(() => window.__stub.writes.filter((write) => write.table && write.table.startsWith('Automation')).length);
const showLog = async (app) => {
  if (!(await app.locator('#log-list').isVisible())) await app.click('#toggle-logs');
  return app.locator('#log-list').innerText();
};

await scenario('E2E-105 un document neuf : la question nomme `Automation_Store`, la table naît avec les douze colonnes anglaises et la formule d\'auteur, et tout s\'y écrit sous ces noms', async (page) => {
  await page.waitForSelector('[role=dialog]');
  assert.match(await page.locator('.modal-body').innerText(), /nommée Automation_Store/);
  await page.getByRole('button', { name: 'Créer la table' }).click();
  const created = await page.evaluate(() => window.__stub.writes.find((write) => write.kind === 'AddTable'));
  assert.equal(created.table, 'Automation_Store');
  assert.deepEqual(created.row.map((column) => column.id), ENGLISH_COLUMNS);
  const author = created.row.find((column) => column.id === 'Author');
  assert.deepEqual([author.formula, author.isFormula], ['user.Email', false], 'Author garde sa formule déclenchée à la création de la ligne');
  assert.deepEqual(await tableNames(page), ['Automation_Store'], 'une seule table de plus, jamais `Automation`');
  await buildFlow(page);
  await activateAndClose(page);
  const rows = await widgetRows(page, 'Automation_Store');
  const workflow = rows.find((row) => row.Type === 'Workflow');
  assert.deepEqual([workflow.Active, typeof workflow.Summary, workflow.Version], [true, 'string', 3]);
  const log = rows.find((row) => row.Type === 'Log' && row.Event === 'update');
  assert.deepEqual([log.Table, log.Row, log.Result], ['Contacts', 1, 'success']);
  assert.ok(rows.some((row) => row.Type === 'Lock' && row.Config), 'le verrou aussi');
  assert.deepEqual(rows.flatMap((row) => Object.keys(row).filter((name) => FRENCH_COLUMNS.includes(name) && !ENGLISH_COLUMNS.includes(name))), [], 'aucun nom français écrit');
}, { noTables: true, init: { __legacyNames: false } });

await scenario('E2E-106 un document d\'avant la 0.15.6 (table `Automation`, colonnes françaises) : aucune question, aucune table de plus, le graphe est lu et le journal, le verrou et le graphe s\'écrivent sous les noms français', async (page) => {
  await page.waitForSelector('#add-node');
  await page.waitForFunction(() => document.querySelectorAll('.node').length === 2, null, { timeout: 5000 });
  assert.equal(await page.locator('[role=dialog]').count(), 0, 'pas de question : la table existe');
  assert.match(await showLog(page), /modification ligne 1 : réussi \(moi@exemple.fr\)/, 'le journal du document est relu, auteur compris (colonnes Evenement, Ligne, Resultat, Auteur)');
  await page.waitForFunction(() => window.__stub.docTables.Automation.rows.some((row) => row.Type === 'Lock' && row.Config));
  await push(page, { id: 1, Nom: 'A', Statut: 'Nouveau' }, { id: 1, Nom: 'A', Statut: 'Clos' });
  await page.waitForFunction(() => window.__stub.docTables.Automation.rows.filter((row) => row.Type === 'Log').length === 3);
  await page.click('#toggle-active');   // la désactivation est écrite dans le graphe et tracée dans le journal
  await page.waitForFunction(() => window.__stub.docTables.Automation.rows.filter((row) => row.Type === 'Log').length === 4 && window.__stub.docTables.Automation.rows.find((row) => row.Type === 'Workflow').Actif === false);
  const rows = await widgetRows(page, 'Automation');
  const logs = rows.filter((row) => row.Type === 'Log');
  assert.deepEqual([logs[2].Evenement, logs[2].Ligne, logs[2].Resultat, logs[3].Evenement], ['update', 1, 'success', 'deactivate'], 'après les deux lignes d\'avant : l\'exécution, puis la désactivation');
  assert.equal(rows.find((row) => row.Type === 'Workflow').Resume.length > 0, true, 'le résumé du graphe va dans la colonne Resume');
  assert.deepEqual(rows.flatMap((row) => Object.keys(row).filter((name) => ENGLISH_SIX.includes(name))), [], 'aucune colonne anglaise écrite');
  assert.deepEqual(await tableNames(page), ['Automation'], 'ni table de plus, ni table renommée');
  assert.equal(await page.evaluate(() => window.__stub.writes.some((write) => write.kind === 'AddTable')), false, 'aucune table créée');
  assert.deepEqual(await page.evaluate(() => window.__stub.docTables.Automation.columns), ['Type', 'Table', 'Date', 'Actif', 'Version', 'Resume', 'Config', 'Evenement', 'Ligne', 'Resultat', 'Detail', 'Auteur'].map((name) => name), 'les colonnes ne sont pas renommées');
}, { init: { __legacyNames: true, __preloadLogs: 2, __preloadRows: activeRows } });

await scenario('E2E-107 la table du widget est renommée dans le document pendant que l\'app est ouverte : l\'écriture relit les noms et recommence une fois, sans message', async (page) => {
  await page.waitForSelector('#add-node');
  await buildFlow(page);
  await page.waitForFunction(() => window.__stub.docTables.Automation.rows.some((row) => row.Type === 'Workflow'));
  await page.evaluate(() => {   // un autre onglet, une autre personne ou une restauration
    window.__stub.docTables.Automation_Store = window.__stub.docTables.Automation;
    window.__stub.docTables.Automation_Store.name = 'Automation_Store';
    delete window.__stub.docTables.Automation;
  });
  await page.click('#toggle-active');
  await page.waitForFunction(() => window.__stub.docTables.Automation_Store.rows.find((row) => row.Type === 'Workflow').Actif === true);
  assert.deepEqual(await tableNames(page), ['Automation_Store'], 'rien n\'est recréé');
  assert.doesNotMatch(await showLog(page), /Rechargez la page/);
  const rows = await widgetRows(page, 'Automation_Store');
  assert.equal(rows.filter((row) => row.Type === 'Workflow').length, 1, 'la ligne du workflow est mise à jour, pas doublée');
}, { init: { __legacyNames: true } });

await scenario('E2E-108 la table du widget disparaît pendant que l\'app est ouverte : le journal dit « Rechargez la page » une seule fois, et plus rien n\'est écrit', async (page) => {
  await page.waitForSelector('#add-node');
  await buildFlow(page);
  await page.waitForFunction(() => window.__stub.docTables.Automation_Store.rows.some((row) => row.Type === 'Workflow'));
  await page.evaluate(() => { delete window.__stub.docTables.Automation_Store; });
  await page.click('#toggle-active');
  await page.waitForFunction(() => /Rechargez la page/.test(document.querySelector('#log-list').textContent));
  const before = await widgetWrites(page);
  await page.click('#toggle-active');
  await page.click('#toggle-active');
  await page.waitForTimeout(700);
  assert.equal(await widgetWrites(page), before, 'plus aucune écriture dans la table du widget');
  const text = await showLog(page);
  assert.equal((text.match(/Rechargez la page/g) || []).length, 1, 'dit une seule fois');
  assert.equal(await page.evaluate(() => Object.keys(window.__stub.docTables).length), 0, 'rien n\'est recréé de lui-même');
}, { init: { __legacyNames: false } });

// Le graphe d'un workflow à lire, dans le jeu de noms de la table où il est rangé : la table qui a des lignes sert, la nouvelle si les deux en ont (comme GFS).
const oldRow = { Type: 'Workflow', Table: 'Contacts', Actif: false, Version: 3, Config: inactiveGraph };
const newRow = { Type: 'Workflow', Table: 'Contacts', Active: false, Version: 3, Config: inactiveGraph };
const bothTables = (oldRows, newRows) => ({ __legacyNames: false, __preloadTables: { Automation: FRENCH_COLUMNS_ORDER },
  __preloadTableRows: { Automation: oldRows, Automation_Store: newRows } });
const FRENCH_COLUMNS_ORDER = ['Type', 'Table', 'Date', 'Actif', 'Version', 'Resume', 'Config', 'Evenement', 'Ligne', 'Resultat', 'Detail', 'Auteur'];

await scenario('E2E-109 le document porte les deux tables du widget : l\'app lit celle qui a des lignes, la nouvelle si les deux en ont, et n\'en crée ni n\'en renomme aucune', async (page) => {
  await page.waitForSelector('#add-node');
  await page.waitForTimeout(800);   // le démarrage a lu le document : s'il avait voulu créer une table, il l'aurait demandé
  assert.equal(await page.locator('[role=dialog]').count(), 0, 'aucune question : la table existe');
  assert.deepEqual(await tableNames(page), ['Automation_Store', 'Automation']);
  assert.equal(await page.evaluate(() => window.__stub.writes.some((write) => write.kind === 'AddTable')), false);
}, { init: bothTables([], []) });

await scenario('E2E-110 les deux tables du widget, seule l\'ancienne a des lignes : son graphe est relu, et les écritures vont dans l\'ancienne', async (page) => {
  await page.waitForFunction(() => document.querySelectorAll('.node').length === 2, null, { timeout: 5000 });
  await page.click('#toggle-active');
  await page.waitForFunction(() => window.__stub.docTables.Automation.rows.find((row) => row.Type === 'Workflow').Actif === true);
  assert.deepEqual(await page.evaluate(() => window.__stub.docTables.Automation_Store.rows), [], 'la table anglaise reste vide : elle n\'est pas utilisée');
}, { init: bothTables([oldRow], []) });

await scenario('E2E-111 les deux tables du widget ont des lignes : la nouvelle sert', async (page) => {
  await page.waitForFunction(() => document.querySelectorAll('.node').length === 2, null, { timeout: 5000 });
  await page.click('#toggle-active');
  await page.waitForFunction(() => window.__stub.docTables.Automation_Store.rows.find((row) => row.Type === 'Workflow').Active === true);
  assert.equal(await page.evaluate(() => window.__stub.docTables.Automation.rows.find((row) => row.Type === 'Workflow').Actif), false, 'l\'ancienne n\'est pas touchée');
}, { init: bothTables([oldRow], [newRow]) });

// ---------- Consigne 030 : « système » est le mode de Grist, puis celui du système ; le choix de la personne passe devant ----------

const appTheme = (target) => target.evaluate(() => document.documentElement.dataset.theme);
const pickTheme = async (target, name) => {
  await target.click('#open-settings');
  await target.getByRole('button', { name, exact: true }).click();
  await target.keyboard.press('Escape');
};

await scenario('E2E-112 le navigateur est en clair, Grist en sombre : en « système », l\'app est sombre (le mode de Grist, jamais celui du navigateur seul)', async (page) => {
  assert.equal(await appTheme(page), 'dark');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).colorScheme), 'dark', 'les contrôles natifs suivent');
  await page.click('#open-settings');
  assert.equal(await page.getByRole('button', { name: 'Système' }).getAttribute('aria-pressed'), 'true', 'le panneau dit « Système », un seul mode');
  assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), false, 'le navigateur est bien en clair');
}, { init: { __gristAppearance: 'dark' }, colorScheme: 'light' });

await scenario('E2E-113 le navigateur est en sombre, Grist en clair : en « système », l\'app est claire', async (page) => {
  assert.equal(await appTheme(page), 'light');
  assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), true, 'le navigateur est bien en sombre');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).colorScheme), 'light');
}, { init: { __gristAppearance: 'light' }, colorScheme: 'dark' });

await scenario('E2E-114 le choix de la personne passe devant Grist, et « Système » le rend : clair puis sombre, gardés au rechargement', async (page) => {
  assert.equal(await appTheme(page), 'dark', 'Grist en sombre, rien de choisi');
  await pickTheme(page, 'Clair');
  assert.equal(await appTheme(page), 'light', 'le choix clair passe devant Grist');
  await page.evaluate(() => document.documentElement.setAttribute('data-grist-appearance', 'dark'));
  assert.equal(await appTheme(page), 'light', 'Grist change encore : le choix reste');
  await page.reload();
  await page.waitForSelector('#add-node');
  assert.equal(await appTheme(page), 'light', 'le choix est gardé');
  await pickTheme(page, 'Système');
  assert.equal(await appTheme(page), 'dark', 'revenu à « Système » : le mode de Grist');
  await pickTheme(page, 'Sombre');
  await page.evaluate(() => document.documentElement.setAttribute('data-grist-appearance', 'light'));
  assert.equal(await appTheme(page), 'dark', 'le choix sombre passe devant un Grist clair');
}, { init: { __gristAppearance: 'dark' }, colorScheme: 'light' });

await scenario('E2E-115 Grist change de mode pendant que l\'app est ouverte : « système » le suit, dans les deux sens, sans recharger ; le système qui change ne compte pas tant que Grist dit son mode', async (page) => {
  assert.equal(await appTheme(page), 'light');
  await page.evaluate(() => document.documentElement.setAttribute('data-grist-appearance', 'dark'));
  assert.equal(await appTheme(page), 'dark');
  await page.evaluate(() => document.documentElement.setAttribute('data-grist-appearance', 'light'));
  assert.equal(await appTheme(page), 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
  await page.waitForTimeout(100);   // le changement de la préférence est annoncé à la page après coup : s'il comptait, l'app serait déjà sombre
  assert.equal(await appTheme(page), 'light', 'le système passe en sombre, Grist reste clair : l\'app aussi');
  await page.evaluate(() => document.documentElement.removeAttribute('data-grist-appearance'));
  assert.equal(await appTheme(page), 'dark', 'sans mode de Grist, le système reprend la main');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
}, { init: { __gristAppearance: 'light' }, colorScheme: 'light' });

await scenario('E2E-116 hors de Grist (aucun mode de Grist sur la page), « système » est le mode du navigateur, clair puis sombre', async (page) => {
  assert.equal(await page.evaluate(() => document.documentElement.dataset.gristAppearance), undefined, 'Grist n\'a rien posé');
  assert.equal(await appTheme(page), 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
}, { grist: false, colorScheme: 'dark' });

await scenario('E2E-117 hébergée par GFS (Grist en sombre, navigateur en clair) : « système » prend le mode de Grist, l\'ambiance de GFS le suit (Pop sombre, puis Pop clair quand Grist change), sans message de GFS', async (page, app) => {
  await app.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(22, 19, 42)');
  assert.equal(await appTheme(app), 'dark', 'Pop sombre : le mode de Grist, le navigateur étant en clair');
  assert.deepEqual(await unreadable(app), [], 'Pop sombre : chaque texte garde 4,5:1');
  await app.evaluate(() => document.documentElement.setAttribute('data-grist-appearance', 'light'));
  await app.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(234, 233, 255)');
  assert.equal(await appTheme(app), 'light', 'Grist repasse en clair : Pop clair');
  assert.deepEqual(await unreadable(app), [], 'Pop clair : chaque texte garde 4,5:1');
}, { host: { context: { langue: 'fr', barre: null, ambiance: POP } }, init: { __gristAppearance: 'dark' }, colorScheme: 'light', viewport: SMALL });

// ---------- Consigne 033 : marque blanche (`?marque=0`) et nom de la suite écrit à un seul endroit ----------

const creditsOf = async (target) => {
  await target.click('#open-settings');
  const modal = target.locator('.modal');
  return {
    title: await modal.locator('h2:not(.modal-title)').innerText(),
    terms: await modal.locator('dl').last().locator('dt').allInnerTexts(),
    values: await modal.locator('dl').last().locator('dd').allInnerTexts(),
    links: await modal.locator('a[href*="grist-factory"]').count(),
    text: await modal.innerText(),
  };
};

await scenario('E2E-118 sans `marque=0` : les Crédits sont ceux d\'avant, mot pour mot (auteur, site, licence, version), et la page ne porte aucune marque blanche', async (page) => {
  assert.equal(await page.evaluate(() => document.documentElement.dataset.marque), undefined);
  const credits = await creditsOf(page);
  assert.equal(credits.title, 'Crédits');
  assert.deepEqual(credits.terms, ['Auteur', 'Site', 'Licence', 'Version']);
  assert.deepEqual(credits.values.slice(0, 3), ['Grist Factory', 'grist-factory.fr', 'GNU GPL v3.0']);
  assert.match(credits.values[3], /^pré-alpha \d+\.\d+\.\d+$/);
  assert.equal(credits.links, 1);
  // Consigne 037 : le seul lien que l'app écrit s'ouvre dans un autre onglet sans rien lui dire (noopener), vers l'adresse que l'app écrit elle-même.
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.modal-box a')].map((a) => [a.getAttribute('href'), a.target, a.rel, a.textContent])), [['https://grist-factory.fr', '_blank', 'noopener noreferrer', 'grist-factory.fr']], 'le lien « Site » des Crédits');
  assert.match(await page.title(), /^Grist Automation Builder$/);
});

await scenario('E2E-119 `?marque=0` : les Crédits perdent l\'auteur et le site, rien ne les remplace ; la licence, la version et le titre de la section restent ; aucun « Grist Factory » dans la page', async (page) => {
  assert.equal(await page.evaluate(() => document.documentElement.dataset.marque), 'blanche');
  const credits = await creditsOf(page);
  assert.equal(credits.title, 'Crédits', 'le titre de la section reste');
  assert.deepEqual(credits.terms, ['Licence', 'Version']);
  assert.equal(credits.values[0], 'GNU GPL v3.0', 'la licence reste');
  assert.match(credits.values[1], /^pré-alpha \d+\.\d+\.\d+$/);
  assert.equal(credits.links, 0, 'aucun lien vers le site');
  assert.doesNotMatch(await page.evaluate(() => document.body.innerText + ' ' + document.title), /Grist Factory|grist-factory/);
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.modal', { state: 'detached' });
  const english = await creditsOf(page);
  assert.deepEqual([english.title, ...english.terms, ...english.values.slice(0, 1)], ['Credits', 'License', 'Version', 'GNU GPL v3.0'], 'en anglais aussi');
}, { query: '?marque=0' });

await scenario('E2E-120 hébergée par GFS avec `marque=0` à la fin de l\'adresse du cadre : mêmes Crédits sans marque, et le journal d\'un modèle ouvert dit « Explorateur+ » au lieu de « Grist Factory Suite »', async (page, app) => {
  assert.equal(await app.evaluate(() => document.documentElement.dataset.marque), 'blanche');
  const response = await askOpen(page, modelOpening('valeur-a-la-creation'));
  assert.deepEqual([response.type, response.data], ['reponse', { ouvert: true }]);
  const journal = await showLog(app);
  assert.match(journal, /Modèle « Remplir une colonne à la création d'une ligne » ouvert depuis Explorateur\+ : rien n'est enregistré avant la première modification\./);
  assert.doesNotMatch(journal, /Grist Factory|GFS/);
  const credits = await creditsOf(app);
  assert.deepEqual(credits.terms, ['Licence', 'Version']);
  await app.getByRole('button', { name: 'EN', exact: true }).click();
  await page.keyboard.press('Escape');
  const second = await askOpen(page, modelOpening('seuil-a-verifier'));
  assert.deepEqual([second.type, second.data], ['reponse', { ouvert: true }]);
  assert.match(await app.locator('#log-list').innerText(), /Template “[^”]+” opened from Explorer\+: nothing is saved until the first change\./, 'en anglais : « Explorer+ »');
}, { host: { context: {}, query: '&marque=0' } });

await scenario('E2E-121 hébergée par GFS sans `marque=0` : le journal d\'un modèle ouvert dit « Grist Factory Suite » comme avant', async (page, app) => {
  assert.equal(await app.evaluate(() => document.documentElement.dataset.marque), undefined);
  const response = await askOpen(page, modelOpening('valeur-a-la-creation'));
  assert.deepEqual([response.type, response.data], ['reponse', { ouvert: true }]);
  assert.match(await showLog(app), /Modèle « Remplir une colonne à la création d'une ligne » ouvert depuis Grist Factory Suite : rien n'est enregistré avant la première modification\./);
  await app.click('#open-settings');
  await app.getByRole('button', { name: 'EN', exact: true }).click();
  await page.keyboard.press('Escape');
  const second = await askOpen(page, modelOpening('seuil-a-verifier'));
  assert.deepEqual([second.type, second.data], ['reponse', { ouvert: true }]);
  assert.match(await app.locator('#log-list').innerText(), /Template “[^”]+” opened from Grist Factory Suite: nothing is saved until the first change\./);
}, { host: { context: {} } });

// ---------- Consigne 031 : toujours enregistré (règle 16) ----------

const workflowWrites = (target) => target.evaluate(() => window.__stub.writes.filter((write) => write.values && write.values.Type === 'Workflow').map((write) => write.at));
const actionValue = (target) => target.evaluate(() => {
  const row = window.__stub.store.rows.find((r) => r.Type === 'Workflow');
  return row ? JSON.parse(row.Config).nodes.find((node) => node.id === 'action-1').config.value : null;
});

await scenario('E2E-122 une frappe continue s\'écrit toutes les 2,5 s au plus (jamais une écriture après la dernière touche seulement), et le texte entier est dans le document une fois la frappe finie', async (page) => {
  await page.waitForSelector('#action-1-value');
  await page.click('#action-1-value');
  await page.keyboard.press('End');
  const first = Date.now();
  for (let i = 0; i < 44; i += 1) {   // une touche toutes les ~100 ms, jamais une pause de 300 ms : l'ancienne attente n'écrivait qu'à la fin
    await page.keyboard.type('x');
    await page.waitForTimeout(90);
  }
  const lastKey = Date.now();
  const during = (await workflowWrites(page)).filter((at) => at < lastKey - 150);
  assert.ok(during.length >= 1, `une écriture a lieu pendant la frappe (${lastKey - first} ms de frappe continue)`);
  assert.ok(during[0] - first <= 3100, `la première écriture vient au plus ~2,5 s après la première touche (${during[0] - first} ms)`);
  for (let i = 1; i < during.length; i += 1) assert.ok(during[i] - during[i - 1] <= 3100, 'jamais plus de ~2,5 s entre deux écritures');
  await page.waitForFunction(() => window.__stub.store.rows.some((r) => r.Type === 'Workflow' && JSON.parse(r.Config).nodes.find((node) => node.id === 'action-1').config.value === 'fait' + 'x'.repeat(44)), null, { timeout: 3000 });
}, { init: { __preloadRows: storedInactive }, viewport: { width: 1100, height: 700 } });

await scenario('E2E-123 la page est cachée ou quittée avec une frappe qui attend : elle part tout de suite, sans attendre les 300 ms', async (page) => {
  await page.waitForSelector('#action-1-value');
  for (const how of ['visibilitychange', 'pagehide']) {
    const typed = `${how}-`;
    await page.evaluate(([text, event]) => {
      const field = document.getElementById('action-1-value');
      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      if (event === 'pagehide') {
        window.dispatchEvent(new Event('pagehide'));
      } else {   // l'onglet passe au second plan
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }
    }, [typed, how]);
    await page.waitForTimeout(120);   // moins que l'attente d'un geste (300 ms) : seul le départ de la page a pu écrire
    assert.equal(await actionValue(page), typed, `${how} : écrit tout de suite`);
  }
}, { init: { __preloadRows: storedInactive } });

await scenario('E2E-124 une écriture refusée se dit (« Non enregistré ») et se réessaie toute seule, sans remplir le journal ; dès qu\'elle passe, le bandeau s\'en va et ce qui a été fait est dans le document', async (page) => {
  await page.waitForSelector('#action-1-value');
  assert.equal(await page.locator('#save-notice').isHidden(), true);
  await page.evaluate(() => { window.__stub.failWith = 'Droits insuffisants'; });
  await page.fill('#action-1-value', 'vu');
  await page.waitForSelector('#save-notice:not([hidden])', { timeout: 3000 });
  assert.match(await page.locator('#save-notice').innerText(), /^Non enregistré : le document n'a pas reçu vos derniers changements.*Droits insuffisants/s, 'le bandeau dit la raison du refus');
  assert.equal(await page.locator('#save-notice').getAttribute('role'), 'status');
  assert.equal(await actionValue(page), 'fait', 'le document garde l\'ancien graphe');
  await page.waitForFunction(() => window.__stub.calls.failedWrite >= 3, null, { timeout: 6000 });   // l'essai du geste, puis les nouveaux essais d'eux-mêmes (1 s, 3 s)
  await page.evaluate(() => { window.__stub.failWith = ''; });
  await page.waitForSelector('#save-notice', { state: 'hidden', timeout: 12000 });
  assert.equal(await actionValue(page), 'vu', 'écrit au premier essai qui passe, sans geste de la personne');
  const journal = await showLog(page);
  assert.equal((journal.match(/Droits insuffisants/g) || []).length, 1, 'le journal dit le premier refus, pas chaque nouvel essai');
  await page.evaluate(() => { window.__stub.failWith = 'Droits insuffisants'; });
  await page.fill('#action-1-value', 'vu bis');
  await page.waitForSelector('#save-notice:not([hidden])', { timeout: 3000 });
  assert.equal((await showLog(page).then((text) => text.match(/Droits insuffisants/g) || [])).length, 2, 'une nouvelle série de refus se dit de nouveau');
  await page.evaluate(() => { window.__stub.failWith = ''; });
  await page.fill('#action-1-value', 'vu ter');   // un geste de plus réessaie aussi, sans attendre le prochain essai
  await page.waitForSelector('#save-notice', { state: 'hidden', timeout: 3000 });
  assert.equal(await actionValue(page), 'vu ter');
}, { init: { __preloadRows: storedInactive }, tolerated: [] });

await scenario('E2E-125 un workflow neuf : rien n\'est écrit tant que la personne n\'a rien fait ; son premier nœud posé crée la ligne du document, sans bouton, et les réglages de la vue (donc le bouton « Enregistrer » de Grist) ne servent pas', async (page) => {
  await page.waitForSelector('#add-node');
  await page.waitForTimeout(900);
  assert.deepEqual(await page.evaluate(() => [window.__stub.writes.length, window.__stub.store.rows.length]), [0, 0], 'personne n\'a rien fait : rien dans le document');
  const before = Date.now();
  await addTrigger(page, page);
  await page.waitForFunction(() => window.__stub.store.rows.some((r) => r.Type === 'Workflow'), null, { timeout: 1500 });
  assert.ok(Date.now() - before < 3000, 'la ligne naît tout de suite après le premier nœud');
  assert.equal(hasTrigger(await workflowRow(page)), true, 'le premier nœud est dans la ligne');
  assert.equal(await page.evaluate(() => window.__stub.options.workflow), undefined, 'rien dans les réglages de la vue : aucun bouton « Enregistrer » à presser');
});

/* ---------- Consigne 035 : les composants communs du kit (règle 18), mesurés comme GFS les rejoue : 700 × 400, souris réelle, clair et sombre, français et anglais ---------- */

// Un workflow de trois nœuds (232 px chacun) qui tient dans 700 px : les champs, les broches et les boutons de chaque sorte de nœud y sont.
const smallFlow = JSON.stringify({ version: 3, active: false, nodes: [
  { id: 'trigger-1', type: 'trigger', x: 4, y: 48, config: { action: 'update', column: 'Statut', targetColumn: '', targetValue: '' } },
  { id: 'condition-1', type: 'condition', x: 240, y: 48, config: { join: 'and', checks: [{ column: 'Statut', operator: 'eq', value: 'Clos' }] } },
  { id: 'action-1', type: 'action', x: 476, y: 48, config: { type: 'AddRecord', table: 'Archive', matchColumn: '', matchValue: '', column: 'Motif', value: 'vu' } },
], edges: [{ from: 'trigger-1', to: 'condition-1' }, { from: 'condition-1', to: 'action-1' }] });
const smallRows = [{ Type: 'Workflow', Table: 'Contacts', Active: false, Version: 3, Config: smallFlow }];
// Les quatre façons dont GFS rejoue : langue de l'app, mode de Grist (et du navigateur).
const COMBOS = [['fr', 'light', 'français, clair'], ['en', 'dark', 'anglais, sombre'], ['fr', 'dark', 'français, sombre'], ['en', 'light', 'anglais, clair']];
const small = (scheme, extra = {}) => ({ viewport: SMALL, colorScheme: scheme, ...extra, init: { ...(scheme === 'dark' ? { __gristAppearance: 'dark' } : {}), ...(extra.init || {}) } });
// Le vrai clic de souris, au centre de l'élément : Playwright refuse de cliquer ce qui est `aria-disabled`, et un bouton grisé se clique justement (le kit redit alors pourquoi).
const mouseClick = async (page, selector) => { const box = await page.locator(selector).boundingBox(); await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); };
const speak = async (page, language) => { await page.evaluate((code) => I18n.set(code), language); await settled(page); };

// Ce que la consigne mesure d'un écran, ou d'une fenêtre (`scope`) : le bleu plein (le fond --accent-solid de tout élément visible de plus de 8 px), les boutons qui n'ont pas la classe du kit,
// et chaque élément grisé (bordure en tirets, opacité pleine, contraste du texte avec le fond réel, la raison en infobulle, `aria-disabled` sans `disabled` pour un bouton).
const audit = (app, scope = 'body') => app.evaluate((selector) => {
  const parse = (value) => { const m = value.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
  const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const luminance = ({ r, g, b }) => { const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (high + 0.05) / (low + 0.05); };
  const visible = (element) => { const box = element.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden'; };
  const name = (element) => element.tagName.toLowerCase() + (element.id ? '#' + element.id : '') + [...element.classList].map((c) => '.' + c).join('');
  const probe = document.createElement('i');
  probe.style.color = 'var(--accent-solid)';
  document.body.append(probe);
  const solid = getComputedStyle(probe).color;
  probe.remove();
  const behind = (element) => {
    let back = { r: 255, g: 255, b: 255, a: 1 };
    const chain = [];
    for (let n = element; n; n = n.parentElement) chain.unshift(n);
    for (const n of chain) { const color = parse(getComputedStyle(n).backgroundColor); if (color && color.a > 0) back = over(color, back); }
    return back;
  };
  const root = selector === 'window' ? [...document.querySelectorAll('.modal-box')].pop() : document.querySelector(selector);   // 'window' : la fenêtre du dessus
  const all = [root, ...root.querySelectorAll('*')].filter(visible);
  const big = (element) => { const box = element.getBoundingClientRect(); return box.width > 8 && box.height > 8; };
  return {
    solid: all.filter((e) => big(e) && getComputedStyle(e).backgroundColor === solid).map(name),
    primary: all.filter((e) => e.classList.contains('gf-btn-primary')).map(name),
    own: [...new Set(all.filter((e) => e.tagName === 'BUTTON' && !e.classList.contains('gf-btn')).map((e) => 'button.' + e.classList[0]))].sort(),   // par sorte : la première classe
    greyed: all.filter((e) => e.classList.contains('gf-greyed')).map((e) => {
      const style = getComputedStyle(e);
      const back = behind(e);
      return {
        who: name(e), dashed: style.borderTopStyle === 'dashed', opacity: style.opacity, ratio: Math.round(ratio(over(parse(style.color), back), back) * 100) / 100,
        aria: e.getAttribute('aria-disabled'), native: e.disabled === true, hint: e.title,
      };
    }),
  };
}, scope);

// Tout élément grisé se rend d'une seule façon (kit/css/composants.css : tirets, texte discret, rien de transparent), se lit à 4,5:1, dit pourquoi ; un bouton reste au clavier (`aria-disabled`, jamais `disabled`).
// Un champ garde `disabled` (le kit ne grise que des boutons et des liens) mais prend le même rendu.
const assertGreyed = (greyed, message) => {
  assert.ok(greyed.length > 0, `${message} : quelque chose est grisé`);
  for (const g of greyed) {
    assert.deepEqual([g.dashed, g.opacity], [true, '1'], `${message} : ${g.who} en tirets, sans transparence`);
    assert.ok(g.ratio >= 4.5, `${message} : ${g.who} se lit à 4,5:1 (${g.ratio})`);
    assert.ok(g.hint.length > 0, `${message} : ${g.who} dit pourquoi`);
    const field = /^(input|select)\b/.test(g.who) || g.who.includes('.ss-button');
    assert.deepEqual([g.aria, g.native], field ? [null, true] : ['true', false], `${message} : ${g.who} ${field ? 'garde disabled (un champ)' : 'est aria-disabled, jamais disabled (un bouton)'}`);
  }
};

for (const [language, scheme, words] of COMBOS) {
  await scenario(`E2E-126 écran principal à 700 × 400 (${words}) : un seul bleu plein, « Activer » ; les boutons du kit à leur taille ; rien d'un composant du kit refait par l'app`, async (page, app) => {
    await speak(page, language);
    await app.waitForSelector('.node-action');
    await page.click('#toggle-logs');
    await app.waitForSelector('#logs:not([hidden])');
    const seen = await audit(page);
    assert.deepEqual(seen.solid, ['button#toggle-active.gf-btn.gf-btn-primary'], 'un seul bleu plein par écran, à l\'action : ni bandeau d\'action, ni autre bouton');
    assert.deepEqual(seen.primary, ['button#toggle-active.gf-btn.gf-btn-primary']);
    assert.deepEqual(seen.own, ['button.pin', 'button.ss-button'], 'les seuls boutons sans la classe du kit : les broches du graphe et le déclencheur des listes (gardés, dits dans GFS-ETAT.md)');
    assertGreyed(seen.greyed.filter((g) => g.who.startsWith('input') || g.who.startsWith('select') || g.who.includes('ss-button')), 'champs sans objet');
    const sizes = await page.evaluate(() => {
      const box = (selector) => { const rect = document.querySelector(selector).getBoundingClientRect(); return [Math.round(rect.width), Math.round(rect.height)]; };
      return { barre: [box('#add-node')[1], box('#test-workflow')[1], box('#toggle-active')[1]], icone: [box('#toggle-logs'), box('#open-settings')], ligne: [box('.node-delete'), box('.check-add')[1]] };
    });
    assert.deepEqual(sizes, { barre: [26, 26, 26], icone: [[26, 26], [26, 26]], ligne: [[24, 24], 24] }, 'la barre à 26 px, une ligne ou une tuile à 24 px');
    const own = await page.evaluate(() => ({
      kit: [...document.styleSheets].some((sheet) => /\/kit\/css\/composants\.css/.test(sheet.href || '')),
      removed: document.querySelectorAll('button.primary, .icon-only, .canvas-hint, .locked').length,
      title: (({ fontSize, fontWeight }) => [fontSize, fontWeight])(getComputedStyle(document.querySelector('#logs h2'))),
    }));
    assert.deepEqual(own, { kit: true, removed: 0, title: ['13px', '600'] }, 'la feuille du kit est chargée ; rien de l\'ancien ; le titre de section est celui du kit');
    await shot(page, `035-principal-${language}-${scheme}`);
  }, small(scheme, { init: { __preloadRows: smallRows } }));
}

for (const [language, scheme, words] of COMBOS) {
  await scenario(`E2E-127 lecture seule à 700 × 400 (${words}) : un seul rendu grisé, lisible à 4,5:1, qui dit pourquoi au survol et au clic (souris et clavier) ; aucun bouton désactivé`, async (page, app) => {
    await speak(page, language);
    await app.waitForSelector('.node-action');
    const seen = await audit(page);
    assert.deepEqual(seen.solid, [], 'rien n\'est à faire : « Activer » est grisé, il n\'y a plus de bleu plein');
    assertGreyed(seen.greyed, 'lecture seule');
    const who = seen.greyed.map((g) => g.who);
    for (const wanted of ['button#add-node.', 'button#toggle-active.', 'button.gf-btn.gf-btn-sm.gf-btn-quiet.icon-btn.node-delete']) assert.ok(who.some((w) => w.startsWith(wanted)), `${wanted} est grisé : ${who.join(' ')}`);
    assert.equal(await page.locator('#test-workflow').getAttribute('aria-disabled'), null, 'Tester reste');
    assert.deepEqual(await page.locator('button:disabled').evaluateAll((list) => list.filter((b) => !b.classList.contains('pin') && !b.classList.contains('ss-button')).map((b) => b.id || b.className)), [], 'aucun bouton désactivé : les broches du graphe et les listes sont des champs');
    const reason = await page.evaluate(() => I18n.t('grey.readOnly'));
    await page.hover('#toggle-active');
    assert.equal(await page.locator('#toggle-active').getAttribute('title'), reason, 'la raison, en infobulle');
    const writes = await page.evaluate(() => window.__stub.writes.length);
    await mouseClick(page, '#toggle-active');
    await app.waitForSelector('.modal-box');
    assert.equal(await page.locator('.modal-title').innerText(), await page.evaluate(() => I18n.t('grey.title')), 'au clic, la raison est redite dans une fenêtre');
    assert.equal(await page.locator('.modal-body').innerText(), reason);
    assert.deepEqual((await audit(page, 'window')).solid, [], 'la fenêtre : « Fermer » reste neutre');
    await shot(page, `035-grise-${language}-${scheme}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal', { state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'toggle-active', 'le focus revient sur le bouton grisé');
    await page.keyboard.press('Enter');
    await app.waitForSelector('.modal-box');
    assert.equal(await page.locator('.modal-body').innerText(), reason, 'au clavier aussi : le bouton grisé reste au clavier');
    await page.keyboard.press('Escape');
    await mouseClick(page, '#add-node');
    await app.waitForSelector('.modal-box');
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => [window.__stub.writes.length, [...document.querySelectorAll('.add-menu, .ss-panel')].filter((e) => e.getBoundingClientRect().height > 0).length]), [writes, 0], 'rien n\'est écrit, aucun menu d\'ajout ne s\'ouvre');
  }, small(scheme, { query: '?access=full&readonly=true', init: { __preloadRows: smallRows } }));
}

for (const [language, scheme, words] of COMBOS) {
  await scenario(`E2E-128 fenêtres à 700 × 400 (${words}) : Réglages, Diagnostic, prise en main, question qui détruit : un seul bleu plein par fenêtre, « Annuler » et « Fermer » neutres, le rouge pour détruire, boutons de 30 px`, async (page, app) => {
    await speak(page, language);
    const windowSeen = async (what) => {
      await settled(page);
      const seen = await audit(page, 'window');
      const heights = await page.evaluate(() => [...new Set([...[...document.querySelectorAll('.modal-box')].pop().querySelectorAll('.modal-footer .gf-btn')].filter((b) => b.getBoundingClientRect().height > 0).map((b) => Math.round(b.getBoundingClientRect().height)))]);
      assert.deepEqual(heights, [30], `${what} : des boutons du kit de 30 px dans le pied de la fenêtre`);
      return seen;
    };
    // Réglages : rien à faire, donc aucun bleu plein ; la langue et le thème sont des boutons à bascule du kit ; « Crédits » est un titre de section du kit.
    await page.click('#open-settings');
    await app.waitForSelector('.modal-box');
    let seen = await windowSeen('Réglages');
    assert.deepEqual([seen.solid, seen.primary, seen.own], [[], [], []], 'Réglages : aucun bleu plein, aucun bouton hors du kit');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.modal-box .modal-body h2')].map((h) => [h.className, getComputedStyle(h).fontSize, getComputedStyle(h).fontWeight])), [['gf-section-title', '13px', '600']], 'le titre « Crédits » est celui du kit');
    const pressed = await page.evaluate(() => [...document.querySelectorAll('.modal-box [aria-pressed="true"]')].map((b) => b.className));
    assert.equal(pressed.length, 2, 'la langue et le thème : un bouton enfoncé chacun');
    assert.ok(pressed.every((c) => c.startsWith('gf-btn gf-btn-lg')), `boutons du kit : ${pressed.join(' | ')}`);
    await shot(page, `035-reglages-${language}-${scheme}`);
    // Diagnostic : « Copier » est l'action, le seul bleu plein ; « Fermer » reste neutre.
    await page.click('#open-diagnostic');
    await app.waitForSelector('#diagnostic-copy:not([aria-disabled="true"])');
    seen = await windowSeen('Diagnostic');
    assert.deepEqual([seen.solid, seen.primary, seen.own], [['button#diagnostic-copy.gf-btn.gf-btn-lg.gf-btn-primary'], ['button#diagnostic-copy.gf-btn.gf-btn-lg.gf-btn-primary'], []], 'Diagnostic : « Copier » seul');
    await shot(page, `035-diagnostic-${language}-${scheme}`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await app.waitForSelector('.modal', { state: 'detached' });
    // Prise en main : « Suivant » est l'action ; au dernier écran il n'y a plus d'action, « Fermer » reste neutre. Les points sont des onglets gardés.
    await page.click('#open-settings');
    await page.click('#open-tutorial');
    await app.waitForSelector('.tuto-name');
    seen = await windowSeen('Prise en main');
    assert.deepEqual([seen.solid, seen.primary, seen.own], [['button.gf-btn.gf-btn-lg.gf-btn-primary'], ['button.gf-btn.gf-btn-lg.gf-btn-primary'], ['button.tuto-dot']], 'prise en main : « Suivant » seul ; les points, gardés');
    assert.deepEqual(await page.evaluate(() => [getComputedStyle(document.querySelector('.tuto-name')).fontSize, document.querySelector('.tuto-name').className]), ['13px', 'tuto-name gf-section-title'], 'le nom de l\'écran est un titre de section du kit');
    await shot(page, `035-prise-en-main-${language}-${scheme}`);
    for (let i = 0; i < 5; i += 1) await page.locator('.modal-footer .gf-btn-primary').click();
    seen = await windowSeen('Prise en main, dernier écran');
    assert.deepEqual([seen.solid, seen.primary], [[], []], 'dernier écran : plus d\'action, aucun bleu plein');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await app.waitForSelector('.modal', { state: 'detached' });
    // Une question qui détruit : « Annuler » neutre (le focus y est), l'action en rouge, jamais en bleu ; une question sans danger a son bleu plein.
    await app.evaluate(() => { window.__asked = Modal.confirm({ title: 'T', message: 'M', confirmLabel: 'Supprimer', cancelLabel: 'Annuler', danger: true }); });
    await app.waitForSelector('.modal-box');
    seen = await windowSeen('question qui détruit');
    assert.deepEqual([seen.solid, seen.primary, seen.own], [[], [], []], 'détruire n\'est jamais en bleu plein');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.modal-footer .gf-btn')].map((b) => [b.textContent, b.className.replace('gf-btn gf-btn-lg', '').trim()])), [['Annuler', ''], ['Supprimer', 'gf-btn-danger']]);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Annuler', 'le focus est sur Annuler');
    await page.keyboard.press('Escape');
    await app.waitForSelector('.modal', { state: 'detached' });
    await app.evaluate(() => { window.__asked = Modal.confirm({ title: 'T', message: 'M', confirmLabel: 'Créer', cancelLabel: 'Annuler' }); });
    await app.waitForSelector('.modal-box');
    seen = await windowSeen('question');
    assert.deepEqual(seen.solid, ['button.gf-btn.gf-btn-lg.gf-btn-primary'], 'une question sans danger : l\'action est le bleu plein');
    await page.keyboard.press('Escape');
  }, small(scheme));
}

// Un écran vide du kit : l'icône, le titre, la phrase (et un bouton quand il y a un geste) ; rien d'autre n'est de l'app que la place qu'il prend.
const emptyState = (app, where) => app.evaluate((scope) => {
  const empty = document.querySelector(`${scope} .gf-empty`);
  if (!empty) return null;
  const box = empty.getBoundingClientRect();
  return {
    parts: [...empty.children].map((child) => child.className.split(' ').filter((c) => c.startsWith('gf-')).join(' ')),
    icon: Boolean(empty.querySelector('.gf-empty-icon svg')),
    title: (({ fontSize, fontWeight }) => [fontSize, fontWeight])(getComputedStyle(empty.querySelector('.gf-empty-title'))),
    fits: box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth,
  };
}, where);

for (const [language, scheme, words] of COMBOS) {
  await scenario(`E2E-129 écrans vides à 700 × 400 (${words}) : le canevas sans nœud, le workflow gardé tel quel, l'accès complet à accorder : l'écran vide du kit, tient dans le cadre, boutons grisés qui disent pourquoi`, async (page, app) => {
    await speak(page, language);
    await app.waitForSelector('.canvas-empty .gf-empty');
    const empty = await emptyState(page, '.canvas-empty');
    assert.deepEqual(empty, { parts: ['gf-empty-icon', 'gf-empty-title', 'gf-empty-text', 'gf-btn'], icon: true, title: ['14px', '600'], fits: true }, 'canevas vide : icône, titre, phrase, bouton');
    const seen = await audit(page);
    assert.deepEqual([seen.solid, seen.primary, seen.own], [['button#toggle-active.gf-btn.gf-btn-primary'], ['button#toggle-active.gf-btn.gf-btn-primary'], []], 'un seul bleu plein : « Activer » (le bouton de l\'écran vide est neutre)');
    await page.click('#canvas-add-first');
    await app.waitForSelector('.ss-panel');
    assert.equal(await page.evaluate(() => { const box = document.querySelector('.ss-panel').getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth; }), true, 'le menu d\'ajout ouvert au bouton tient dans le cadre');
    await shot(page, `035-vide-${language}-${scheme}`);
    await page.keyboard.press('Escape');
  }, small(scheme));
}

for (const [language, scheme, words] of COMBOS) {
  await scenario(`E2E-129 écrans vides à 700 × 400 (${words}) : workflow d'une version plus récente, conservé tel quel : l'écran vide du kit, « Activer » grisé et non bleu, la raison au clic`, async (page, app) => {
    await speak(page, language);
    await app.waitForSelector('#locked:not([hidden])');
    assert.deepEqual(await emptyState(page, '#locked'), { parts: ['gf-empty-icon', 'gf-empty-title', 'gf-empty-text', 'gf-empty-text'], icon: true, title: ['14px', '600'], fits: true });
    const seen = await audit(page);
    assert.deepEqual([seen.solid, seen.primary.length, seen.own], [[], 1, []], '« Activer » est grisé : aucun bleu plein');
    assertGreyed(seen.greyed, 'workflow conservé tel quel');
    assert.deepEqual(seen.greyed.map((g) => g.who.split('.')[0]).sort(), ['button#add-node', 'button#test-workflow', 'button#toggle-active']);
    await mouseClick(page, '#add-node');
    await app.waitForSelector('.modal-box');
    assert.equal(await page.locator('.modal-body').innerText(), await page.evaluate(() => I18n.t('grey.locked')), 'au clic, la raison est redite');
    await shot(page, `035-conserve-${language}-${scheme}`);
    await page.keyboard.press('Escape');
  }, small(scheme, { init: { __preloadOptions: { workflow: newerGraph } } }));
}

for (const [language, scheme, words] of COMBOS) {
  await scenario(`E2E-129 écrans vides à 700 × 400 (${words}) : accès complet pas encore accordé : l'écran vide du kit, trois boutons grisés qui disent d'accepter`, async (page, app) => {
    await speak(page, language);
    await app.waitForSelector('#access-needed:not([hidden])');
    assert.deepEqual(await emptyState(page, '#access-needed'), { parts: ['gf-empty-icon', 'gf-empty-title', 'gf-empty-text', 'gf-empty-text'], icon: true, title: ['14px', '600'], fits: true });
    const seen = await audit(page);
    assert.deepEqual([seen.solid, seen.own], [[], []]);
    assertGreyed(seen.greyed, 'accès complet à accorder');
    assert.deepEqual(seen.greyed.map((g) => g.who.split('.')[0]).sort(), ['button#add-node', 'button#test-workflow', 'button#toggle-active']);
    await mouseClick(page, '#toggle-active');
    await app.waitForSelector('.modal-box');
    assert.equal(await page.locator('.modal-body').innerText(), await page.evaluate(() => I18n.t('grey.access')));
    await shot(page, `035-acces-${language}-${scheme}`);
    await page.keyboard.press('Escape');
  }, small(scheme, { query: '?access=none&readonly=false', noTables: true }));
}

for (const [language, scheme, words] of [COMBOS[0], COMBOS[1]]) {
  await scenario(`E2E-130 la question « Modifications non enregistrées » à 700 × 400 (${words}) : « Enregistrer » est le bleu plein, « Abandonner » est rouge, « Annuler » neutre ; le focus sur « Enregistrer »`, async (page, app) => {
    await app.evaluate((code) => I18n.set(code), language);
    await app.evaluate(() => { window.__stub.failWith = 'Droits insuffisants'; });
    await page.mouse.click(300, 300, { button: 'right' });
    await app.waitForSelector('.ss-panel');
    await page.keyboard.type(language === 'fr' ? 'Déclencheur' : 'Trigger');
    await page.keyboard.press('Enter');
    await app.waitForSelector('.node-trigger');
    await holdClose(page, 'lien');
    await app.waitForSelector('.modal-box');
    const labels = await app.evaluate(() => [...document.querySelectorAll('.modal-footer .gf-btn')].map((b) => [b.textContent, b.className.replace('gf-btn gf-btn-lg', '').trim()]));
    assert.deepEqual(labels.map(([, kind]) => kind), ['', 'gf-btn-danger', 'gf-btn-primary'], 'Annuler neutre, Abandonner en rouge, Enregistrer en bleu plein, dans cet ordre');
    const seen = await audit(app, 'window');
    assert.deepEqual([seen.solid.length, seen.primary.length, seen.own], [1, 1, []], 'un seul bleu plein dans la fenêtre');
    await shot(page, `035-depart-${language}-${scheme}`);
    await app.locator('.modal-footer .gf-btn', { hasText: language === 'fr' ? 'Annuler' : 'Cancel' }).click();
    assert.equal((await closeAnswer(page)).data.ferme, false);
  }, { ...small(scheme), host: { context: {} } });
}

await browser.close();
server.close();
process.exit(failures ? 1 : 0);
