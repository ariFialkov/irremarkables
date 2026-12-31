// The heroes' fighting moves, for things that aren't heroes.
//
// A living prop (living.js) has four two-piece limbs and no skeleton, so it
// can't play a Mixamo clip. What it can do is point its limbs the same way.
// bakeMove() plays a clip once on a bare copy of the heroes' skeleton and
// writes down, frame by frame, which way each upper and lower limb points, how
// the trunk is turned, how far off the ground the feet are and how far the
// move travels. samplePose() reads that back at any time in the clip. Because
// only directions are kept, a hydrant and a garden shed can throw the same hook.
//
// Limb pieces hang down their own -Y from the joint (as living.js builds them).
import * as THREE from 'three';
import { ANIM } from './animlib.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const DOWN = V(0, -1, 0);
const M = 1.75 / 28.982;                 // clip units -> metres, on a hero-sized body
// order of the limbs in a pose: arms then legs, the -X side (the hero's right) first
const LIMBS = [
  ['mixamorigRightArm', 'mixamorigRightForeArm', 'mixamorigRightHand', null],
  ['mixamorigLeftArm', 'mixamorigLeftForeArm', 'mixamorigLeftHand', null],
  ['mixamorigRightUpLeg', 'mixamorigRightLeg', 'mixamorigRightFoot', 'mixamorigRightToeBase'],
  ['mixamorigLeftUpLeg', 'mixamorigLeftLeg', 'mixamorigLeftFoot', 'mixamorigLeftToeBase'],
];

let SK = null;
function skeleton() {
  if (SK) return SK;
  const bones = {};
  for (const [n, s] of Object.entries(ANIM.skeleton)) { const b = bones[n] = new THREE.Object3D(); b.name = n; b.position.fromArray(s.pos); b.quaternion.fromArray(s.quat); }
  for (const [n, s] of Object.entries(ANIM.skeleton)) if (s.parent && bones[s.parent]) bones[s.parent].add(bones[n]);
  const root = bones.mixamorigHips;
  root.updateMatrixWorld(true);
  const rest = (n) => bones[n].getWorldQuaternion(new THREE.Quaternion()).invert();
  SK = { bones, root, hips: rest('mixamorigHips'), chest: rest('mixamorigSpine2'), floor: null };
  return SK;
}

// a rotation taking -Y to dir and +Z as near to `fwd` as that allows (so a shoe points where the toes do)
const _x = V(), _y = V(), _z = V(), _m = new THREE.Matrix4();
function aim(dir, fwd, out) {
  _y.copy(dir).negate();
  _z.copy(fwd).addScaledVector(_y, -fwd.dot(_y));
  if (_z.lengthSq() < 1e-6) return out.setFromUnitVectors(DOWN, dir);
  _z.normalize(); _x.crossVectors(_y, _z);
  return out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}

