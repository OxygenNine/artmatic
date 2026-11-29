/* 3D 隧道 · 截面与路径 --------------------------------------------------------
 *
 * 截面 = 三阶谐波。**公式一行，形状全在表里** —— 加第八种截面是加一行数据，
 * 不是加一个 `if`。旧版 `tunnel3d.ts::secR` 把七种形状写成七段分支，所以它加
 * 不动第八种。
 *
 *    r(θ) = 1 + a1·cos(k1·θ) + a2·cos(k2·θ) + a3·cos(k3·θ + φ)
 *
 * 系数必须让 r 恒正（最小 r 就是通道最窄处）。
 */

/* [a1, k1, a2, k2, a3, k3, φ] */
var SECTIONS = {
  round:   [0.00, 0, 0.00, 0, 0.00, 0, 0.0],
  polygon: [0.12, 5, 0.04, 10, 0.00, 0, 0.0],
  star:    [0.20, 5, -0.10, 10, 0.00, 0, 0.0],
  gear:    [0.07, 8, 0.04, 16, 0.00, 0, 0.0],
  wave:    [0.09, 3, 0.05, 5, 0.02, 7, 1.1],
  cross:   [0.22, 4, 0.09, 8, 0.00, 0, 0.0],
  petal:   [0.14, 6, -0.05, 12, 0.03, 3, 0.6]
};

function sectionCoeffs(id) {
  return SECTIONS[id] || SECTIONS.round;
}

/* 路径频点**必须是整数**：`path(z + L) = path(z)` 是「无限延伸」的全部秘密。
 * 写成浮点会让回绕那一帧整条隧道错位。
 *
 * 频点与相位**不用 seed**。种子一动路径就变，等价于「换了一条隧道」——
 * 而用户要的是「同一条隧道，换一批构件」。波长 64 m / 38 m，一个 192 m
 * 的周期里 3 和 5 个完整波，曲率半径 ~30 m，视距里看得见尽头。
 */
var PATH_K1 = 3;
var PATH_K2 = 5;
var PATH_PH1 = 0.0;
var PATH_PH2 = 1.7;

function pathCoeffs() {
  return { k1: PATH_K1, k2: PATH_K2, ph1: PATH_PH1, ph2: PATH_PH2 };
}

/* 摆幅按 cell 缩放（曲率 ≈ amp·(k·2π/L)²，L = 48·cell）。
 *
 * 系数 0.32 让默认参数下「摆幅/半径」约等于 0.5 —— 与旧版 `sway` 同一个手感。
 * 再按半径夹一次：小 cell 时曲率会被放大，不夹会让管道自交。 */
function pathAmp(bend, cell, radius) {
  return Math.min(bend * cell * 0.32, radius * 0.9);
}

/* 扭转必须量化到「整圈」：twist 是 rad/m，L 米内累积 twist·L，它必须是 2π 的
 * 整数倍，否则相机走到回绕点的那一帧画面会突然转一下。 */
function quantizeTwist(twist, cell) {
  var L = 48 * cell;
  var turns = Math.round((twist * L) / 6.28318530718);
  return (turns * 6.28318530718) / L;
}

/* JS 侧的路径求值 —— 只用于摆相机。GLSL 里有一份同形的 `tPathAt`，
 * 两边靠 `pathCoeffs` 输出的同一组 (k, φ) 绑定，常数不许各写一份。 */
function pathAtJS(pc, amp, zc) {
  var p = (zc * 6.28318530718) / 48.0;
  return {
    x: amp * Math.sin(p * pc.k1 + pc.ph1),
    y: amp * 0.72 * Math.sin(p * pc.k2 + pc.ph2)
  };
}
