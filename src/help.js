// The help panel behind the "?" on the main menu: four short pages.
//
//   HOW IT WORKS   the round, the money, fighting
//   CONTROLS       for whatever you're holding (the other devices a tap away)
//   HEROES         what every power and finisher does, one line each
//   PICKUPS        coins, pills, potions, and the finds that need a power
//
// Plain words, short lines. What it says about the money is how the game
// works: the prize is the server's, set when you drop in (see rtp.js).
import { POWERS } from './powers.js';
import { SUPERS } from './supers.js';
import { CONFIG } from './config.js';
import { powerIcon, buffIcon } from './icons.js';
import { SFX } from './audio.js';

const $ = (id) => document.getElementById(id);

// power button / finisher, in one line each
const MOVES = {
  flight: ['Take off or land.', 'Grab someone, fly up, slam them down.'],
  speed: ['Run very fast for 3 seconds.', 'Dash through everyone in front of you.'],
  invisibility: ['Nobody can see you for 5 seconds.', 'Vanish and strike down the nearest five.'],
  telekinesis: ['Hold to lift a person or object. Let go to throw.', 'Lift everything nearby, then fling it away.'],
  pyro: ['Pour fire in front of you.', 'A ring of fire burns everyone around you.'],
  cryo: ['Freeze everyone near you. Hit them to shatter them.', 'Ice spikes burst up around you.'],
  teleport: ['Blink forward.', 'Open a rift that pulls enemies in and implodes.'],
  xray: ['See through walls for 6 seconds.', 'Fire a beam from your eyes. Turn to sweep it.'],
  shapeshift: ['Hide as an object. Move or attack to come out.', 'Become a car. Run people over.'],
  duplication: ['Two copies fight beside you.', 'A whole crowd of copies.'],
  hypnosis: ['Make one enemy fight for you.', 'Play as an enemy. Press again to jump to the next. Bodies you leave drop dead.'],
  sonic: ['A sound beam that stuns. Turn to sweep it.', 'A scream: kills up close, stuns further out.'],
  chrono: ['See an enemy’s next four moves, and how to answer each.', 'Stop time for everyone but you.'],
  gravity: ['Drop one enemy into the sky, then back down.', 'Everyone falls sideways, the way you are facing.'],
  animation: ['The nearest object gets up and holds enemies for you.', 'Every object around you gets up and fights.'],
};

const CONTROLS = {
  keys: ['KEYBOARD', [['Move', 'W / S'], ['Turn', 'A / D'], ['Look', 'Drag the mouse'], ['Attack', 'M'], ['Block', 'Hold K'], ['Power', 'SPACE'], ['Finisher', 'F'], ['Switch hero', 'TAB']]],
  touch: ['TOUCH', [['Move', 'Drag anywhere'], ['Look', 'Drag a second finger'], ['Attack', 'ATTACK button'], ['Block', 'Hold the shield'], ['Power', 'Big hero button'], ['Finisher', 'Gold button'], ['Switch hero', 'SWITCH button']]],
  pad: ['CONTROLLER', null],
};
const padRows = (L) => [['Move', 'Left stick'], ['Look', 'Right stick'], ['Attack', L.attack], ['Block', 'Hold ' + L.block], ['Power', L.power], ['Finisher', L.super], ['Switch hero', L.switch], ['Camera behind you', L.recenter]];

const li = (items) => `<ul>${items.map((t) => `<li>${t}</li>`).join('')}</ul>`;
const block = (title, body) => `<section class="h-sec"><h3>${title}</h3>${body}</section>`;
const table = (rows) => `<dl class="h-table">${rows.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl>`;

const TABS = [
  ['how', 'HOW IT WORKS'], ['controls', 'CONTROLS'], ['heroes', 'HEROES'], ['pickups', 'PICKUPS'],
];

