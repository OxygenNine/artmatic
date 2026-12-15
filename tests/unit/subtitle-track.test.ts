import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../../src/core/demo-project';
import { ProjectStore } from '../../src/core/project-store';
import { defaultSubtitleStyle, subtitleLabel } from '../../src/core/subtitle';
import type { SourceClip } from '../../src/core/schema';

/** 一条最简字幕片段（只填 schema 必填字段）。 */
function subClip(id: string, start: number, end: number, text: string): SourceClip {
  return {
    kind: 'source',
    id,
    start,
    end,
    label: subtitleLabel(text),
    fadeSec: 0,
    curves: {},
    source: { type: 'subtitle', text, style: defaultSubtitleStyle() },
    blend: 'normal',
    opacity: 1,
    transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
    fit: 'contain',
  };
}

function store(): ProjectStore {
  return new ProjectStore(createBlankProject('subtitle'));
}

describe('ProjectStore.updateClips', () => {
  it('改 N 条片段只产生一笔撤销', () => {
    const s = store();
    const trackId = s.project.tracks[0]!.id;
    s.addClip(trackId, subClip('a', 0, 1, 'a'));
    s.addClip(trackId, subClip('b', 1, 2, 'b'));
    const undoBefore = s.canUndo();

    s.updateClips(['a', 'b'], '批量', (c) => {
      if (c.kind === 'source' && c.source.type === 'subtitle') c.source.style.size = 96;
    });
    const sizes = () =>
      s.project.tracks[0]!.clips.map((c) =>
        c.kind === 'source' && c.source.type === 'subtitle' ? c.source.style.size : 0,
      );
    expect(sizes()).toEqual([96, 96]);

    expect(s.undo()).toBe(true);
    expect(sizes()).toEqual([64, 64]);
    // 回到建片段之前还剩两笔（每条 addClip 一笔），不是「每改一条撤一次」。
    expect(undoBefore).toBe(true);
  });

  it('空列表 / 不存在的 id 什么都不做（不留空撤销）', () => {
    const s = store();
    const v = s.version;
    s.updateClips([], 'x', () => {});
    s.updateClips(['nope'], 'x', () => {});
    expect(s.version).toBe(v);
  });
});

describe('ProjectStore.addSubtitleTrack', () => {
  it('轨道插到最前景（tracks[0]），一片段不少，且时长跟着长', () => {
    const s = store();
    const before = s.project.tracks.length;
    s.addSubtitleTrack('movie.zh', [subClip('a', 1, 2, 'a'), subClip('b', 18, 20, 'b')], 20);
    expect(s.project.tracks.length).toBe(before + 1);
    expect(s.project.tracks[0]!.name).toBe('movie.zh');
    expect(s.project.tracks[0]!.clips).toHaveLength(2);
    // 只**变长**：字幕放到工程末尾之外时撑开时长，短的不缩回去。
    expect(s.project.duration).toBe(20);
    // 一笔撤销：轨道与两条片段一起回来。
    expect(s.undo()).toBe(true);
    expect(s.project.tracks.length).toBe(before);
  });

  it('多轨字幕（双语分轨）一起插到最前景，整批只占一笔撤销', () => {
    const s = store();
    const before = s.project.tracks.length;
    const ids = s.addSubtitleTracks(
      [
        { name: 'song', clips: [subClip('a', 0, 3, 'a'), subClip('b', 3, 5, 'b')] },
        { name: 'song 2', clips: [subClip('c', 3, 5, 'c')] },
      ],
      20,
    );
    expect(ids).toHaveLength(2);
    expect(s.project.tracks.length).toBe(before + 2);
    expect(s.project.tracks.slice(0, 2).map((t) => t.name)).toEqual(['song', 'song 2']);
    expect(s.project.tracks[0]!.clips).toHaveLength(2);
    expect(s.project.tracks[1]!.clips).toHaveLength(1);
    expect(s.project.duration).toBe(20);
    expect(s.undo()).toBe(true);
    expect(s.project.tracks.length).toBe(before);
  });
});
