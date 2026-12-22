'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const I = require('../js/i18n.js');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('I18N-01 les deux langues ont exactement les mêmes clés', () => {
  assert.deepStrictEqual(Object.keys(I.DICT.fr).sort(), Object.keys(I.DICT.en).sort());
});

test('I18N-07 les deux langues sont dans le même ordre, section par section (js/i18n-texts.js se relit en miroir)', () => {
  assert.deepStrictEqual(Object.keys(I.DICT.en), Object.keys(I.DICT.fr));
});

// Les textes écrits en dur dans index.html, lisibles avant le démarrage des scripts (et par un audit qui lit la page sans l'exécuter) : ceux du français.
test('I18N-08 les textes de index.html sont ceux du français de js/i18n-texts.js', () => {
  const html = read('index.html');
  const texts = [...html.matchAll(/data-i18n="([^"]+)"[^>]*>([^<]*)</g)].filter(([, , text]) => text !== '');
  assert.ok(texts.length >= 8, `textes trouvés : ${texts.length}`);
  for (const [, key, text] of texts) assert.strictEqual(text, I.DICT.fr[key], key);
  const labels = [...html.matchAll(/data-i18n-label="([^"]+)" aria-label="([^"]+)" title="([^"]+)"/g)];
  assert.strictEqual(labels.length, 3, 'les trois boutons à étiquette : Ajouter, journal, Réglages');
  for (const [, key, label, title] of labels) {
    assert.strictEqual(label, I.DICT.fr[key], key);
    assert.strictEqual(title, I.DICT.fr[key], key);
  }
  assert.match(html, new RegExp(`id="toggle-active"[^>]*>${I.DICT.fr['toggle.activate']}<`), 'le bouton Activer, dont js/main.js tient le texte');
});

// Clés citées dans index.html et dans le code (hors js/i18n.js et js/i18n-texts.js) : littéraux 'ns.clé' et préfixes dynamiques 'ns.' + ….
function usedKeys() {
  const namespaces = [...new Set(Object.keys(I.DICT.fr).map((key) => key.split('.')[0]))].join('|');
  const used = new Set();
  for (const match of read('index.html').matchAll(/data-i18n(?:-placeholder|-label)?="([^"]+)"/g)) used.add(match[1]);
  const sources = fs.readdirSync(path.join(root, 'js')).filter((f) => f.endsWith('.js') && f !== 'i18n.js' && f !== 'i18n-texts.js');
  for (const file of sources) {
    const code = read('js/' + file);
    for (const match of code.matchAll(new RegExp(`'((?:${namespaces})\\.\\w+)'`, 'g'))) used.add(match[1]);
    for (const match of code.matchAll(new RegExp(`'(${namespaces})\\.'\\s*\\+`, 'g'))) {
      for (const key of Object.keys(I.DICT.fr).filter((k) => k.startsWith(match[1] + '.'))) used.add(key);
    }
  }
  return used;
}

test('I18N-02 chaque clé utilisée dans index.html et js/ existe', () => {
  const used = usedKeys();
  assert.ok(used.has('add.node') && used.has('trace.passed') && used.has('trigger.update'), 'la recherche des clés doit trouver les clés connues');
  assert.deepStrictEqual([...used].filter((key) => !(key in I.DICT.fr)), []);
});

test('I18N-06 aucune clé inutilisée (pas de texte mort)', () => {
  const used = usedKeys();
  assert.deepStrictEqual(Object.keys(I.DICT.fr).filter((key) => !used.has(key)), []);
});

test('I18N-03 pluriels : 0 et 1 au singulier en français, seul 1 en anglais', () => {
  const fr = (n) => I.translate('log.dryRun', { row: 1, status: 'x', n }, 'fr');
  const en = (n) => I.translate('log.dryRun', { row: 1, status: 'x', n }, 'en');
  assert.match(fr(0), /0 effet$/);
  assert.match(fr(1), /1 effet$/);
  assert.match(fr(2), /2 effets$/);
  assert.match(en(0), /0 effects$/);
  assert.match(en(1), /1 effect$/);
});

test('I18N-04 langue au premier lancement', () => {
  assert.strictEqual(I.initialLang('en', ['fr-FR']), 'en');
  assert.strictEqual(I.initialLang(null, ['de-DE', 'en-GB', 'fr']), 'en');
  assert.strictEqual(I.initialLang(null, ['fr-CA']), 'fr');
  assert.strictEqual(I.initialLang(null, ['de-DE']), 'en');
  assert.strictEqual(I.initialLang(null, []), 'fr');
});

