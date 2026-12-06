import { readFileSync } from 'node:fs';
import { Input, ALL_FORMATS, BlobSource, AudioSampleSink } from 'mediabunny';

const path = 'D:/Program Files/JiJiDown/Download/甜度爆表的魔法少女变身曲 - 1.甜度爆表的魔法少女变身曲(Av114900961658222,P1).mp3';
const bytes = readFileSync(path);
console.log('bytes', bytes.length);
const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([bytes])) });
const track = await input.getPrimaryAudioTrack();
console.log('track', track?.sampleRate, track?.numberOfChannels, track?.duration);
const sink = new AudioSampleSink(track);
let n = 0;
for await (const s of sink.samples()) {
  if (n === 0) {
    console.log('sample keys', Object.getOwnPropertyNames(Object.getPrototypeOf(s)));
    console.log('meta', s.sampleRate, s.numberOfChannels, s.timestamp, s.duration, typeof s.copyTo);
  }
  n += 1;
  if (n > 3) break;
}
console.log('samples read', n);
