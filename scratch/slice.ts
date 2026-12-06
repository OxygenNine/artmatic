/** 从完整工程里切一段（只留与 [from,to) 相交的片段），给 MCP 的 load_scene 用。 */
import { readFileSync, writeFileSync } from 'node:fs';

const [from, to] = process.argv.slice(2).map(Number) as [number, number];
const p = JSON.parse(readFileSync('D:/Projects/Web/artmatic/scratch/out/project.json', 'utf8'));

p.tracks = p.tracks
  .filter((t: { kind: string }) => t.kind === 'visual')
  .map((t: { clips: { start: number; end: number }[] }) => ({
    ...t,
    clips: t.clips.filter((c) => c.end > from! && c.start < to!),
  }))
  .filter((t: { clips: unknown[] }) => t.clips.length > 0);
p.duration = to;
p.sections = [];
p.schemaVersion = 25;

const out = `D:/Projects/Web/artmatic/scratch/out/slice-${from}-${to}.json`;
const text = JSON.stringify(p);
writeFileSync(out, text);
const ids = p.tracks.flatMap((t: { clips: { id: string; label: string }[] }) => t.clips.map((c) => `${c.id}:${c.label}`));
console.log(`${text.length} bytes, ${ids.length} clips -> ${out}`);
console.log(ids.join('\n'));
