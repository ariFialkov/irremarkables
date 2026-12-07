// The only place the game talks to the Rollerz platform.
//
// Every round's money is decided on the Rollerz backend through the SDK's
// Single Shot engine ("single shot" betting: one stake in, one payout out):
//
//   connect()  sdk.init (SINGLE_SHOT) -> sdk.openGame -> preset -> stakes
//   play(stake)   sdk.play(stake) -> the round's payout (totalWinAmount)
//   showWin(won)  ragency.updateWin: what the HUD shows, as it climbs
//   finish(...)   ragency.reportResult -> sdk.log.score -> sdk.collect
//
// The game never computes a payout, a balance or a stake list itself: it
// plays the round out on screen until the total shown reaches the payout
// the server returned (see Director in rtp.js), and the server pays it at
// collect. Ragency checks that what the player saw matches that payout.
//
// The SDK and Ragency are loaded by <script> tags in index.html, from the
// environment in VITE_ROLLERZ_URL (testing while we build; see README).
import { formatAmount, createDevPanel } from '@rollerz/framework';
import { CONFIG } from './config.js';

// the session is over: every later call fails too (API reference, Errors)
const SESSION_END = new Set(['SESSION_EXPIRED', 'PLAYER_UNAUTHORIZED', 'SERVER_UNAUTHORIZED', 'LAUNCH_CREDENTIAL_MISSING']);
// the round may or may not have gone through: never resend, reload instead
const UNKNOWN_OUTCOME = new Set(['RECOVER_REQUIRED', 'CLIENT_TIMEOUT']);

// An unfinished round, remembered so a reload can still pay it out.
const OPEN_ROUND_KEY = 'irr_open_round';