export class HelpPanel {
  constructor(ui) {
    this.ui = ui;
    this.tab = 'how';
    this.device = null;                 // which controls page (null: whatever is in use)
    this.el = $('help');
    $('help-tabs').innerHTML = TABS.map(([id, name]) => `<button class="h-tab" role="tab" data-tab="${id}">${name}</button>`).join('');
    $('help-tabs').addEventListener('click', (e) => { const b = e.target.closest('.h-tab'); if (b) { SFX.click(); this.show(b.dataset.tab); } });
    $('help-body').addEventListener('click', (e) => { const b = e.target.closest('[data-device]'); if (b) { SFX.click(); this.device = b.dataset.device; this.render(); } });
    $('help-btn').addEventListener('click', () => this.open());
    $('help-close').addEventListener('click', () => this.close());
    this.el.addEventListener('click', (e) => { if (e.target === this.el) this.close(); });
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen) {
        if (this.ui.menuOpen && !e.repeat && (e.key === '?' || e.code === 'KeyH')) { e.preventDefault(); this.open(); }
        return;
      }
      if (e.code === 'Escape' || e.key === '?' || e.code === 'KeyH') this.close();
      else if (e.code === 'ArrowLeft' || e.code === 'KeyA') this.step(-1);
      else if (e.code === 'ArrowRight' || e.code === 'KeyD') this.step(1);
      else if (e.code === 'ArrowUp' || e.code === 'KeyW') this.scroll(-70);
      else if (e.code === 'ArrowDown' || e.code === 'KeyS') this.scroll(70);
      else return;
      e.preventDefault();
    });
  }

  get isOpen() { return !this.el.classList.contains('hidden'); }
  open() { SFX.unlock(); SFX.click(); this.device = null; this.el.classList.remove('hidden'); this.show('how'); }
  close() { if (!this.isOpen) return; SFX.click(); this.el.classList.add('hidden'); document.activeElement?.blur?.(); }
  show(tab) { this.tab = tab; this.render(); $('help-body').scrollTop = 0; }
  step(d) { const i = TABS.findIndex(([id]) => id === this.tab); SFX.click(); this.show(TABS[(i + d + TABS.length) % TABS.length][0]); }
  scroll(px) { $('help-body').scrollTop += px; }

  render() {
    for (const b of $('help-tabs').children) { const on = b.dataset.tab === this.tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }
    $('help-body').innerHTML = this[this.tab]();
  }

  how() {
    return block('THE ROUND', li([
      'Pick a hero and a stake, then <b>DROP IN</b>. The stake leaves your balance.',
      'Beat enemies and grab coins to fill your total.',
      'Nothing can finish you until your total is full.',
      'Then the hunters come. When they get you, the round ends and you are paid your total.',
    ])) + block('YOUR PRIZE', li([
      'Each round’s prize is set by chance the moment you drop in. It can be more than your stake, less, or nothing.',
      'How you play changes how fast you get there, not how much you win.',
      'Your total keeps filling even if you stop.',
      'Closed the game mid-round? The prize is paid next time you open it on this device.',
    ])) + block('FIGHTING', li([
      '<b>Attack</b> three times for a combo. The third hit is the strongest and breaks a block.',
      '<b>Hold block</b> to stop hits from the front.',
      '<b>Tap block</b> just before a hit lands to parry. Hit back for extra damage.',
      'Enemies block and parry too.',
    ])) + block('POWERS', li([
      '<b>Power</b>: a useful move. Recharges in seconds.',
      '<b>Finisher</b>: a deadly move. Takes longer to recharge.',
      `<b>Switch hero</b> up to ${CONFIG.SWITCHES_PER_GAME} times a round.`,
      '<b>Rare</b> heroes come and go. A locked one may be back next round.',
    ]));
  }

  controls() {
    const now = this.ui.padOn ? 'pad' : this.ui.isTouchMenu ? 'touch' : 'keys', dev = this.device || now;
    const rows = dev === 'pad' ? padRows(this.ui.padLabels || { attack: '□ / X', block: 'L1 / LB', power: 'R2 / RT', super: '○ / B', switch: '△ / Y', recenter: 'L2 / LT' }) : CONTROLS[dev][1];
    return `<div class="h-devices">${Object.entries(CONTROLS).map(([id, [name]]) => `<button data-device="${id}" class="${id === dev ? 'on' : ''}">${name}</button>`).join('')}</div>` + table(rows)
      + '<p class="h-note">Telekinesis: hold the power button to lift, let go to throw.</p>';
  }

  heroes() {
    return `<div class="h-heroes">${POWERS.map((p) => `<article><span class="h-ico">${powerIcon(p.id, '100%')}</span><div><h4>${p.name}${p.rare ? ' <i>RARE</i>' : ''}</h4>`
      + `<p><b>${p.use}:</b> ${MOVES[p.id][0]}</p><p class="fin"><b>${SUPERS[p.id].name}:</b> ${MOVES[p.id][1]}</p></div></article>`).join('')}</div>`
      + '<p class="h-note"><b class="k-pow">White</b> is the power, <b class="k-fin">gold</b> is the finisher.</p>';
  }

  pickups() {
    const item = (id, name, text) => `<div><dt><span class="h-ico">${buffIcon(id)}</span>${name}</dt><dd>${text}</dd></div>`;
    const dur = Object.fromEntries([...CONFIG.PILLS, ...CONFIG.POTIONS].map((d) => [d.id, d.duration]));
    return block('PILLS AND POTIONS', `<dl class="h-table wide">${
      item('absorb', 'Power Absorption', `For ${dur.absorb} seconds, take the power of anyone you beat.`)
      + item('twopower', 'Two Powers', `A second power at once, for ${dur.twopower} seconds.`)
      + item('extraswitch', 'Extra Switch', 'One more hero switch.')
      + item('enlarge', 'Enlarge', `Be a giant for ${dur.enlarge} seconds. Walk over people.`)
      + item('fireball', 'Fireball', 'Your next attack throws it.')
      + item('landing', 'Superhero Landing', 'Leap up, steer, and crash down.')}</dl>`)
      + block('THINGS TO BREAK', li(['Bins, benches, hydrants and cars drop coins.', 'Cars explode and take out enemies standing close.']))
      + block('HIDDEN COINS', table([
        ['Frozen in ice', 'Melt it with fire'], ['Burning car', 'Put it out with ice'], ['On a rooftop', 'Fly up'],
        ['Buried', 'Find it with X-ray'], ['Vault', 'Break it with a finisher'],
      ]));
  }
}
