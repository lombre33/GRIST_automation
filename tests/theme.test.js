'use strict';
// js/theme.js (script classique, chargé dans <head>) joué sans navigateur : une page et un stockage de pacotille. Consigne 030 : « système » est le mode de Grist (`data-grist-appearance`),
// puis le mode du système ; le choix explicite de la personne passe devant. Le même ordre que `Theme.isDark()` du kit et que la règle 15 du guide des apps.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'theme.js'), 'utf8');

function load({ saved = null, grist, systemDark = false } = {}) {
  const dataset = grist === undefined ? {} : { gristAppearance: grist };
  const media = { matches: systemDark, listeners: [], addEventListener(type, listener) { if (type === 'change') this.listeners.push(listener); } };
  const observers = [];
  class FakeObserver {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(node, options) { this.node = node; this.options = options; }
  }
  const stored = { writes: [] };
  const sandbox = {
    document: { documentElement: { dataset } },
    localStorage: { getItem: () => saved, setItem: (key, value) => { stored.writes.push([key, value]); } },
    MutationObserver: FakeObserver,
    setTimeout: () => 0,
    location: { search: '' },
    matchMedia: () => media,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(source, sandbox);
  return {
    dataset,
    observers,
    stored,
    Theme: sandbox.Theme,
    // Le système change de préférence : la page l'annonce aux écouteurs.
    setSystem(dark) { media.matches = dark; for (const listener of media.listeners) listener(); },
    // Le script d'API de Grist met son attribut à jour : l'observateur de la page est rappelé.
    setGrist(value) { if (value === undefined) delete dataset.gristAppearance; else dataset.gristAppearance = value; for (const observer of observers) observer.callback(); },
  };
}

test('THEME-01 le mode affiché : le choix de la personne d\'abord, puis le mode de Grist, puis le système', () => {
  const cases = [];
  for (const saved of [null, 'system', 'light', 'dark']) {
    for (const grist of [undefined, 'light', 'dark', 'sepia']) {
      for (const systemDark of [false, true]) {
        const grystMode = grist === 'light' || grist === 'dark' ? grist : null;
        const expected = saved === 'light' || saved === 'dark' ? saved : (grystMode || (systemDark ? 'dark' : 'light'));
        cases.push({ saved, grist, systemDark, expected });
      }
    }
  }
  for (const { saved, grist, systemDark, expected } of cases) {
    const page = load({ saved, grist, systemDark });
    assert.strictEqual(page.dataset.theme, expected, `choix ${saved}, Grist ${grist}, système ${systemDark ? 'sombre' : 'clair'}`);
  }
});

test('THEME-02 Grist change de mode pendant que l\'app est ouverte : « système » le suit ; un choix explicite ne bouge pas', () => {
  const page = load({ grist: 'light', systemDark: false });
  assert.strictEqual(page.dataset.theme, 'light');
  assert.strictEqual(page.observers.length, 1, 'un seul observateur');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(page.observers[0].options)), { attributes: true, attributeFilter: ['data-grist-appearance'] }, 'il ne regarde que l\'attribut de Grist (pas data-theme : aucune boucle)');
  page.setGrist('dark');
  assert.strictEqual(page.dataset.theme, 'dark');
  page.setGrist('light');
  assert.strictEqual(page.dataset.theme, 'light');
  page.setSystem(true);
  assert.strictEqual(page.dataset.theme, 'light', 'le système passe en sombre, Grist reste clair : l\'app aussi');
  page.setGrist(undefined);
  assert.strictEqual(page.dataset.theme, 'dark', 'sans mode de Grist, le système reprend la main');
  page.Theme.set('light');
  page.setGrist('dark');
  assert.strictEqual(page.dataset.theme, 'light', 'le choix clair passe devant Grist');
  page.setSystem(false);
  page.setSystem(true);
  assert.strictEqual(page.dataset.theme, 'light', 'et devant le système');
});

test('THEME-03 « Système » rend la main à Grist ; le choix se garde, « système » aussi (Theme.mode dit le choix, jamais le mode affiché)', () => {
  const page = load({ grist: 'dark', systemDark: false });
  assert.strictEqual(page.Theme.mode, 'system');
  assert.strictEqual(page.dataset.theme, 'dark');
  page.Theme.set('light');
  assert.deepStrictEqual([page.Theme.mode, page.dataset.theme], ['light', 'light']);
  page.Theme.set('system');
  assert.deepStrictEqual([page.Theme.mode, page.dataset.theme], ['system', 'dark']);
  assert.deepStrictEqual([...page.stored.writes].map((write) => [...write]), [['ab_theme', 'light'], ['ab_theme', 'system']]);
  assert.deepStrictEqual([...page.Theme.MODES], ['system', 'light', 'dark']);
});
