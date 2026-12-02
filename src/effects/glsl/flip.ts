import { compose, selectInt, type EffectShaderDef } from '../shader-def';

/**
 * 翻转：把整幅画面沿水平 / 垂直中轴镜像。
 *
 * 与 `mirror` 的区别是**没有分界线、也不做混合** —— 这是「把这一层翻过来」
 * 而不是「做一面镜子」。采样坐标只在 0..1 内取反，因此不需要 `linearFilter`
 * 也不会出边缘奇异。
 */
export const shader: EffectShaderDef = {
  fragment: `
uniform int u_axis;

void main() {
  vec2 uv = vUv;
  if (u_axis == 0) uv.x = 1.0 - uv.x;
  else uv.y = 1.0 - uv.y;
  outColor = texture(u_texture, uv);
}`,
  setUniforms: compose(selectInt('axis', { horizontal: 0, vertical: 1 })),
};
