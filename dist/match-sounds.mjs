export const COUNTDOWN_MS = 3000;
const START_NOTES = [
  [0, 392, .13], [145, 523, .15], [1000, 349, .28], [2000, 494, .2],
  [3000, 659, .32], [3000, 988, .24],
];

export class MatchSounds {
  #audio;
  #voices = new Set();

  async unlock() {
    const Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!Audio) return false;
    try {
      this.#audio ??= new Audio();
      if (this.#audio.state !== 'running') await this.#audio.resume();
      return this.#audio.state === 'running';
    } catch {
      return false;
    }
  }

  cancel() {
    for (const voice of this.#voices) voice.stop();
    this.#voices.clear();
  }

  #tone(at, pitch, duration, shape = 'triangle', level = .105) {
    const audio = this.#audio;
    const offset = (at - Date.now()) / 1000;
    if (audio?.state !== 'running' || offset < -.12) return;
    const start = audio.currentTime + Math.max(0, offset);
    const voice = audio.createOscillator();
    const envelope = audio.createGain();
    voice.type = shape;
    voice.frequency.value = pitch;
    envelope.gain.setValueAtTime(.001, start);
    envelope.gain.linearRampToValueAtTime(level, start + .025);
    envelope.gain.setValueAtTime(level, start + duration * .64);
    envelope.gain.exponentialRampToValueAtTime(.001, start + duration);
    voice.connect(envelope).connect(audio.destination);
    this.#voices.add(voice);
    voice.onended = () => {
      this.#voices.delete(voice);
      voice.disconnect();
      envelope.disconnect();
    };
    voice.start(start);
    voice.stop(start + duration + .01);
  }

  start(until) {
    for (const [offset, pitch, duration] of START_NOTES) {
      this.#tone(until - COUNTDOWN_MS + offset, pitch, duration, 'triangle', pitch === 988 ? .045 : .115);
    }
  }

  finish(at, final) {
    const length = final ? .84 : .44;
    this.#tone(at, 146, length, 'square', .085);
    this.#tone(at, 162, length, 'triangle', .07);
    if (final) {
      this.#tone(at + 880, 330, .14, 'triangle', .075);
      this.#tone(at + 1000, 262, .24, 'triangle', .08);
    }
  }

  awards() {
    const at = Date.now();
    const notes = [392, 523, 659, 784, 1047];
    notes.forEach((pitch, index) => this.#tone(at + index * 135, pitch,
      index === notes.length - 1 ? .53 : .22, 'triangle', .11));
  }
}