// Test outcomes and verbose logs: a local dev build, or "#dev" in the URL.
// The server only honours test outcomes on demo launches of the testing
// environment; production refuses them however the page is opened.
const DEV = import.meta.env.DEV || (typeof location !== 'undefined' && /[#?&]dev\b/.test(location.search + location.hash));

// A failure the UI can explain. kind:
//   'retry'  try the same thing again (a button)
//   'reload' the page must reload (unknown outcome, stuck session)
//   'lobby'  the session is over: back to the platform's lobby
//   'stop'   nothing to do (blocked territory, game open elsewhere)
export class PlatformError extends Error {
  constructor(message, { kind = 'retry', code = null, lobbyUrl = null, exitTarget = null, cause = null } = {}) {
    super(message);
    this.name = 'PlatformError';
    this.kind = kind; this.code = code; this.lobbyUrl = lobbyUrl; this.exitTarget = exitTarget; this.cause = cause;
  }
}

function explain(err, what) {
  if (err instanceof PlatformError) return err;
  const code = err?.code || null;
  const msg = err?.message || 'Something went wrong.';
  const opts = { code, cause: err, lobbyUrl: err?.lobbyUrl || null, exitTarget: err?.exitTarget || null };
  if (SESSION_END.has(code)) return new PlatformError('Your session has ended.', { ...opts, kind: 'lobby' });
  if (code === 'BLOCKED_TERRITORY') return new PlatformError(msg, { ...opts, kind: 'stop' });
  if (code === 'LAUNCH_KEY_IN_USE') return new PlatformError('The game is already open in another window. Keep playing there.', { ...opts, kind: 'stop' });
  if (code === 'ENGINE_NOT_AVAILABLE') return new PlatformError('This game is not available on this server right now.', { ...opts, kind: 'stop' });
  // the outcome is unknown: a play is never resent (a collect is safe to
  // retry after a timeout, but not when the server asks for a recovery)
  if (code === 'RECOVER_REQUIRED' || (UNKNOWN_OUTCOME.has(code) && what !== 'collect')) {
    return new PlatformError('The connection dropped mid-request. Reload the game to carry on safely.', { ...opts, kind: 'reload' });
  }
  if (code === 'PLAY_IN_PROGRESS') return new PlatformError('Still working on your last request. Try again in a moment.', { ...opts, kind: 'retry' });
  if (code === 'BRIDGE_READY_TIMEOUT' || code === 'BRIDGE_NOT_READY' || code === 'OPEN_TIMEOUT') {
    return new PlatformError('Could not reach the game server.', { ...opts, kind: 'retry' });
  }
  // a plain Error (not RollerzApiError) is a mistake in our own call, such
  // as a bad amount or call order: never retry it blindly
  if (err?.name !== 'RollerzApiError') return new PlatformError(msg, { ...opts, kind: 'reload' });
  return new PlatformError(msg, { ...opts, kind: 'retry' });
}

function remember(round) {
  try { localStorage.setItem(OPEN_ROUND_KEY, JSON.stringify(round)); } catch { /* private mode: no recovery */ }
}
function remembered() {
  try { return JSON.parse(localStorage.getItem(OPEN_ROUND_KEY) || 'null'); } catch { return null; }
}
function forget() {
  try { localStorage.removeItem(OPEN_ROUND_KEY); } catch { /* ignore */ }
}

export class Platform {
  constructor() {
    this.sdk = typeof window !== 'undefined' ? window.RollerzSDK : null;
    this.ragency = typeof window !== 'undefined' ? window.ragency || null : null;
    this.initialized = false;
    this.session = null;
    this.currency = null;
    this.balance = 0;
    this.amounts = [];
    this.defaultAmount = 0;
    this.round = null;        // { id, stake, payout, multiple, band, shown, reported, index }
    this.roundIndex = 0;
    this.devPanel = null;
    this.mode = null;         // 'demo' | 'real'
    this.ready = false;       // connect() has finished: session, preset, stakes
  }

  // fully connected: open session, any old round settled, preset and stakes set
  get connected() { return this.ready; }

  // Format an amount in minor units the way the session says (prefix,
  // decimals, grouping). Before a session there is nothing to show.
  format(amount) {
    if (!this.currency) return '—';
    return formatAmount(Math.round(amount), this.currency);
  }

  log(level, event, data) {
    try { this.sdk?.log(level, event, data); } catch { /* telemetry never breaks the game */ }
  }

  // Start the SDK and open a session. Safe to call again after a 'retry'
  // failure (the SDK lets init run again after a bridge timeout).
  async connect({ onMute = null, onClose = null } = {}) {
    const sdk = this.sdk;
    if (!sdk) {
      throw new PlatformError('Could not load the game server. Check your connection and reload.', { kind: 'reload', code: 'SDK_MISSING' });
    }
    try {
      if (!this.initialized) {
        await sdk.init({
          engineId: sdk.Engines.SINGLE_SHOT,
          enableLogging: DEV,
          platformEvents: {
            MUTE_CHANGED: (msg) => onMute?.(!!msg?.payload?.muted),
            // the SDK closes the session itself; we only stop the game
            GAME_CLOSE_REQUESTED: () => onClose?.(),
          },
        });
        this.initialized = true;
        this.ragency?.setLogging(DEV);
      }
      let session;
      try { session = await sdk.openGame(); } catch (e) {
        if (e?.code !== 'OPEN_TIMEOUT') throw e;
        session = await sdk.openGame();   // the docs: call openGame() again
      }
      this.session = session;
      this.mode = session.mode;
      this.currency = session.currency;
      this.balance = session.balance;

      // an unfinished round from a previous page load is paid out first
      const recovered = await this.recover();

      // the payout ladder rounds are drawn from (falls back to the default
      // preset if this server does not publish ours)
      const want = CONFIG.ROLLERZ.PRESET;
      if (want && session.presets?.[want] && session.preset !== want) await sdk.setPreset(want);

      this.amounts = sdk.getPlayAmounts().slice().sort((a, b) => a - b);
      const info = session.choices?.find((c) => c.choice === (sdk.getDefaultChoice() ?? session.defaultChoice));
      this.defaultAmount = this.amounts.includes(info?.defaultPlayAmount) ? info.defaultPlayAmount : this.amounts[0];

      if (DEV) await this.setupDevPanel();
      this.ready = true;
      return { recovered };
    } catch (err) {
      const e = explain(err, 'connect');
      this.log('error', 'platform_connect_failed', { code: e.code, message: e.message });
      throw e;
    }
  }

  async setupDevPanel() {
    try {
      const { cheats } = await this.sdk.getCheats();
      this.devPanel = createDevPanel({ cheats, position: 'bottom-left' });
    } catch {
      this.devPanel = null;   // no test outcomes on this server
    }
  }

  // Collect a round a previous page load left open (closed tab, crash).
  // Returns { paid } when one was paid out, else null.
  async recover() {
    const open = remembered();
    if (!open?.id) return null;
    try {
      const c = await this.sdk.collect(open.id);
      this.balance = c.balance;
      forget();
      const paid = c.result?.totalWinAmount ?? open.payout ?? 0;
      this.log('info', 'round_recovered', { round_id: open.id, win_amount: paid });
      return { paid };
    } catch (err) {
      // a session-ending error is real; anything else means the round is
      // gone or was already settled: stop trying it
      if (SESSION_END.has(err?.code)) throw err;
      forget();
      this.log('warn', 'round_recover_failed', { round_id: open.id, code: err?.code || null });
      return null;
    }
  }

  canAfford(amount) { return amount <= this.balance; }

  // Play one Single Shot round for `stake` (one of this.amounts). Resolves
  // with the round, whose payout the game must land on.
  async play(stake) {
    if (!this.connected) throw new PlatformError('Not connected to the game server yet.', { kind: 'retry' });
    if (this.round) throw new PlatformError('Finish the current round first.', { kind: 'retry' });
    if (!this.amounts.includes(stake)) throw new PlatformError('That stake is not available.', { kind: 'retry' });
    if (!this.canAfford(stake)) throw new PlatformError('Not enough balance for that stake.', { kind: 'retry' });
    const opts = {};
    const cheat = this.devPanel?.getCheat(this.sdk.getDefaultChoice() ?? 'shot');
    if (cheat) opts.cheat = cheat;
    let res;
    try {
      res = await this.sdk.play(stake, opts);
    } catch (err) {
      if (err?.code === 'ROUND_OPEN') {
        // a round we can still settle is in the way: pay it out, then retry once
        const rec = await this.recover().catch((e) => { throw explain(e, 'play'); });
        if (rec) {
          try { res = await this.sdk.play(stake, opts); } catch (e2) { throw explain(e2, 'play'); }
        } else {
          throw new PlatformError('A previous round is still open. Reload the game to settle it.', { kind: 'reload', code: 'ROUND_OPEN' });
        }
      } else {
        const e = explain(err, 'play');
        this.log('error', 'play_failed', { code: e.code, message: e.message, play_amount: stake });
        throw e;
      }
    }
    const payout = res.totalWinAmount;
    if (!(typeof res.roundId === 'string' && Number.isInteger(payout) && payout >= 0 && Number.isInteger(res.playAmount))) {
      // never play out a result we can't trust; the round is still settled by collect
      this.log('error', 'play_result_invalid', { round_id: String(res?.roundId || '') });
      try { if (res?.roundId) await this.sdk.collect(res.roundId); } catch { /* reload will recover */ }
      throw new PlatformError('The game server sent an unexpected result. Reload the game.', { kind: 'reload' });
    }
    this.balance = res.balance;
    this.round = {
      id: res.roundId, stake: res.playAmount, payout,
      multiple: res.data?.multiple ?? payout / res.playAmount, band: res.data?.band ?? null,
      shown: 0, reported: false, index: ++this.roundIndex,
    };
    remember({ id: res.roundId, payout });
    this.ragency?.updateWin({ roundId: res.roundId, winAmount: 0, multiplier: 0 });
    return this.round;
  }

  // Tell Ragency what the HUD shows (the money total and its multiple of
  // the stake), every time it changes. Values come from the game's own
  // state, never copied from the result.
  showWin(winAmount) {
    const r = this.round;
    if (!r || r.reported) return;
    const w = Math.max(0, Math.floor(winAmount));
    if (w === r.shown) return;
    r.shown = w;
    this.ragency?.updateWin({ roundId: r.id, winAmount: w, multiplier: w / r.stake });
  }

  // The round has been played out on screen: report it, then collect (the
  // server pays the payout). Throws a PlatformError if collect fails; call
  // finish() again to retry, which is safe.
  async finish({ score = 0 } = {}) {
    const r = this.round;
    if (!r) return null;
    if (!r.reported) {
      r.reported = true;
      const report = this.ragency?.reportResult({ roundId: r.id, winAmount: r.shown, multiplier: r.shown / r.stake });
      if (report && !report.ok) this.log('warn', 'ragency_mismatch', { round_id: r.id, shown: r.shown, payout: r.payout });
      // one score per round, from the one place a round ends
      try { this.sdk.log.score({ score, playAmount: r.stake, winAmount: r.shown, roundId: r.id, roundIndex: r.index }); } catch { /* ignore */ }
    }
    let c;
    try {
      c = await this.sdk.collect(r.id);
    } catch (err) {
      const e = explain(err, 'collect');
      this.log('error', 'collect_failed', { code: e.code, message: e.message, round_id: r.id });
      throw e;
    }
    this.balance = c.balance;
    const paid = c.result?.totalWinAmount ?? r.payout;
    this.round = null;
    forget();
    this.ragency?.updateWin({ winAmount: 0 });   // reset the shown win between rounds
    this.log('info', 'round_collected', { round_id: r.id, win_amount: paid });
    return { paid, balance: this.balance };
  }

  // Send the player back to the platform (session over).
  exitToLobby(err) {
    const url = err?.lobbyUrl || this.sdk?.getSessionContext?.()?.lobbyUrl;
    const target = err?.exitTarget || this.sdk?.getSessionContext?.()?.exitTarget;
    if (url) window.open(url, target === 'parent' ? '_parent' : '_self');
    else window.location.reload();
  }
}
