import { phases } from './rules.mjs';
import { icon, timeText } from './ui.mjs';
import { countdownBeat } from './motion.mjs';
import { COUNTDOWN_MS, MatchSounds } from './match-sounds.mjs';

export class MatchClock {
  #sound;
  #change;
  #sounds = new MatchSounds();
  #soundRequest = 0;

  constructor(onChange, sound) {
    this.#change = onChange;
    this.#sound = sound;
    this.reset('engage', 'alliance', false);
    this.interval = setInterval(() => this.tick(), 100);
  }

  reset(game = this.game, mode = this.mode, notify = true) {
    this.#sounds.cancel();
    this.#soundRequest++;
    this.run = Symbol('match clock run');
    this.game = game;
    this.mode = mode;
    this.phases = phases(game, mode);
    this.phase = 0;
    this.status = 'ready';
    this.remaining = this.phases[0].seconds;
    this.pausedMs = 0;
    this.deadline = null;
    this.countdownUntil = null;
    if (notify) this.#change(true);
  }

  setSound(sound) {
    this.#sound = sound;
    this.#syncAudio();
  }

  get finalPhase() {
    return this.phase + 1 === this.phases.length;
  }

  get elapsedSeconds() {
    const earlier = this.phases.slice(0, this.phase).reduce((sum, phase) => sum + phase.seconds, 0);
    const current = this.phases[this.phase].seconds;
    const left = this.status === 'running' ? Math.ceil((this.deadline - Date.now()) / 1000) : this.remaining;
    return earlier + current - Math.max(0, Math.min(current, left));
  }

  async playAwards() {
    const request = ++this.#soundRequest;
    if (!this.#sound || !await this.#sounds.unlock() || request !== this.#soundRequest) return;
    this.#sounds.cancel();
    this.#sounds.awards();
  }

  async #syncAudio() {
    const request = ++this.#soundRequest;
    this.#sounds.cancel();
    if (!this.#sound || !await this.#sounds.unlock() || request !== this.#soundRequest) return;
    if (this.status === 'countdown') {
      this.#sounds.start(this.countdownUntil);
      this.#sounds.finish(this.countdownUntil + this.remaining * 1000, this.finalPhase);
    } else if (this.status === 'running') {
      this.#sounds.finish(this.deadline, this.finalPhase);
    }
  }

  countdownLeft() {
    return this.countdownUntil ? Math.max(0, this.countdownUntil - Date.now()) : 0;
  }

  toggle() {
    if (this.status === 'countdown') {
      this.countdownUntil = null;
      this.status = this.phase === 0 ? 'ready' : 'break';
    } else if (this.status === 'running') {
      const left = this.deadline - Date.now();
      if (left <= 0) {
        this.tick();
        return;
      }
      this.pausedMs = left;
      this.remaining = Math.ceil(left / 1000);
      this.status = 'paused';
      this.deadline = null;
    } else if (this.status === 'paused') {
      this.status = 'running';
      this.deadline = Date.now() + this.pausedMs;
    } else {
      if (this.status === 'done') this.reset(this.game, this.mode, false);
      const until = Date.now() + COUNTDOWN_MS;
      this.status = 'countdown';
      this.countdownUntil = until;
    }
    this.#syncAudio();
    this.#change(true);
  }

  tick() {
    if (this.status === 'countdown') {
      if (this.countdownLeft()) {
        this.#change(false);
        return;
      }
      this.deadline = this.countdownUntil + this.remaining * 1000;
      this.countdownUntil = null;
      this.status = 'running';
      this.#change(true);
    }
    if (this.status !== 'running') return;
    const left = Math.max(0, Math.ceil((this.deadline - Date.now()) / 1000));
    if (left === this.remaining) return;
    if (left) {
      this.remaining = left;
      this.#change(false);
      return;
    }
    this.deadline = null;
    if (this.phase + 1 < this.phases.length) {
      this.phase++;
      this.remaining = this.phases[this.phase].seconds;
      this.status = 'break';
    } else {
      this.remaining = 0;
      this.status = 'done';
    }
    this.#change(true);
  }

  phaseLabel() {
    const phase = this.phases[this.phase].label;
    if (this.status === 'countdown') return `${phase} · starting`;
    if (this.status === 'break') return 'Autonomous complete · drivers ready';
    if (this.status === 'done') return 'Match complete';
    if (this.status === 'paused') return `${phase} · paused`;
    if (this.status === 'ready') return this.phases.length > 1 || this.mode === 'coding' ? `${phase} · ready` : 'Ready to start';
    if (this.phases.length > 1 && this.phase === 1 && this.remaining <= 30) return 'Endgame';
    return phase === 'Match' ? 'Match in progress' : phase;
  }
}

export function countdownView(onCancel) {
  const dialog = document.querySelector('#countdown');
  const output = dialog.querySelector('output');
  const meter = dialog.querySelector('progress');
  const cancel = dialog.querySelector('button');
  cancel.hidden = !onCancel;
  if (onCancel) cancel.addEventListener('click', onCancel);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    onCancel?.();
  });
  return milliseconds => {
    const seconds = Math.ceil(milliseconds / 1000);
    if (seconds > 0) {
      const beat = !dialog.open || output.textContent !== String(seconds);
      if (beat) {
        output.textContent = seconds;
        dialog.dataset.beat = seconds;
      }
      meter.value = milliseconds;
      if (!dialog.open) dialog.showModal();
      if (beat) countdownBeat(output);
    } else if (dialog.open) dialog.close();
  };
}

export function refreshClock(root, clock) {
  const time = root.querySelector('[data-time]');
  if (!time) return;
  const phase = root.querySelector('[data-phase]');
  const formatted = timeText(clock.remaining);
  if (formatted !== time.textContent) time.textContent = formatted;
  const label = clock.phaseLabel();
  if (phase.textContent !== label) phase.textContent = label;
  const meter = root.querySelector('.timer-meter');
  if (meter) {
    const duration = clock.phases[clock.phase].seconds;
    if (meter.max !== duration) meter.max = duration;
    if (meter.value !== clock.remaining) meter.value = clock.remaining;
  }
  time.classList.toggle('running', clock.status === 'running');
  time.classList.toggle('expiring', clock.status === 'running' && clock.remaining <= 10);
  const main = root.querySelector('[data-timer-button]');
  if (main.dataset.status !== clock.status) {
    const labels = { ready: 'Start timer', countdown: 'Starting…', running: 'Pause timer', paused: 'Resume timer', break: 'Start drivers', done: 'Restart timer' };
    main.dataset.status = clock.status;
    main.disabled = clock.status === 'countdown';
    main.innerHTML = `${icon(clock.status === 'running' ? 'pause' : 'play')}${labels[clock.status]}`;
  }
}
