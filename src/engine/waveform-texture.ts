/**
 * waveform-texture.ts — 把「某一时刻附近的一段原始样本」变成能绑给 `u_wave` 的纹理。
 *
 * 与 `spectrum-texture.ts` 是一对：那个给的是**频率轴**上的能量（柱、环、包络都从它
 * 来），这个给的是**时间轴**上的振幅（示波器那类波形只能从它来）。频谱是 1025 个
 * 非负幅度，丢了相位就再也还原不出波形 —— 所以频谱再精细也变不出一条真正的
 * 示波器曲线，这两条数据不能互相替代。
 *
 * 数据同样以接口注入（`WaveformSource`），本文件只管 GL 侧：`render-core`
 * 不 import `audio/`，`audio/` 也不知道 WebGL。
 *
 * **窗口长度固定 1024 个样本**（44.1 kHz 下约 23 ms）。波形的「缩放」在 shader 里
 * 取这个窗口的一段子区间，因此纹理尺寸恒定、不需要按参数重建纹理。
 */

import type { Kit, Program } from './kit';

/** 窗口样本数。shader 里按 `u_waveN` 取同一个数（由 def 派发，不各写一份）。 */
export const WAVE_SAMPLES = 1024;

export interface WaveformSource {
  /**
   * 工程时间 `t` 附近的一段单声道样本，**编码成 0..255**（`round((s * 0.5 + 0.5) * 255)`，
   * 静音 = 128），写进 `out`（长度必须 = `WAVE_SAMPLES`）。
   *
   * 返回 false = 这一帧没有可用的波形（没有音频 / 还没解码好），此时调用方
   * 绑静音纹理 —— 一条平直的中线，而不是让 sampler 留在未绑定状态（那是 GL 的
   * 未定义行为）。
   *
   * `out` 是复用缓冲，拿到就上传，不要留着跨帧比对。
   */
  waveAt(t: number, out: Uint8Array): boolean;
}

function makeTexture(gl: WebGL2RenderingContext, w: number, bytes: Uint8Array): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, 1, 0, gl.RED, gl.UNSIGNED_BYTE, bytes);
  // LINEAR 是有意的（与频谱的 NEAREST 相反）：示波器曲线要连续，而 1024 个采样点
  // 被拉成屏幕宽的那一段时，NEAREST 会让曲线边缘出现台阶。
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

export class WaveformTextures {
  private source: WaveformSource | null = null;
  /** 上传用的样本缓冲（0..255）。复用，不每帧分配。 */
  private readonly bytes = new Uint8Array(WAVE_SAMPLES);
  /** 绑定用的纹理。尺寸恒定，所以建一次就够。 */
  private tex: WebGLTexture | null = null;
  /** 无数据时的静音纹理：1×1，值 128（= 振幅 0）。 */
  private readonly silent: WebGLTexture;
  /**
   * 上传用的 scratch 纹理单元，理由与 `SpectrumTextures` 完全一致：`texSubImage2D`
   * 作用在**当前激活的单元**上，而 `Program.tex()` 留下的激活单元是某个 sampler 的，
   * 直接上传会把那张纹理顶成波形图（实测过：整幅画面变成一条竖着的亮线）。
   */
  private readonly scratchUnit: number;

  constructor(private readonly kit: Kit) {
    const gl = kit.gl;
    const max = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) as number;
    this.scratchUnit = Math.max(0, (max || 16) - 1);
    gl.activeTexture(gl.TEXTURE0 + this.scratchUnit);
    this.silent = makeTexture(gl, 1, new Uint8Array([128]));
  }

  setSource(source: WaveformSource | null): void {
    this.source = source;
  }

  /**
   * program 声明了 `u_wave` 就把它绑上；没声明就什么都不做。
   *
   * 必须在 `prog.use()` 之后调用（`tex` 要写 sampler uniform）。
   */
  bindTo(prog: Program, t: number): void {
    if (!prog.uniforms['u_wave']) return;
    const ok = this.source?.waveAt(t, this.bytes) ?? false;
    if (!ok) {
      prog.tex('u_wave', this.silent);
      return;
    }
    const gl = this.kit.gl;
    if (!this.tex) {
      // 创建也要走 scratch 单元（见 scratchUnit 的注释）。
      gl.activeTexture(gl.TEXTURE0 + this.scratchUnit);
      this.tex = makeTexture(gl, WAVE_SAMPLES, this.bytes);
      prog.tex('u_wave', this.tex);
      return;
    }
    gl.activeTexture(gl.TEXTURE0 + this.scratchUnit);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WAVE_SAMPLES, 1, gl.RED, gl.UNSIGNED_BYTE, this.bytes);
    prog.tex('u_wave', this.tex);
  }
}
