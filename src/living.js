// Animation: street furniture that gets up and fights.
//
// A LivingProp is an ordinary prop mesh (the same hydrant, bin, bench, car,
// mailbox, tree, lamp, bush, hedge, fence, flower bed or shed the city is
// dressed with) given cartoon limbs: two rubber-hose legs in big red sneakers
// and two arms in white gloves. No face: the limbs do the acting. They are
// separate little meshes hung off pivots. Getting up, running and grabbing are
// posed by hand each frame; fighting uses the heroes' own moves (their jabs,
// hooks, uppercuts and kicks, their stance and flinches: see limbanim.js), plus
// a guard. The limbs grow out of the prop as it gets to its feet, and fold back
// in when it goes back to sleep.
//
// Only things already standing on the street wake up; nothing is conjured.
//
//   the power button   Wake a sidekick    the nearest thing to you: it grabs whoever is
//                                         after you and holds them open for your counter
//   the finisher       Street Party       everything around you wakes and mobs the
//                                         enemies near you, like the Mob's copies do
//
// Their kills are the player's (Game.killBot, paid through the round director).
//
// The game half of this file is methods of Game (installed by game.js); the
// LivingProp class is also what the asset catalog renders.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { paint } from './world.js';
import { FXC } from './fx.js';
import { SFX } from './audio.js';
import { rand, clamp, pick } from './utils.js';
import { bakeMove, samplePose, mixPose, newPose, setLimb } from './limbanim.js';

const TAU = Math.PI * 2;
const WAKE_R = 15, PARTY_R = 17;       // how far the sidekick / the party can be woken from (m)
const GREEN = 0x5fe04a, GREEN_DEEP = 0x1f8a2e;
const HOSE = 0x1d1b24, SNEAKER = 0xe8413c, WHITE = 0xffffff;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const smooth = (x) => { const k = clamp(x, 0, 1); return k * k * (3 - 2 * k); };
// 0..1 with a small overshoot at the end, and a soft start
const softBack = (x) => { const k = clamp(x, 0, 1); return smooth(k) + Math.sin(Math.PI * k) * k * k * 0.16; };
// a limb k of the way out: it lengthens as it comes, a little ahead in girth
const grow = (o, k) => { const g = Math.max(0.001, k), r = Math.max(0.001, Math.min(1, k * 1.7)); o.scale.set(k > 1 ? k : r, g, k > 1 ? k : r); };

// How each kind wears its limbs. Lengths in metres; the rest is found on the
// mesh itself (see fit()), so a reskinned prop still gets its arms in the right place.
//   leg / arm   limb lengths            hip      half the gap between the legs (x the width)
//   shY         shoulder height (x h, at most maxSh)
//   r           how wide it is to walk into              hp / hit       blows it takes / damage it does
export const LIVING = {
  hydrant: { leg: 0.5, arm: 0.54, hip: 0.5, shY: 0.6, r: 0.5, hp: 3, hit: 38, speed: 11.5 },
  bin: { leg: 0.55, arm: 0.62, hip: 0.5, shY: 0.66, r: 0.6, hp: 3, hit: 38, speed: 11.5 },
  mailbox: { leg: 0.46, arm: 0.52, hip: 0.9, shY: 0.86, r: 0.45, hp: 2, hit: 34, speed: 12.5 },
  bush: { leg: 0.46, arm: 0.6, hip: 0.4, shY: 0.5, r: 0.7, hp: 3, hit: 34, speed: 12 },
  bench: { leg: 0.62, arm: 0.78, hip: 0.72, shY: 0.55, r: 1.0, hp: 4, hit: 44, speed: 10.5 },
  tree: { leg: 0.8, arm: 1.15, hip: 0.5, shY: 0.4, r: 0.7, hp: 4, hit: 46, speed: 10, maxSh: 1.4 },
  lamppost: { leg: 0.85, arm: 1.15, hip: 0.6, shY: 0.3, r: 0.5, hp: 3, hit: 42, speed: 11, maxSh: 1.6 },
  hedge: { leg: 0.52, arm: 0.76, hip: 0.6, shY: 0.6, r: 0.9, hp: 4, hit: 40, speed: 10.5 },
  fence: { leg: 0.5, arm: 0.72, hip: 0.72, shY: 0.7, r: 1.0, hp: 2, hit: 36, speed: 11.5 },
  flowers: { leg: 0.44, arm: 0.56, hip: 0.6, shY: 0.4, r: 0.7, hp: 2, hit: 32, speed: 12.5 },
  shed: { leg: 0.85, arm: 1.05, hip: 0.6, shY: 0.5, r: 1.15, hp: 6, hit: 66, speed: 9 },
  car: { leg: 0.78, arm: 1.0, hip: 0.82, shY: 0.5, r: 1.35, hp: 6, hit: 70, speed: 9.5 },
};
export const LIVING_KINDS = Object.keys(LIVING);

// The moves each build throws. Uprights use everything; wide things (a bench, a
// fence) keep to punches and front kicks, and turn less, so they don't sweep the
// street; a car boxes with its front end up on four legs.
const HANDS = ['jab_cross', 'hook', 'uppercut_jab', 'elbow_uppercut_combo'];
const FIGHT = {
  upright: { moves: [...HANDS, 'mma_kick_2', 'side_kick', 'roundhouse_kick', 'mma_kick', 'standing_melee_kick'], turn: 1 },
  wide: { moves: [...HANDS, 'standing_melee_kick', 'mma_kick_2'], turn: 0.4 },
  car: { moves: ['jab_cross', 'hook', 'uppercut_jab', 'mutant_swiping'], turn: 0.22 },
};
const buildOf = (kind) => (kind === 'car' ? 'car' : ['bench', 'hedge', 'fence', 'shed', 'flowers'].includes(kind) ? 'wide' : 'upright');
const ATK_SPEED = 1.25;                 // as the heroes (anim.js)
const FLINCHES = ['reaction', 'reaction_2', 'reaction_3'];