const BAKED = new Map();
export function bakeMove(name) {
  let b = BAKED.get(name);
  if (b !== undefined) return b;
  const clip = ANIM.clips[name];
  if (!clip) { BAKED.set(name, null); return null; }
  const S = skeleton(), n = Math.round(clip.duration * ANIM.fps);
  const tracks = clip.tracks.map((t) => { const [bone, prop] = t.name.split('.'); return { o: S.bones[bone]?.[prop], f: t.createInterpolant() }; }).filter((t) => t.o);
  // 9 rotations a frame: the trunk, then upper and lower of each limb; plus lift and travel
  const q = new Float32Array(n * 36), lift = new Float32Array(n), go = new Float32Array(n * 2);
  const at = (o, v) => v.setFromMatrixPosition(o.matrixWorld);
  const a = V(), c = V(), d = V(), e = V(), up = V(), lo = V(), toe = V(), from = V(), Q = new THREE.Quaternion(), R = new THREE.Quaternion(), prev = new THREE.Quaternion();
  const put = (f, i) => {
    const k = (f * 9 + i) * 4;
    if (f) { prev.fromArray(q, k - 36); if (prev.dot(Q) < 0) Q.set(-Q.x, -Q.y, -Q.z, -Q.w); }   // the short way round, frame to frame
    Q.toArray(q, k);
  };
  const clear = (dir) => Math.max(0, Math.min(1, 0.6 - dir.y));
  const roll = (f, i, dir, want, k) => {
    if (!f) Q.copy(want);
    else {
      prev.fromArray(q, ((f - 1) * 9 + i) * 4);
      Q.setFromUnitVectors(from.copy(DOWN).applyQuaternion(prev), dir).multiply(prev).slerp(want, 0.3 * k);
    }
    put(f, i);
  };
  const low = () => Math.min(...LIMBS.slice(2).map((L) => Math.min(at(S.bones[L[2]], a).y, at(S.bones[L[3]], c).y + 1)));
  const pose = (f) => { for (const t of tracks) t.o.fromArray(t.f.evaluate(Math.min(clip.duration - 1e-3, f / ANIM.fps))); S.root.updateMatrixWorld(true); };
  if (S.floor === null) {
    // where the feet are when a hero is simply standing
    const id = ANIM.clips.idle_4;
    if (id) { for (const t of id.tracks) { const [bone, prop] = t.name.split('.'); S.bones[bone]?.[prop].fromArray(t.createInterpolant().evaluate(0)); } S.root.updateMatrixWorld(true); }
    S.floor = low();
  }
  const rx = ANIM.rootXZ[name];
  for (let f = 0; f < n; f++) {
    pose(f);
    S.bones.mixamorigHips.getWorldQuaternion(Q).multiply(S.hips);
    S.bones.mixamorigSpine2.getWorldQuaternion(R).multiply(S.chest);
    Q.slerp(R, 0.5); put(f, 0);
    LIMBS.forEach((L, i) => {
      at(S.bones[L[0]], a); at(S.bones[L[1]], c); at(S.bones[L[2]], d);
      up.copy(c).sub(a).normalize(); lo.copy(d).sub(c).normalize();
      // a limb that swings overhead has no one right way to be rolled about its
      // own length, and picking one afresh each frame makes it whip round. So it
      // carries its roll along with it, easing back to the natural one when
      // that's clear: hanging free for a plain piece, toes forward for a shin.
      roll(f, 1 + i * 2, up, R.setFromUnitVectors(DOWN, up), clear(up));
      if (L[3]) { toe.copy(at(S.bones[L[3]], e)).sub(d).normalize(); const along = toe.dot(lo); roll(f, 2 + i * 2, lo, aim(lo, toe, R), 1 - along * along); }
      else roll(f, 2 + i * 2, lo, R.setFromUnitVectors(DOWN, lo), clear(lo));
    });
    lift[f] = Math.max(0, low() - S.floor) * M;
    const j = Math.min(f, rx.length / 2 - 1) * 2;
    go[f * 2] = (rx[j] - rx[0]) * M; go[f * 2 + 1] = (rx[j + 1] - rx[1]) * M;
  }
  b = { name, n, q, lift, go, impacts: ANIM.impacts[name] || [], dur: clip.duration };
  BAKED.set(name, b);
  return b;
}

// a pose is { q: 9 quaternions, lift, x, z }
export const newPose = () => ({ q: Array.from({ length: 9 }, () => new THREE.Quaternion()), lift: 0, x: 0, z: 0 });
const _q = new THREE.Quaternion();
export function samplePose(b, t, out) {
  const f = Math.max(0, Math.min(b.n - 1.001, t * ANIM.fps)), i = Math.floor(f), k = f - i, j = Math.min(b.n - 1, i + 1);
  for (let p = 0; p < 9; p++) out.q[p].fromArray(b.q, (i * 9 + p) * 4).slerp(_q.fromArray(b.q, (j * 9 + p) * 4), k);
  out.lift = b.lift[i] + (b.lift[j] - b.lift[i]) * k;
  out.x = b.go[i * 2] + (b.go[j * 2] - b.go[i * 2]) * k;
  out.z = b.go[i * 2 + 1] + (b.go[j * 2 + 1] - b.go[i * 2 + 1]) * k;
  return out;
}
// ease one pose toward another
export function mixPose(a, b, k, out) {
  for (let p = 0; p < 9; p++) { _q.copy(a.q[p]).slerp(b.q[p], k); out.q[p].copy(_q); }
  out.lift = a.lift + (b.lift - a.lift) * k; out.x = a.x + (b.x - a.x) * k; out.z = a.z + (b.z - a.z) * k;
  return out;
}
// point a limb: which (0-3), upper and lower directions
export function setLimb(pose, i, up, lo) { pose.q[1 + i * 2].setFromUnitVectors(DOWN, up); pose.q[2 + i * 2].setFromUnitVectors(DOWN, lo); }
