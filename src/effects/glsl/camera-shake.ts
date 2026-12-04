import { HASH_FAST_GLSL, floats, type EffectShaderDef } from '../shader-def';

/**
 * 镜头摇晃：平移 + 旋转整帧，两者都是**平滑**的一维噪声。
 *
 * 与 `shake` 的区别只在一个词：那边 `floor(u_time * speed)` 逐帧重抽一个值（跳），
 * 这里在噪声格点之间做 smoothstep 插值（漂）。所以这里**不能**用 tick 量化。
 *
 * ## 为什么要有自动缩放
 *
 * 镜头一转，画面四角就会转到帧外；平移同理。取样落在外面的后果不是黑边而是
 * **边缘拉伸**（链输入是 CLAMP_TO_EDGE），比黑边更难看。所以按当前位移与角度
 * 算一个**刚好盖住整帧**的缩放（`zoom`）：幅度为 0 时它恒为 1，也就是无动作时
 * 与直接透传逐像素相同。
 *
 * 相位一律是 `t` 的闭式函数（硬约束 1.1）；不用 `u_seed` —— 它是**逐帧**变的，
 * 掺进来就正好把「平滑」变成「抖动」。
 */
export const shader: EffectShaderDef = {
  // 旋转 / 缩放都是重采样，NEAREST 会沿边出现锯齿。
  linearFilter: true,
  fragment:
    HASH_FAST_GLSL +
    `
uniform float u_panX;     // 横向幅度（占帧高的 %）
uniform float u_panY;     // 纵向幅度（占帧高的 %）
uniform float u_freq;     // 摇晃频率（Hz）
uniform float u_rot;      // 旋转幅度（度）
uniform float u_rotFreq;  // 旋转频率（Hz）

/* 一维值噪声：格点之间用 smoothstep 插值 ⇒ 值是连续的。 */
float smooth1(float x) {
  float i = floor(x);
  float f = fract(x);
  float u = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), u);
}

/* 两个八度：低频是「晃」的节奏，高频是手持的细碎感。值域约 [-1, 1]。 */
float shake1(float x) {
  return (smooth1(x) - 0.5) * 1.35 + (smooth1(x * 2.3 + 41.7) - 0.5) * 0.65;
}

void main() {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  vec2 halfFrame = vec2(aspect * 0.5, 0.5);

  /* X / Y 取不同相位：同一个相位的话两根轴同涨同落，看起来像沿 45° 直线推。 */
  float ph = u_time * u_freq;
  vec2 d = vec2(shake1(ph), shake1(ph + 37.1)) * vec2(u_panX, u_panY) * 0.01;
  float ang = shake1(u_time * u_rotFreq + 71.3) * radians(u_rot);

  float cs = cos(ang);
  float sn = sin(ang);

  /* 最小覆盖缩放：转过的矩形要把整帧盖住 ⇒ 半宽半高都得够长。 */
  float ex = halfFrame.x + abs(d.x);
  float ey = halfFrame.y + abs(d.y);
  float zoom = max(
    (ex * abs(cs) + ey * abs(sn)) / halfFrame.x,
    (ey * abs(cs) + ex * abs(sn)) / halfFrame.y
  );

  /* 逆变换：减掉镜头平移 → 反转旋转 → 除掉缩放。y 向上（同 nested-shrink）。 */
  vec2 q = (vUv - 0.5) * vec2(aspect, 1.0) - d;
  q = mat2(cs, -sn, sn, cs) * q;
  q /= zoom;

  outColor = texture(u_texture, clamp(q / vec2(aspect, 1.0) + 0.5, 0.0, 1.0));
}`,
  setUniforms: floats('panX', 'panY', 'freq', 'rot', 'rotFreq'),
};