// ---- limb geometry (vertex-coloured, shared by every living prop of a size) ----
const GEO = new Map();
function limbGeos(key, make) {
  let g = GEO.get(key);
  if (!g) { g = make(); for (const k in g) g[k].userData.shared = true; GEO.set(key, g); }
  return g;
}
const cyl = (r, len, hex) => { const g = new THREE.CylinderGeometry(r, r, len, 7); g.translate(0, -len / 2, 0); return paint(g, hex); };
const ball = (rx, ry, rz, x, y, z, hex, seg = 10) => { const g = new THREE.SphereGeometry(1, seg, Math.max(6, seg - 3)); g.scale(rx, ry, rz); g.translate(x, y, z); return paint(g, hex); };
const slab = (w, h, d, x, y, z, hex) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return paint(g, hex); };

function legGeos(L, s) {
  return limbGeos(`leg:${L.toFixed(2)}:${s.toFixed(2)}`, () => {
    const half = L / 2, r = 0.05 * s;
    return {
      thigh: mergeGeometries([cyl(r, half, HOSE), ball(r * 1.25, r * 1.25, r * 1.25, 0, -half, 0, HOSE, 7)], false),
      // the shin ends in a sock and a sneaker: red upper, white toe cap, white sole, laces
      shin: mergeGeometries([
        cyl(r, half * 0.9, HOSE),
        cyl(r * 1.7, 0.07 * s, WHITE).translate(0, -half * 0.72, 0),
        ball(0.115 * s, 0.085 * s, 0.2 * s, 0, -half + 0.03 * s, 0.085 * s, SNEAKER),
        ball(0.1 * s, 0.07 * s, 0.09 * s, 0, -half + 0.02 * s, 0.23 * s, WHITE, 8),
        slab(0.215 * s, 0.04 * s, 0.42 * s, 0, -half - 0.045 * s, 0.085 * s, WHITE),
        // a red tread, so a kick shows a shoe and not a blank white tile
        slab(0.15 * s, 0.012 * s, 0.17 * s, 0, -half - 0.068 * s, 0.17 * s, SNEAKER),
        slab(0.15 * s, 0.012 * s, 0.11 * s, 0, -half - 0.068 * s, -0.04 * s, SNEAKER),
        slab(0.11 * s, 0.012 * s, 0.02 * s, 0, -half + 0.118 * s, 0.07 * s, WHITE),
        slab(0.11 * s, 0.012 * s, 0.02 * s, 0, -half + 0.112 * s, 0.13 * s, WHITE),
      ], false),
    };
  });
}
function armGeos(A, s) {
  return limbGeos(`arm:${A.toFixed(2)}:${s.toFixed(2)}`, () => {
    const half = A / 2, r = 0.042 * s;
    return {
      upper: mergeGeometries([cyl(r, half, HOSE), ball(r * 1.25, r * 1.25, r * 1.25, 0, -half, 0, HOSE, 7)], false),
      // the forearm ends in a cuff and a four-fingered glove
      fore: mergeGeometries([
        cyl(r, half * 0.85, HOSE),
        cyl(r * 2.2, 0.06 * s, WHITE).translate(0, -half * 0.74, 0),
        ball(0.105 * s, 0.115 * s, 0.085 * s, 0, -half - 0.04 * s, 0, WHITE),
        ball(0.04 * s, 0.05 * s, 0.04 * s, 0, -half - 0.01 * s, 0.09 * s, WHITE, 7),
      ], false),
    };
  });
}

