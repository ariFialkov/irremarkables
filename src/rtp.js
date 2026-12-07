import { CONFIG } from './config.js';
import { rand } from './utils.js';

// The director plays out a round whose payout is already decided.
//
// The Rollerz backend fixes the payout when the round starts (Single Shot:
// sdk.play(stake) -> result.totalWinAmount). The director never draws one
// itself: it only steers how the player's on-screen total climbs to it, and
// ends the round there. This is the game's Ragency correction logic:
//   - back on track: kills and tokens are worth more while the player is
//     behind schedule and less while well ahead;
//   - idle force: past the round's pace a survival bonus ticks the total up,
//     so even a player who stops playing reaches the payout in time;
//   - the landing: the total is clamped to land exactly on the payout, then
//     a couple of ordinary-looking bots close in and end the run.
//
// Phases: playing -> stalk (total nearing the payout: hunters drift toward
// the player) -> strike (payout reached: the hunters attack) -> done.
//
// All amounts are in the platform's minor units (e.g. cents). The running
// total is kept fractional (a token can be worth 1.2 minor units) but what
// the game shows and reports is always the whole number `shown`.

export class Director {
  constructor() {
    this.bet = 0;            // stake of the current round
    this.targetWin = 0;      // the payout the server decided (whole minor units)
    this.total = 0;          // accrued winnings this round (fractional minor units)
    this.phase = 'idle';     // idle | playing | stalk | strike | done
    this.strikeDelay = 0;    // short beat between hitting the payout and the ambush
    this.elapsed = 0;
    this.pace = 1;
    this.idleBonus = false;  // the survival bonus has started ticking
  }

  // stake and targetWin come straight from the SDK result: playAmount and
  // totalWinAmount. Nothing about them is random or computed here.
  startRound(stake, targetWin) {
    if (!(Number.isInteger(stake) && stake > 0) || !(Number.isInteger(targetWin) && targetWin >= 0)) {
      throw new Error('director: stake and payout must be whole minor units');
    }
    this.bet = stake;
    this.targetWin = targetWin;
    this.total = 0;
    this.phase = 'playing';
    this.strikeDelay = rand(1.0, 2.5);
    this.elapsed = 0;
    this.idleBonus = false;
    // bigger payouts get a little longer to build up
    this.pace = CONFIG.PACE_BASE + CONFIG.PACE_PER_LOG * Math.log(1 + targetWin / stake);
  }

  get target() { return this.targetWin; }
  // what the HUD shows and Ragency is told: whole minor units, never above the payout
  get shown() { return this.total >= this.targetWin ? this.targetWin : Math.floor(this.total); }
  get mult() { return this.bet > 0 ? this.shown / this.bet : 0; }
  get live() { return this.phase === 'playing' || this.phase === 'stalk' || this.phase === 'strike'; }

  // where the total "should" be by now on this round's schedule
  get expected() { return this.targetWin * Math.min(1, this.elapsed / this.pace); }

  // Award a kill / token. base is the game's normal value for it; the
  // correction steers it toward the schedule. Returns how much the SHOWN
  // total went up (whole minor units), for the "+€0.12" popups.
  earn(base, kind = 'token') {
    if (!this.live || base <= 0) return 0;
    const behind = this.expected - this.total;
    let amount = base;
    if (behind > 0) amount += behind * (kind === 'kill' ? CONFIG.CATCHUP_KILL : CONFIG.CATCHUP_TOKEN);
    else if (-behind > this.targetWin * 0.15) amount *= CONFIG.AHEAD_DAMP;
    return this.addWinnings(amount);
  }

  // Add winnings, clamped so the total never overshoots the payout: the
  // last pickup or kill lands exactly on it.
  addWinnings(amount) {
    if (!this.live || !(amount > 0)) return 0;
    const before = this.shown;
    const room = this.targetWin - this.total;
    if (room <= 0) return 0;
    if (amount >= room) this.total = this.targetWin;   // exact landing, no float drift
    else this.total += amount;
    return this.shown - before;
  }

  get targetReached() { return this.total >= this.targetWin; }
  get stalkReached() { return this.total >= this.targetWin * CONFIG.STALK_FRACTION; }

  // Called each frame while live. Returns 'stalk' once when the hunters
  // should start closing in, 'strike' once when they should attack,
  // 'idle' once when the survival bonus starts, else null.
  update(dt) {
    if (!this.live) return null;
    this.elapsed += dt;
    let ev = null;

    // idle force: past the pace, tick the total up so it lands on the
    // payout by IDLE_FORCE_BY x pace however the player is doing
    const t0 = this.pace * CONFIG.IDLE_FORCE_AFTER, t1 = this.pace * CONFIG.IDLE_FORCE_BY;
    if (this.elapsed > t0 && !this.targetReached) {
      if (!this.idleBonus) { this.idleBonus = true; ev = 'idle'; }
      const left = Math.max(dt, t1 - this.elapsed);
      this.addWinnings(((this.targetWin - this.total) * dt) / left);
    }

    if (this.phase === 'playing' && this.stalkReached) {
      this.phase = 'stalk';
      return 'stalk';
    }
    // never ambush a hero who has only just landed, whatever the payout
    if ((this.phase === 'stalk' || this.phase === 'playing') && this.targetReached && this.elapsed >= CONFIG.STRIKE_MIN_TIME) {
      this.strikeDelay -= dt;
      if (this.strikeDelay <= 0) {
        this.phase = 'strike';
        return 'strike';
      }
    }
    return ev;
  }

  endRound() {
    this.phase = 'done';
    return this.shown;
  }
}