test('I18N-05 vocabulaire français : pas de « template », de pluriel entre parenthèses ni de vide écrit « -- »', () => {
  for (const [key, text] of Object.entries(I.DICT.fr)) {
    assert.doesNotMatch(text, /template|\(s\)|\w\(e?s\)|^-- /i, key);
  }
});

// Consigne 033 : le nom de la suite s'écrit à un seul endroit, dans le kit (`Noms`). Une phrase écrit `{nom.gfs}` ou `{nom.suite}` ; « GFS » (hors identifiants `GFS_…`) et « Grist Factory » en dur
// dans un texte, et la marque blanche (`?marque=0`) en garderait le nom. Les tables de textes des deux langues sont lues valeur par valeur ; les commentaires du fichier ne comptent pas.
test('I18N-09 aucun texte ne porte « GFS » (hors GFS_…) ni « Grist Factory » en dur : le nom de la suite s\'écrit {nom.gfs} ou {nom.suite}', () => {
  const hardCoded = [];
  for (const language of I.LANGS) {
    for (const [key, text] of Object.entries(I.DICT[language])) {
      if (/GFS(?!_)|Grist Factory|grist-factory/i.test(text)) hardCoded.push(`${language} ${key}`);
    }
  }
  assert.deepStrictEqual(hardCoded, []);
  // Les deux phrases que la consigne nomme écrivent bien le nom de la suite par sa variable, dans les deux langues.
  for (const language of I.LANGS) assert.match(I.DICT[language]['log.modelOpened'], /\{nom\.suite\}/, language);
  // Une variable que la phrase écrit existe dans le kit : `{nom.…}` ne porte que marque, suite, gfs ou site.
  for (const language of I.LANGS) {
    for (const [key, text] of Object.entries(I.DICT[language])) {
      for (const [, name] of text.matchAll(/\{nom\.([^}]*)\}/g)) assert.match(name, /^(marque|suite|gfs|site)$/, `${language} ${key}`);
    }
  }
});

test('I18N-10 les noms de la suite se mettent avant les variables : « Grist Factory Suite » sans marque blanche, « Explorateur+ » (fr) et « Explorer+ » (en) avec `?marque=0`, jamais relus dans une variable', {
  skip: !fs.existsSync(path.join(root, 'kit/js/noms.js')) && 'le kit n\'est pas récupéré (git submodule update --init)',
}, async () => {
  const { Noms } = await import(pathToFileURL(path.join(root, 'kit/js/noms.js')).href);
  const withNames = (search) => (text, language) => Noms.fill(text, language, search);
  try {
    // Sans le moteur du kit, le texte est rendu tel quel : la variable reste écrite, rien n'est inventé.
    assert.strictEqual(I.translate('log.modelOpened', { name: 'A' }, 'fr'), 'Modèle « A » ouvert depuis {nom.suite} : rien n\'est enregistré avant la première modification.');
    // Sans le paramètre : mot pour mot comme avant la consigne.
    I.useNames(withNames(''));
    assert.strictEqual(I.translate('log.modelOpened', { name: 'A' }, 'fr'), 'Modèle « A » ouvert depuis Grist Factory Suite : rien n\'est enregistré avant la première modification.');
    assert.strictEqual(I.translate('log.modelOpened', { name: 'A' }, 'en'), 'Template “A” opened from Grist Factory Suite: nothing is saved until the first change.');
    // Avec `?marque=0` : l'hôte s'appelle par ce qu'il fait, dans la langue du texte ; la marque ne reparaît nulle part.
    I.useNames(withNames('?marque=0'));
    assert.strictEqual(I.translate('log.modelOpened', { name: 'A' }, 'fr'), 'Modèle « A » ouvert depuis Explorateur+ : rien n\'est enregistré avant la première modification.');
    assert.strictEqual(I.translate('log.modelOpened', { name: 'A' }, 'en'), 'Template “A” opened from Explorer+: nothing is saved until the first change.');
    for (const language of I.LANGS) {
      for (const [key] of Object.entries(I.DICT[language])) assert.doesNotMatch(I.translate(key, { name: 'x', n: 2 }, language), /Grist Factory|GFS(?!_)/, `${language} ${key}`);
    }
    // Le nom d'un modèle, d'une colonne ou d'une table qui s'écrirait `{nom.suite}` n'est jamais relu : les noms se mettent sur le modèle de phrase, avant les variables.
    assert.strictEqual(I.translate('log.modelOpened', { name: '{nom.suite}' }, 'fr'), 'Modèle « {nom.suite} » ouvert depuis Explorateur+ : rien n\'est enregistré avant la première modification.');
  } finally {
    I.useNames(null);
  }
});