// Where the limbs go on this particular mesh: its size, and the surface at
// shoulder height (found by casting rays at it, so a tree gets its arms on the
// trunk and not out at the edge of the canopy). Cached per geometry.
const FIT = new Map();
const _ray = new THREE.Raycaster(), _probeMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
function fit(mesh, kind) {
  const geo = mesh.geometry, key = geo.uuid + ':' + mesh.scale.x.toFixed(2);
  let f = FIT.get(key);
  if (f) return f;
  const K = LIVING[kind];
  if (!geo.boundingBox) geo.computeBoundingBox();
  const bb = geo.boundingBox, sc = mesh.scale.x;
  const min = bb.min.clone().multiplyScalar(sc), max = bb.max.clone().multiplyScalar(sc);
  const h = max.y - Math.max(0, min.y), cx = (min.x + max.x) / 2, cz = (min.z + max.z) / 2;
  // cars and benches are long: they go nose first, their limbs along the sides
  const long = (max.z - min.z) > (max.x - min.x) * 1.5;
  const probe = new THREE.Mesh(geo, _probeMat);
  probe.scale.setScalar(sc); probe.updateMatrixWorld(true);
  const cast = (ox, oy, oz, dx, dz, fallback) => {
    _ray.set(new THREE.Vector3(ox, oy, oz), new THREE.Vector3(dx, 0, dz));
    const hit = _ray.intersectObject(probe, false)[0];
    return hit ? hit.point : fallback;
  };
  const shY = Math.min(h * K.shY, K.maxSh ?? 99);
  // its middle front to back at a given height (a lamp's arm hangs out over the
  // street, but its limbs belong on the pole)
  const midZ = (y) => { const a = cast(cx, y, max.z + 2, 0, -1, null), b = cast(cx, y, min.z - 2, 0, 1, null); return a && b && !long0 ? (a.z + b.z) / 2 : cz; };
  const long0 = long && h < 2;                       // (a car: long all the way down)
  const sz = midZ(shY);
  const shR = cast(max.x + 2, shY, sz, -1, 0, new THREE.Vector3(max.x, shY, sz));
  const shL = cast(min.x - 2, shY, sz, 1, 0, new THREE.Vector3(min.x, shY, sz));
  // the legs come out of what it stands on: for something top-heavy (a tree, a
  // lamp, a mailbox on its post) that's the trunk, not the width of the canopy
  const lowY = Math.max(0, min.y) + Math.min(0.3, h * 0.16);
  const lz = midZ(lowY);
  const bR = cast(max.x + 2, lowY, lz, -1, 0, null), bL = cast(min.x - 2, lowY, lz, 1, 0, null);
  const slim = bR && bL && (bR.x - bL.x) < Math.max(max.x - min.x, max.z - min.z) * 0.55 && !long0;
  const foot = slim ? (bR.x + bL.x) / 2 : cx, half = slim ? (bR.x - bL.x) / 2 : (max.x - min.x) * 0.5 * K.hip;
  f = {
    foot, h, w: max.x - min.x, d: max.z - min.z, cx, cz, long,
    shL: new THREE.Vector3(shL.x, shY, sz), shR: new THREE.Vector3(shR.x, shY, sz),
    hipX: Math.max(0.17, half),
    hipZ: long && !slim ? [cz + (max.z - min.z) * 0.24, cz - (max.z - min.z) * 0.24] : [slim ? lz : cz],
  };
  FIT.set(key, f);
  return f;
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion();

export class LivingProp {
  // mesh: the prop (its origin on the ground, facing +Z). mat: the vertex-colour material for the limbs.
  constructor(mesh, kind, mat) {
    const K = this.K = LIVING[kind] || LIVING.bin;
    this.kind = kind;
    this.mesh = mesh;
    const F = this.F = fit(mesh, kind);
    const s = this.s = clamp(0.78 + F.h * 0.24, 0.9, 1.65) * (kind === 'car' ? 1.25 : 1);
    this.root = new THREE.Group();          // on the ground, turned to face where it's going
    this.body = new THREE.Group();          // rides up on the legs; the prop hangs in it
    this.root.add(this.body);
    this.limbs = [];
    const part = (geo, parent, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = mesh.castShadow;
      parent.add(m);
      this.limbs.push(m);
      return m;
    };
    // legs: hip -> knee -> sneaker (a long prop gets a pair at each end)
    const lg = legGeos(K.leg, s);
    this.legs = [];
    for (const hz of F.hipZ) for (const sd of [-1, 1]) {
      const hip = part(lg.thigh, this.body, F.foot + sd * F.hipX, 0.05, hz);
      const knee = part(lg.shin, hip, 0, -K.leg / 2, 0);
      this.legs.push({ hip, knee, sd, off: (sd > 0 ? Math.PI : 0) + (hz === F.hipZ[0] ? 0 : Math.PI) });
    }
    // arms: shoulder -> elbow -> glove
    const ag = armGeos(K.arm, s);
    this.arms = [];
    for (const sd of [-1, 1]) {
      const at = sd < 0 ? F.shL : F.shR;
      const sh = part(ag.upper, this.body, at.x - sd * 0.03, at.y, F.hipZ.length > 1 ? F.cz + F.d * 0.3 : at.z);
      const el = part(ag.fore, sh, 0, -K.arm / 2, 0);
      this.arms.push({ sh, el, sd });
    }
    this.pos = this.root.position;
    this.yaw = 0;
    this.k = 0;            // 0 asleep (no limbs) .. 1 awake
    this.awake = true;     // false: folding back up
    this.ph = rand(0, TAU);
    this.run = 0;          // 0 standing .. 1 flat out
    this.speed = 0;
    // fighting: act is the move being played (a blow or a flinch), else a stance
    this.style = FIGHT[buildOf(kind)];
    this.moveI = Math.floor(rand(0, 12));
    this.act = null;       // { b, t, end, speed, mode: 'attack' | 'hit' }
    this.stance = false;   // squared up to somebody
    this.guard = false;    // arms up: a blow is coming
    this.guardK = 0;
    this.fightK = 0;       // how much of the fight pose is showing, 0..1
    this.cur = newPose(); this.was = newPose(); this.mixK = 1; this.src = null;
    this.butt = 0;         // a headbutt, while its hands are full
    this.grab = 0;         // 0..1 both arms round somebody
    this.flinch = 0;
    this.adopt();
    this.pose(0, 0);
  }

  // take the prop into the body (and take it back if something else re-parented it)
  adopt() {
    const m = this.mesh;
    if (m.parent !== this.body) { this.body.add(m); m.position.set(0, 0, 0); m.rotation.set(0, 0, 0); }
  }

  get attacking() { return this.act?.mode === 'attack'; }
  get reeling() { return this.act?.mode === 'hit'; }

  // throw a blow (the next in its repertoire, or a named one). Returns how long
  // it takes and when it lands, in seconds from now.
  attack(name = this.style.moves[this.moveI++ % this.style.moves.length]) {
    const b = bakeMove(name);
    if (!b) return { dur: 0.6, hits: [0.25] };
    const hits = b.impacts.length ? b.impacts : [b.dur * 0.5];
    const from = Math.max(0, hits[0] - 0.42), end = Math.min(b.dur, hits[hits.length - 1] + 0.32);
    this.play(b, from, end, ATK_SPEED, 'attack');
    return { dur: (end - from) / ATK_SPEED, hits: hits.map((h) => (h - from) / ATK_SPEED) };
  }
  // knocked about by one
  reel() {
    this.flinch = 1;
    const b = bakeMove(pick(FLINCHES));
    if (b) this.play(b, 0.06, b.dur * 0.55, 1.4, 'hit');
  }
  play(b, from, end, speed, mode) { this.act = { b, t: from, z0: samplePose(b, from, newPose()).z, end, speed, mode }; }

  // the fight layer: the heroes' stance, moves and flinches, laid over the
  // hand-made pose and blended in and out of it
  fight(dt, time) {
    const act = this.act;
    if (act) { act.t += dt * act.speed; if (act.t >= act.end) this.act = null; }
    const a = this.act, want = this.awake && this.k >= 1 && this.grab < 0.35 && (a || this.guard || (this.stance && this.run < 0.4)) ? 1 : 0;
    this.fightK += (want - this.fightK) * Math.min(1, dt * (want ? 16 : 9));
    this.guardK += ((this.guard && !a ? 1 : 0) - this.guardK) * Math.min(1, dt * 20);
    if (this.fightK < 0.004 || !bakeMove('jab_cross')) { this.fightK = want ? this.fightK : 0; return; }

    // whatever it's doing now, eased in from whatever it was doing before
    const src = a ? a.b.name + ':' + a.mode + ':' + (a.id ||= Math.random()) : 'stance';
    if (src !== this.src) { mixPose(this.cur, this.cur, 0, this.was); this.src = src; this.mixK = 0; }
    this.mixK = Math.min(1, this.mixK + dt / 0.15);
    const p = this._p || (this._p = newPose());
    if (a) { samplePose(a.b, a.t, p); p.z -= a.z0; p.x = 0; }
    else { samplePose(bakeMove('jab_cross'), 0, p); p.x = p.z = 0; p.lift = Math.max(0, Math.sin(time * 9 + this.ph0())) * 0.035; }   // up on its toes
    if (this.guardK > 0.01) {
      // forearms up and together in front, weight back
      const g = this._g || (this._g = newPose());
      mixPose(p, p, 0, g);
      for (const i of [0, 1]) { const sd = i ? 1 : -1; setLimb(g, i, _a.set(-sd * 0.22, -0.3, 0.93).normalize(), _b.set(-sd * 0.3, 0.94, 0.16).normalize()); }
      g.z = -0.16; g.lift = 0;
      mixPose(p, g, this.guardK, p);
    }
    // (easing between two far-apart poses can change its mind about which way round
    // is shorter, so nothing may turn faster than the quickest real blow does)
    const last = mixPose(this.cur, this.cur, 0, this._l || (this._l = newPose()));
    const c = mixPose(this.was, p, smooth(this.mixK), this.cur), fk = this.fightK, wide = this.legs.length > 2;
    if (dt > 0 && fk > 0.5) for (let i = 0; i < 9; i++) { _q1.copy(c.q[i]); c.q[i].copy(last.q[i]).rotateTowards(_q1, (i ? 34 : 22) * dt); }

    // the trunk turns with the move (less, the wider it is)
    const bq = _q1.identity().slerp(c.q[0], this.style.turn);
    this.body.quaternion.slerp(bq, fk);
    const inv = _q2.copy(this.body.quaternion).invert();
    const point = (up, lo, i) => {
      up.quaternion.slerp(_q3.copy(inv).multiply(c.q[1 + i * 2]), fk);
      lo.quaternion.slerp(_q3.copy(c.q[1 + i * 2]).invert().multiply(c.q[2 + i * 2]), fk);
    };
    this.arms.forEach((A, i) => point(A.sh, A.el, i));
    if (!wide) {
      this.legs.forEach((L, i) => point(L.hip, L.knee, 2 + i));
      // ...and stands as high as whichever leg is holding it up
      let low = 0;
      this.legs.forEach((L, i) => {
        const y = _a.copy(L.hip.position).applyQuaternion(this.body.quaternion).y
          + (_a.set(0, -1, 0).applyQuaternion(c.q[5 + i * 2]).y + _b.set(0, -1, 0).applyQuaternion(c.q[6 + i * 2]).y) * this.K.leg / 2;
        low = Math.min(low, y);
      });
      const y = 0.06 * this.s - low + c.lift * 0.8;
      this.body.position.y += (y - this.body.position.y) * fk;
    }
    // the lunge of it, without leaving its spot
    this.body.position.z += clamp(c.z * 0.55, -0.5, 0.75) * fk;
  }

  // one frame. time only drives the idle bounce.
  pose(dt, time) {
    const K = this.K, s = this.s;
    // getting up: it gathers itself, the legs push out of it and lift it off the
    // ground, then the arms follow (and the same, quicker, backwards)
    this.k = clamp(this.k + dt * (this.awake ? 0.95 : -1.7), 0, 1);
    const w = this.k;
    const k = this.awake ? softBack((w - 0.12) / 0.55) : smooth((w - 0.12) / 0.75);          // legs
    const ka = this.awake ? softBack((w - 0.45) / 0.5) : smooth((w - 0.4) / 0.6);            // arms
    const stir = w < 1 ? Math.sin(w * 30) * Math.sin(Math.PI * w) : 0;                      // it rocks as it works itself loose
    const crouch = this.awake ? Math.sin(Math.PI * clamp(w / 0.24, 0, 1)) * 0.1 : 0;
    this.run += (clamp(this.speed / 7, 0, 1) - this.run) * Math.min(1, dt * 9);
    this.ph += dt * (4.5 + this.speed * 1.15) * (this.run > 0.05 ? 1 : 0);
    this.flinch = Math.max(0, this.flinch - dt * 3.5);
    const run = this.run, ph = this.ph;
    const idle = Math.sin(time * 5.5 + this.ph0()) * (1 - run);

    this.butt = Math.max(0, this.butt - dt * 3);
    const butt = Math.sin(Math.PI * this.butt) * (this.butt > 0 ? 1 : 0);

    // the body: up on its legs, bobbing, leaning into the run, squashed by a blow
    const legLen = K.leg * 0.93 + 0.07 * s;
    const squash = (1 - this.flinch * 0.22) * (1 - crouch);
    this.body.position.set(0, legLen * k * (1 - 0.05 * run) + Math.abs(Math.sin(ph)) * 0.09 * run * k + idle * 0.025 * k, butt * 0.22);
    this.body.rotation.set(0.2 * run + butt * 0.42 - this.flinch * 0.3, 0, Math.sin(ph) * 0.07 * run + stir * 0.07);
    this.body.scale.set(1 + (1 - squash) * 0.6, squash, 1 + (1 - squash) * 0.6);

    for (const L of this.legs) {
      const p = ph + L.off;
      grow(L.hip, k);
      L.hip.rotation.set(-Math.sin(p) * 0.95 * run - 0.2 * run, 0, L.sd * (0.06 + 0.1 * (1 - run)) * 1);
      L.knee.rotation.set((0.12 + Math.max(0, Math.cos(p)) * 1.25) * run + this.flinch * 0.5, 0, 0);
    }
    for (let i = 0; i < this.arms.length; i++) {
      const A = this.arms[i], p = ph + (A.sd > 0 ? 0 : Math.PI);
      grow(A.sh, ka);
      // at rest: out from the side, elbows bent, fists up; pumping when it runs
      let rx = Math.sin(p) * 1.05 * run - 0.25 * (1 - run), rz = A.sd * (0.55 + 0.2 * (1 - run) + idle * 0.04), el = -(1.5 * run + 1.9 * (1 - run));
      if (this.grab > 0) { const g = this.grab; rx = rx * (1 - g) - 1.45 * g; rz = rz * (1 - g) - A.sd * 0.28 * g; el = el * (1 - g) - 0.5 * g; }
      A.sh.rotation.set(rx, 0, rz);
      A.el.rotation.set(el, 0, 0);
    }
    this.fight(dt, time);
    this.root.rotation.y = this.yaw;
  }
  ph0() { return this.F.h * 3.1; }

  // a fixed pose, for a still picture (the asset catalog)
  still(run = 1, ph = 1.15) { this.k = 1; this.awake = true; this.run = run; this.speed = run * 7; this.ph = ph; this.pose(0, 0); return this; }
  // ...or part way through a move: 1 = the moment it lands
  stillFight(name, k = 1) {
    this.still(0, 0); this.stance = true;
    if (name === 'guard') this.guard = true;
    const m = name && name !== 'guard' ? this.attack(name) : null, T = m ? m.hits[0] * k : 0.8;
    for (let i = 0; i < 40; i++) this.pose(T / 40, 0);
    return this;
  }

  dispose() {
    this.root.parent?.remove(this.root);
    for (const m of this.limbs) m.userData.outline?.parent?.remove(m.userData.outline);
  }
}

// ======================================================================
// the game's side of it
// ======================================================================
export const livingMethods = {
  initLiving() { this.living = []; },

  // l: something standing on the street (world.wakeablesNear). It's taken off
  // the street for the duration, from exactly where and how it stands.
  wakeProp(l, { dur = 11, mode = 'mob', delay = 0 } = {}) {
    const W = this.world;
    l.busy = true;
    const mesh = l.dress ? W.takeDressing(l) : l.mesh;
    const home = mesh.parent, yaw = mesh.rotation.y, x = mesh.position.x, y = mesh.position.y, z = mesh.position.z;
    const lp = new LivingProp(mesh, l.type, W.vcMat);
    lp.l = l; lp.mode = mode;
    lp.home = home;
    lp.yaw = yaw;
    lp.pos.set(x, y, z);
    lp.root.rotation.y = yaw;
    lp.until = this.time + dur + delay;
    lp.wakeAt = this.time + delay;
    lp.started = false;
    lp.k = 0;
    lp.hp = lp.K.hp; lp.cd = rand(0.2, 0.5); lp.repath = 0; lp.target = null; lp.hitAt = 0; lp.strikes = []; lp.jabs = 0;
    lp.slot = rand(0, TAU); lp.slotR = rand(2.4, 4.2) + lp.K.r * 0.6;
    this.scene.add(lp.root);
    this.living.push(lp);
    return lp;
  },

  // back to being furniture, where it stands
  sleepProp(lp, quiet = false) {
    const i = this.living.indexOf(lp);
    if (i >= 0) this.living.splice(i, 1);
    const W = this.world, l = lp.l, m = lp.mesh, x = lp.pos.x, z = lp.pos.z;
    if (lp.held) { lp.held.pinUntil = 0; lp.held = null; }
    let down = false;
    if (l.dress) { down = W.putDressing(l, x, z, lp.yaw); l.busy = false; }
    else if (l.alive) {
      const home = lp.home?.parent ? lp.home : this.scene;      // (its block may have streamed out meanwhile)
      home.add(m);
      const gy = W.groundHeightAt(x, z);
      m.position.set(x, gy, z);
      m.rotation.set(0, lp.yaw, 0);
      l.x = x; l.z = z; l.baseY = gy; l.busy = false;
      down = true;
    }
    if (!down) m.parent?.remove(m);
    if (!quiet) { if (down) this.dustRing(x, z, FXC.dust, FXC.dustDeep, 6, 3, 1.2); else this.poof(x, lp.pos.y + 0.8, z, GREEN, GREEN_DEEP, 8); }
    if (down && !quiet && !l.dress) l.wobble = 0.3;
    lp.dispose();
  },

  resetLiving(quiet = false) { for (const lp of [...(this.living || [])]) this.sleepProp(lp, quiet); },

  wakeFx(lp) {
    const x = lp.pos.x, y = lp.pos.y, z = lp.pos.z, h = Math.min(lp.F.h, 2.6);
    this.sfxAt('wake', x, z, true);
    // light round its feet, not over it: the thing to watch is the limbs coming out
    this.energy.embers(x, y + 0.2, z, { count: 10, color: 0xc8ff9a, speed: 2.5, life: 1.0, size: 0.12, lift: 4, up: 3, spread: 0.8 });
    this.fx.ring(x, z, { color: GREEN, maxR: 1.6 + lp.K.r, dur: 0.5, y: y + 0.12 });
    this.dustRing(x, z, FXC.dust, FXC.dustDeep, 6, 3, 1.1);
    this.later(0.6, () => { if (lp.awake && lp.root.parent) this.bam(lp.pos.x, lp.pos.y + h + 1.1, lp.pos.z, 'wake', 0.8); });
  },

  // what could get up within r of (x, z), nearest first
  wakeable(x, z, r) {
    return this.world.wakeablesNear({ x, z }, r).filter(({ l }) => !l.burning && LIVING[l.type] && (!l.dress || !l.chunk.gone));
  },

  // ---------------- the power button: one sidekick ----------------
  power_animation(P, ch) {
    const x = ch.pos.x, z = ch.pos.z;
    const near = this.wakeable(x, z, WAKE_R)[0];
    if (!near) return 'NOTHING NEARBY TO WAKE';
    for (const o of this.living) if (o.mode === 'guard') o.until = Math.min(o.until, this.time);     // one at a time
    const lp = this.wakeProp(near.l, { dur: 11, mode: 'guard' });
    const tx = lp.pos.x, ty = lp.pos.y + Math.min(lp.F.h * 0.5, 1.2), tz = lp.pos.z, oy = ch.feetY + 1.4;
    this.energy.bolt(x, oy, z, tx, ty, tz, { color: GREEN, width: 0.26, dur: 0.35, jag: 0.25 });
    this.energy.bolt(x, oy, z, tx, ty, tz, { color: 0xffffff, width: 0.1, dur: 0.25, jag: 0.4 });
    ch.yaw = Math.atan2(tx - x, tz - z);
    return true;
  },

  // ---------------- the finisher: the whole street ----------------
  super_animation(P, ch, t) {
    const x = ch.pos.x, z = ch.pos.z, e = this.energy, gy = this.world.groundHeightAt(x, z);
    // everything in reach (nearest first, up to what the device can draw running about)
    const found = this.wakeable(x, z, PARTY_R).slice(0, this.atmos.lite ? 9 : 16);
    if (!found.length) return 'NOTHING NEARBY TO WAKE';
    ch.cast('animation', true);
    P.super = { id: 'animation', t: 0, dur: 1.15, plant: true };
    P.invulnUntil = Math.max(P.invulnUntil, t + 1.2);
    for (const { l, d } of found) this.wakeProp(l, { dur: 11, mode: 'mob', delay: 0.1 + d / 34 });
    SFX.worldshift();
    e.dome(x, gy, z, { color: GREEN, radius: PARTY_R, dur: 0.7, hdr: 1.2 });
    e.halo(x, ch.feetY + 1.5, z, { color: 0xd8ffb0, size: 8, dur: 0.5, hdr: 1.8 });
    e.impactLines(0.7, { color: 0xe4ffd0, ink: 0.3 });
    this.fx.ring(x, z, { color: GREEN, maxR: PARTY_R, dur: 0.7, burst: true });
    this.fx.ring(x, z, { color: 0xffffff, maxR: PARTY_R * 0.7, dur: 0.5 });
    this.atmos.flash(x, ch.feetY + 2, z, GREEN, 26, 0.8, 24);
    this.atmos.impactFrame(GREEN);
    this.fx.addShake(0.4);
    this.superCrane(1.1, 12, 0.75);
    return true;
  },
  tick_animation(S, P, ch) {
    if (S.t < S.dur) return false;
    ch.stopCast();
    return true;
  },

  // ---------------- every frame ----------------
  updateLiving(dt) {
    if (!this.living.length) return;
    const P = this.player?.ch, t = this.time;
    for (const lp of [...this.living]) {
      if (t < lp.wakeAt) continue;
      if (!lp.started) { lp.started = true; this.wakeFx(lp); }
      lp.adopt();
      if (lp.awake && (t >= lp.until || !P || !P.alive)) { lp.awake = false; lp.speed = 0; lp.grab = 0; if (lp.held) { lp.held.pinUntil = 0; lp.held = null; } }
      if (!lp.awake) {
        lp.speed = 0;
        lp.pose(dt, t);
        if (lp.k <= 0) this.sleepProp(lp);
        continue;
      }
      if (lp.k > 0.85) this.livingThink(lp, P, dt);
      lp.pose(dt, t);
      // sneakers slap the pavement
      if (lp.speed > 4 && Math.sin(lp.ph) * Math.sin(lp.ph - dt * (4.5 + lp.speed * 1.15)) < 0 && Math.random() < 0.6) {
        this.fx.emit(lp.pos.x, lp.pos.y + 0.1, lp.pos.z, { count: 1, shape: 'puff', color: FXC.dust, color2: FXC.dustDeep, speed: 1.2, life: 0.35, size: 1.1, gravity: 0, drag: 3 });
      }
    }
  },

  // run at (x, z), stopping `stop` short of it. Returns the distance left.
  livingMove(lp, x, z, stop, dt, top = lp.K.speed) {
    const dx = x - lp.pos.x, dz = z - lp.pos.z, d = Math.hypot(dx, dz);
    if (d > stop) {
      const sp = Math.min(top, 2.5 + (d - stop) * 4.5) * (lp.attacking || lp.reeling || lp.guard ? 0.2 : 1);
      lp.speed = sp;
      lp.pos.x += (dx / d) * sp * dt; lp.pos.z += (dz / d) * sp * dt;
      this.world.resolve(lp.pos, lp.K.r, 0);
      lp.pos.y = this.world.groundHeightAt(lp.pos.x, lp.pos.z);
    } else lp.speed = 0;
    if (d > 0.3) lp.yaw += wrap(Math.atan2(dx, dz) - lp.yaw) * Math.min(1, dt * 11);
    return d;
  },

  livingThink(lp, P, dt) {
    const t = this.time, K = lp.K, guard = lp.mode === 'guard';
    lp.cd -= dt; lp.repath -= dt;
    lp.grab += ((lp.held ? 1 : 0) - lp.grab) * Math.min(1, dt * 10);

    // a blow coming in: it gets its arms up in time, or it doesn't
    lp.guard = !!lp.hitAt && lp.blocks && !lp.attacking && t > lp.hitAt - 0.3;
    if (lp.hitAt && t >= lp.hitAt) {
      const from = lp.hitBy?.ch, up = lp.F.h * 0.6 + 0.4;
      const held = lp.guard;
      lp.hitAt = 0;
      if (held && from) {
        // taken on the forearms, and the one who threw it is left open
        const nx = from.pos.x - lp.pos.x, nz = from.pos.z - lp.pos.z, n = Math.hypot(nx, nz) || 1;
        this.guardFx(lp.pos.x + (nx / n) * (K.r + 0.3), lp.pos.y + Math.min(up, 1.6), lp.pos.z + (nz / n) * (K.r + 0.3), 'block', GREEN, false);
        lp.pos.x -= (nx / n) * 0.15; lp.pos.z -= (nz / n) * 0.15;
        lp.cd = Math.min(lp.cd, 0.12);                            // and straight back at them
      } else {
        lp.hp--;
        this.hitFx(lp.pos.x, lp.pos.y + up, lp.pos.z, 0.7);
        this.sfxAt('slam', lp.pos.x, lp.pos.z, true);
        // the big ones swing through it; the rest are knocked out of what they were doing
        if (lp.attacking && K.hp > 3) lp.flinch = 1; else { lp.reel(); lp.strikes.length = 0; lp.cd = Math.max(lp.cd, 0.45); }
        if (lp.held) { lp.held.pinUntil = 0; lp.held = null; lp.cd = 1.0; }
        if (lp.hp <= 0) { lp.until = t; return; }
      }
    }

    // who to go for
    const b0 = lp.target;
    if (lp.repath <= 0 || !b0 || !b0.ch.alive || b0.held || this.isAlly(b0)) {
      lp.repath = 0.45;
      const reach = guard ? 9.5 : 14;
      let best = null, bs = 1e9;
      for (const b of this.bots) {
        if (!b.ch.alive || b.held || this.isAlly(b) || b.ch.altitude > 2.5) continue;
        const dP = Math.hypot(b.ch.pos.x - P.pos.x, b.ch.pos.z - P.pos.z);
        if (dP > reach) continue;
        // the mob spreads out over everyone; the sidekick goes for whoever is after you
        let s = guard ? dP + ((b.target === 'player' || b.hunter) ? -6 : 0) + (b === b0 ? -2 : 0)
          : Math.hypot(b.ch.pos.x - lp.pos.x, b.ch.pos.z - lp.pos.z) + (b.mobbed || 0) * 2.6 + (b === b0 ? -1.5 : 0);
        if (s < bs) { bs = s; best = b; }
      }
      if (lp.held && lp.held !== best) { lp.held.pinUntil = 0; lp.held = null; }
      lp.target = best;
    }
    const b = lp.target;
    if (!b) {
      // nobody about: keep station round the hero
      lp.held = null; lp.stance = false;
      const a = lp.slot + t * 0.3;
      this.livingMove(lp, P.pos.x + Math.sin(a) * lp.slotR, P.pos.z + Math.cos(a) * lp.slotR, 0.6, dt, 13);
      return;
    }
    b.mobbed = (b.mobbed || 0) + 1;
    const reach = K.r + 0.75 + 0.5 * b.ch.curScale;
    const d = this.livingMove(lp, b.ch.pos.x, b.ch.pos.z, reach * 0.82, dt);
    const armored = b.hunter && this.director.phase === 'strike';
    lp.stance = d < reach + 2.2;

    // it swings back: they're fighting it, not standing there (mostly in the beat between its moves)
    if (d < reach + 0.9 && lp.held !== b && !lp.hitAt && !this.stop && b.attackCd <= 0 && !b.ch.attacking && !b.ch.frozen && !(b.dazeUntil > t) && Math.random() < dt * (lp.attacking ? 0.6 : 6)) {
      const mv = b.ch.startAttack();
      b.attackCd = mv.duration + rand(0.4, 0.9);
      b.ch.yaw = Math.atan2(lp.pos.x - b.ch.pos.x, lp.pos.z - b.ch.pos.z);
      lp.hitAt = t + mv.hits[0]; lp.hitBy = b;
      lp.blocks = Math.random() < 0.5;
    }
    // its own blows land when the move does
    while (lp.strikes.length && t >= lp.strikes[0].at) this.livingStrike(lp, lp.strikes.shift(), reach, armored);
    const ready = d < reach + 0.25 && lp.cd <= 0 && !lp.act && !lp.hitAt && !lp.held;   // (with a blow on its way it sees to that first)

    if (guard) {
      // the sidekick: a blow or two, then arms round them. Held, they can't swing and every blow
      // of yours is a counter; they shake it off after a few seconds (sooner, if they're one of
      // the ones ending the round)
      if (ready && lp.jabs < 1) { lp.jabs++; this.livingSwing(lp, b, 0.35, 0.05); }
      else if (ready) {
        lp.jabs = 0;
        lp.held = b; lp.heldAt = t; lp.slapAt = t + 0.5;
        this.bam(b.ch.pos.x, b.ch.feetY + 2.2, b.ch.pos.z, 'hit', 0.8);
        this.sfxAt('punch', lp.pos.x, lp.pos.z, true);
        b.ch.hitReaction(!armored);
      }
      if (lp.held === b) {
        if (d > reach + 1.6 || t - lp.heldAt > (armored ? 1.4 : 3.6)) {
          lp.held = null; b.pinUntil = 0; lp.cd = 1.3; lp.flinch = 0.7;      // shoved off
        } else {
          b.pinUntil = t + 0.2;
          b.openUntil = Math.max(b.openUntil || 0, t + 0.25);
          b.guardUntil = 0;
          b.attackCd = Math.max(b.attackCd, 0.3);
          for (let i = this.pendingHits.length - 1; i >= 0; i--) if (this.pendingHits[i].bot === b) this.pendingHits.splice(i, 1)[0].cancelled = true;
          if (t >= lp.slapAt) {
            lp.slapAt = t + 0.9;
            lp.butt = 1;                                                     // hands full: it uses its head
            if (b.hp > 14) b.hp -= 10;                                       // it softens them up; the finish is yours
            b.ch.hitReaction(!armored);
            this.hitFx(b.ch.pos.x, b.ch.feetY + 1.4, b.ch.pos.z, 0.6);
          }
        }
      }
      return;
    }

    // the mob: swarmed enemies can't walk away, and swing back
    if (d < 4.5) b.pinUntil = Math.max(b.pinUntil || 0, t + 0.25);
    if (ready) this.livingSwing(lp, b, 1.4, rand(0.12, 0.34));   // (it spends part of the fight on the defence)
  },

  // throw one of its moves at b. k scales what it does; rest: the beat after it.
  // A long move hits for more (and one with several blows shares it out), so
  // every repertoire comes to about the same over a fight.
  livingSwing(lp, b, k, rest) {
    const m = lp.attack(), t = this.time;
    lp.cd = m.dur + rest;
    const dmg = (lp.K.hit * k * Math.max(0.9, (m.dur + 0.23) / 0.83)) / m.hits.length;
    lp.strikes = m.hits.map((h) => ({ at: t + h, dmg, b }));
  },

  livingStrike(lp, h, reach, armored) {
    const v = h.b, guard = lp.mode === 'guard';
    if (!v || !v.ch.alive || v.held || Math.hypot(v.ch.pos.x - lp.pos.x, v.ch.pos.z - lp.pos.z) > reach + 1.1) return;
    const nx = v.ch.pos.x - lp.pos.x, nz = v.ch.pos.z - lp.pos.z, n = Math.hypot(nx, nz) || 1;
    const bx = v.ch.pos.x, by = v.ch.feetY + 1.4, bz = v.ch.pos.z;
    v.hp = guard ? Math.min(v.hp, Math.max(12, v.hp - h.dmg)) : v.hp - h.dmg;           // (the sidekick leaves the finish to you)
    v.ch.hitReaction(!armored);
    if (!armored) {
      for (let i = this.pendingHits.length - 1; i >= 0; i--) if (this.pendingHits[i].bot === v) this.pendingHits.splice(i, 1)[0].cancelled = true;
      for (const q of this.living) if (q.hitBy === v && q.hitAt - this.time > 0.2) q.hitAt = 0;   // beat them to it
    }
    this.knock(v, nx / n, nz / n, guard ? 1.5 : 3.5 + h.dmg * 0.05);
    this.hitFx(bx, by, bz, h.dmg > 50 ? 1.3 : 0.9, true);
    this.sfxAt('punch', bx, bz, true);
    if (v.hp <= 0) this.killBot(v, { byPlayer: true });
    else this.bam(bx, by + 0.1, bz, 'hit', 0.8);
  },
};
