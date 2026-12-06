/** 用 App 自己的分析代码跑这首歌，产出 music-map.json。 */
import { readFileSync, writeFileSync } from 'node:fs';
import { analyzeAsset, type AnalysisBuffer } from '../src/audio/analysis';
import { buildMusicMap } from '../src/audio/structure';
import { computeFlux, estimateTempo, toMono } from '../src/audio/tempo';

const raw = readFileSync('D:/Projects/Web/artmatic/scratch/pcm.f32');
const meta = JSON.parse(readFileSync('D:/Projects/Web/artmatic/scratch/pcm.f32.json', 'utf8'));
const f32 = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);

const buffer: AnalysisBuffer = {
  length: f32.length,
  numberOfChannels: 1,
  sampleRate: meta.sr,
  getChannelData: () => f32,
};

const t0 = Date.now();
const analysis = await analyzeAsset('probe', buffer);
console.log('features frames', analysis.features.frames, 'fps', analysis.features.fps, 'ms', Date.now() - t0);

const mono = toMono(buffer as unknown as AudioBuffer);
const tempo = await estimateTempo(buffer as unknown as AudioBuffer);
console.log('tempo', JSON.stringify(tempo));

const grid = { bpm: 113.04, offset: 0.02, beatsPerBar: 4 };
const map = buildMusicMap({
  features: analysis.features,
  chroma: analysis.features.chroma ?? null,
  grid: grid as never,
  timeOffset: 0,
  windowStart: 0,
  windowEnd: 176.54,
  minSectionBars: 4,
  assetId: 'probe',
});

const out = {
  bpm: map.bpm,
  offset: map.offset,
  barDur: map.barDur,
  noveltyPeak: map.noveltyPeak,
  sections: map.sections.map((s) => ({
    letter: s.letter,
    startBar: s.startBar,
    bars: s.bars,
    start: +s.start.toFixed(3),
    end: +s.end.toFixed(3),
    energy: s.energy,
    dEnergy: s.dEnergy,
    rms: +s.rms.toFixed(3),
    onsets: +s.onsetDensity.toFixed(2),
    bright: +s.brightness.toFixed(2),
    noise: +s.noisiness.toFixed(2),
    novelty: +s.novelty.toFixed(2),
    role: s.roleHint,
    conf: s.roleConfidence,
  })),
  drops: map.drops,
  bars: map.bars.map((b) => ({
    bar: b.bar,
    start: +b.start.toFixed(2),
    energy: b.energy,
    rms: +b.rms.toFixed(2),
    onsets: +b.onsetDensity.toFixed(1),
    novelty: +b.novelty.toFixed(2),
    silent: b.silent,
  })),
};
writeFileSync('D:/Projects/Web/artmatic/scratch/music-map.json', JSON.stringify(out, null, 1));

console.log('\nBARS: bar  t      e  rms  ons  nov');
for (const b of out.bars) {
  console.log(
    `${String(b.bar).padStart(3)} ${String(b.start).padStart(7)}  ${b.energy}  ${String(b.rms).padStart(4)}  ${String(b.onsets).padStart(4)}  ${b.novelty}${b.silent ? ' SILENT' : ''}`,
  );
}
console.log('\nSECTIONS');
for (const s of out.sections) {
  console.log(
    `${s.letter} bar${String(s.startBar).padStart(3)} x${String(s.bars).padStart(2)}  ${String(s.start).padStart(7)}-${String(s.end).padStart(7)}  e${s.energy} d${s.dEnergy} rms${s.rms} ons${s.onsets} bri${s.bright} noi${s.noise} ${s.role}/${s.conf}`,
  );
}
console.log('\nDROPS', JSON.stringify(out.drops));
