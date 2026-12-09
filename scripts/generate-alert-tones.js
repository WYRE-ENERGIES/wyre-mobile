#!/usr/bin/env node
/**
 * Generates the notification tones in assets/sounds/ (16-bit mono WAV).
 *
 *   node scripts/generate-alert-tones.js
 *
 * - wyre_urgent.wav     ~4.5 s alternating two-tone alarm, loud, square-ish timbre
 * - wyre_attention.wav  ~1.6 s rising two-note chime, played twice
 *
 * Normal-priority alerts keep the phone's default notification sound.
 * After changing a tone, rename the file AND the Android channel id that uses it
 * (lib/notification-channels.ts): Android never updates the sound of an existing channel.
 */
const fs = require('fs');
const path = require('path');

const SAMPLE_RATE = 22050;
const OUT_DIR = path.join(__dirname, '..', 'assets', 'sounds');

function silence(seconds) {
  return new Float32Array(Math.round(seconds * SAMPLE_RATE));
}

/** Tone with short attack/release ramps so segments join without clicks. */
function tone(freq, seconds, { harmonics = [1], decay = 0, attack = 0.008, release = 0.02 } = {}) {
  const n = Math.round(seconds * SAMPLE_RATE);
  const out = new Float32Array(n);
  const norm = harmonics.reduce((sum, h, i) => sum + 1 / (i === 0 ? 1 : h), 0);
  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    let v = 0;
    harmonics.forEach((h, idx) => {
      v += Math.sin(2 * Math.PI * freq * h * t) / (idx === 0 ? 1 : h);
    });
    v /= norm;
    const env =
      Math.min(1, t / attack) *
      Math.min(1, (seconds - t) / release) *
      (decay > 0 ? Math.exp(-decay * t) : 1);
    out[i] = v * Math.max(0, env);
  }
  return out;
}

function concat(parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  parts.forEach((p) => {
    out.set(p, offset);
    offset += p.length;
  });
  return out;
}

function writeWav(file, samples, gain) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i] * gain));
    data.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
  const seconds = (samples.length / SAMPLE_RATE).toFixed(2);
  console.log(`${path.relative(process.cwd(), file)}  ${seconds}s  ${Math.round((44 + data.length) / 1024)} KB`);
}

// Urgent: high/low alarm (A5 / D6), odd harmonics for a piercing edge.
const ALARM = { harmonics: [1, 3, 5], attack: 0.004, release: 0.01 };
const urgentBurst = concat([
  tone(880, 0.16, ALARM),
  tone(1175, 0.16, ALARM),
  tone(880, 0.16, ALARM),
  tone(1175, 0.16, ALARM),
  tone(880, 0.16, ALARM),
  tone(1175, 0.16, ALARM),
  silence(0.18),
]);
const urgent = concat([urgentBurst, urgentBurst, urgentBurst, urgentBurst]);

// Attention: rising B5 → E6 chime with a bell-like decay, played twice.
const CHIME = { harmonics: [1, 2], attack: 0.006, release: 0.05 };
const chime = concat([
  tone(988, 0.2, { ...CHIME, decay: 4 }),
  tone(1319, 0.5, { ...CHIME, decay: 5 }),
  silence(0.1),
]);
const attention = concat([chime, chime]);

fs.mkdirSync(OUT_DIR, { recursive: true });
writeWav(path.join(OUT_DIR, 'wyre_urgent.wav'), urgent, 0.95);
writeWav(path.join(OUT_DIR, 'wyre_attention.wav'), attention, 0.85);
