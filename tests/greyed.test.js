'use strict';
// GREY : le pont du grisé (js/greyed.js, consigne 035) joué sans navigateur, avec des éléments et un `Grey` de pacotille. Le rendu (.gf-greyed) et le geste (aria-disabled, infobulle, clic qui explique)
// sont ceux du kit, mesurés dans Chromium (E2E-126 à 130) ; ici : ce que fait l'app avant que le kit soit là, au moment où il arrive, et quand la langue ou la page change.
const test = require('node:test');
const assert = require('node:assert');
const { create } = require('../js/greyed.js');

function element(title = null) {
  const classes = new Set();
  const attributes = new Map(title === null ? [] : [['title', title]]);
  return {
    disabled: false,
    isConnected: true,
    classes,
    attributes,
    classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name), contains: (name) => classes.has(name) },
    getAttribute: (name) => (attributes.has(name) ? attributes.get(name) : null),
    setAttribute: (name, value) => attributes.set(name, String(value)),
    removeAttribute: (name) => attributes.delete(name),
  };
}

// Le `Grey` du kit en pacotille : retient ce qu'on lui demande, et défait quand la raison est vide.
function kitGrey() {
  const calls = [];
  return {
    calls,
    set(target, reason, options) {
      calls.push({ target, reason, options });
      if (reason) target.classList.add('gf-greyed');
      else target.classList.remove('gf-greyed');
      return target;
    },
  };
}

const TEXTS = { fr: { 'grey.readOnly': 'Lecture seule', 'grey.hello': 'Bonjour {name}' }, en: { 'grey.readOnly': 'Read only', 'grey.hello': 'Hello {name}' } };
function setup() {
  let lang = 'fr';
  const explained = [];
  const greyed = create({
    text: (key, params) => TEXTS[lang][key].replace('{name}', (params && params.name) || ''),
    explain: (reason) => explained.push(reason),
  });
  return { greyed, explained, setLang: (value) => { lang = value; } };
}

test('GREY-01 sans le kit, un élément grisé l\'est du côté sûr : disabled, la classe du grisé, la raison en infobulle ; puis il retrouve son état d\'avant', () => {
  const { greyed } = setup();
  const button = element('Ajouter un nœud');
  greyed.set(button, 'grey.readOnly');
  assert.strictEqual(button.disabled, true);
  assert.ok(button.classes.has('gf-greyed'));
  assert.strictEqual(button.getAttribute('title'), 'Lecture seule');
  assert.strictEqual(greyed.is(button), true);
  greyed.set(button, null);
  assert.strictEqual(button.disabled, false);
  assert.ok(!button.classes.has('gf-greyed'));
  assert.strictEqual(button.getAttribute('title'), 'Ajouter un nœud', 'l\'infobulle d\'avant est rendue');
  assert.strictEqual(greyed.is(button), false);
  const bare = element();
  greyed.set(bare, 'grey.readOnly');
  greyed.set(bare, null);
  assert.strictEqual(bare.getAttribute('title'), null, 'un élément sans infobulle n\'en garde pas');
});

test('GREY-02 un bouton déjà désactivé avant d\'être grisé le redevient à la fin, jamais activé de force', () => {
  const { greyed } = setup();
  const button = element();
  button.disabled = true;
  greyed.set(button, 'grey.readOnly');
  greyed.set(button, 'grey.readOnly');   // deux fois : l'état d'avant n'est pas pris pour celui du grisé
  greyed.set(button, null);
  assert.strictEqual(button.disabled, true);
});

test('GREY-03 le kit arrive : les éléments en attente passent au grisé du kit (plus de disabled), avec la raison et le geste qui explique', () => {
  const { greyed, explained } = setup();
  const waiting = element('Réglages');
  greyed.set(waiting, 'grey.readOnly');
  const grey = kitGrey();
  greyed.use(grey);
  assert.strictEqual(waiting.disabled, false, 'aria-disabled à la place : le bouton garde le focus');
  assert.strictEqual(waiting.getAttribute('title'), 'Réglages', 'l\'infobulle d\'avant est rendue au kit, qui la garde pour la défaire');
  assert.strictEqual(grey.calls.length, 1);
  assert.strictEqual(grey.calls[0].target, waiting);
  assert.strictEqual(grey.calls[0].reason, 'Lecture seule');
  grey.calls[0].options.explain('Lecture seule', waiting);
  assert.deepStrictEqual(explained, ['Lecture seule'], 'sans geste donné, le clic dit la raison dans la fenêtre de l\'app');
  const later = element();
  greyed.set(later, 'grey.readOnly');
  assert.strictEqual(later.disabled, false, 'après le kit, jamais disabled');
  assert.strictEqual(grey.calls.length, 2);
});

test('GREY-04 l\'appelant peut dire lui-même ce que fait le clic (une raison déjà écrite dans la fenêtre), et l\'élément se défait par le kit', () => {
  const { greyed, explained } = setup();
  const grey = kitGrey();
  greyed.use(grey);
  const copy = element();
  const said = [];
  greyed.set(copy, 'grey.readOnly', { explain: (reason) => said.push(reason) });
  grey.calls[0].options.explain('Lecture seule');
  assert.deepStrictEqual(said, ['Lecture seule']);
  assert.deepStrictEqual(explained, [], 'la fenêtre de l\'app n\'est pas ouverte');
  greyed.set(copy, null);
  assert.strictEqual(grey.calls[1].reason, '', 'le kit défait le grisé');
  assert.ok(!copy.classes.has('gf-greyed'));
  assert.strictEqual(greyed.is(copy), false);
});

test('GREY-05 la langue change, ou la page refait ses textes : chaque raison est redite dans la langue qui vaut ; un élément parti de la page est oublié', () => {
  const { greyed, setLang } = setup();
  const grey = kitGrey();
  greyed.use(grey);
  const kept = element();
  const gone = element();
  greyed.set(kept, 'grey.readOnly');
  greyed.set(gone, 'grey.hello', { params: { name: 'Ada' } });
  assert.strictEqual(grey.calls[1].reason, 'Bonjour Ada', 'les paramètres du texte passent');
  setLang('en');
  gone.isConnected = false;
  greyed.refresh();
  assert.strictEqual(grey.calls[grey.calls.length - 1].target, kept);
  assert.strictEqual(grey.calls[grey.calls.length - 1].reason, 'Read only');
  assert.strictEqual(greyed.is(gone), false, 'un élément qui n\'est plus dans la page n\'est pas gardé');
  const before = grey.calls.length;
  greyed.refresh();
  assert.strictEqual(grey.calls.length, before + 1, 'seul l\'élément resté est redit');
});

test('GREY-06 sans le kit, la langue change : l\'infobulle du côté sûr suit', () => {
  const { greyed, setLang } = setup();
  const button = element();
  greyed.set(button, 'grey.readOnly');
  setLang('en');
  greyed.refresh();
  assert.strictEqual(button.getAttribute('title'), 'Read only');
  assert.strictEqual(button.disabled, true);
});
