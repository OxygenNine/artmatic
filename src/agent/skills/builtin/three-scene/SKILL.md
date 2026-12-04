---
name: three-scene
description: >
  Author or edit a three.js clip: pick scene graph vs fullscreen shader, decide where the
  code lives (inline per clip, or one plugin program referenced by many), fit the camera
  to the footage it sits under, expose the params a human will re-aim, and verify every
  cut. Use when the request mentions three.js, three 片段, 3D scene, 建模, 三渲二, cel
  shading, or a scene that has to sit behind / under existing footage.
license: MIT
compatibility: Artmatic in-app agent (tools: add_clip, set_three_code, three_view, three_grep, three_status, set_params, split_clip, render_frame, render_sequence)
---

# Build a three.js scene clip

A three clip is code the user keeps living with: they re-aim it with sliders, cut it into
shots and re-export it. So the picture must be a function of `t` and the params, the
framing must fit the footage it sits with, and every claim must come from a frame you
looked at.

## 1. Read the contract, then choose the shape

`get_capabilities().features.three` is the only authority: `create(THREE, ctx)`, what
`update` / `render` / `resize` mean, what `ctx` carries, what `params()` may declare.
No imports, no addons, no loaders — geometry and textures are built procedurally.

Pick one of the two shapes the contract allows and stay in it:

- **Scene graph** (meshes + lights + a real camera) when silhouette, parallax and depth
  carry the look — a room, a vehicle interior, a prop the camera moves past.
- **One fullscreen quad + your own GLSL** for anything raymarched / SDF / 2D-procedural.
  Do not build geometry to fake a shader look: slower, blurrier, harder to re-aim.

## 2. Decide where the code lives before writing a line

Ask how many clips will show this scene, counting the shots the user may add later.

- **More than one, or likely** — write the program once as a plugin three program and
  add every clip with `ref: { plugin, name }`. Editing the program then updates all of
  them, and each clip keeps its own param values. `plugin_try` / `plugin_install` need
  the user's approval: ask for it, do not route around it by duplicating code.
- **Exactly one, and a one-off** — inline `code` is fine.

Inline code is copied into every clip. A later code change then has to be re-written into
each copy, and the copies drift with nothing to notice it.

## 3. Fit the shot before polishing the look

1. `add_clip({ kind: 'three', ... })` on the track the scene belongs to: a background
   goes on the bottom track, a scene that keyed footage sits on goes below that footage.
2. `render_frame` at a time inside the shot, WITHOUT `only`, so the real composite shows.
   Compare with what the user showed you: where the subject stands, what the frame may
   cover, what has to stay readable.
3. Move camera / scale / palette with `set_params({ target: 'source' })` until the
   composition works. Look at the frame each time — beautiful and mis-framed is not done.

## 4. Expose only the knobs a human will re-aim

`params()` is optional, and the contract says what belongs in it: camera framing, light
and exposure, fog, palette, the density of a genuinely procedural look. Not values the
animation drives, not every constant. Then set per-clip values with
`set_params({ target: 'source' })`.

## 5. Iterate on the picture in small steps

- Read the current code with `three_view` / `three_grep`: `get_scene` returns inline code
  verbatim only up to 16k chars, larger clips come back as `codeChars` / `codeLines`.
- Change it with `set_three_code`, which takes the WHOLE source — so read it first.
- The reply's `three: { ok, error, checked }` is a one-frame trial at the clip start;
  `ok: false` means fix the code before doing anything else.
- One question per render: `render_frame({ region })` for detail, `render_sequence` for
  motion across the shot and its neighbours.

## 6. Changing code on clips that each own a copy

A param RANGE lives in the code, so widening it is a code edit on every copy. Cheapest
route: edit one clip, `remove_clip` the others, `resize_clip` the edited one across the
whole span, `split_clip` at the original boundaries, then re-apply each piece's params
(`get_clip` first — splitting mints new ids). With `ref` clips this is one edit instead.

## 7. Verify the cut, not one frame

`render_sequence` across every boundary of the shot set. Each piece carries its own
params, so one camera per piece is expected; check that the pieces still read as the same
scene and that whatever sits on top of them is still visible.

## Traps

- `add_clip` always CREATES a clip; `id` only makes the id reproducible. To change the
  code of an existing clip use `set_three_code`. Forgetting that adds a second clip and
  can grow `project.duration`.
- `drawCalls` counts only the LAST `renderer.render()` call, so a clip with its own
  `render()` post chain reports 1 for a completely full scene. Judge by `filled`.
- A param value outside its declared range is **clamped, not rejected**, and a `select`
  value that is not one of the options falls back to the default. "I set 170 and the
  picture did not move" is a range in `params()`, not a broken slider.
- `update(t, frame)` gets CLIP-LOCAL seconds and `ctx` carries no project time, so
  splitting a clip restarts `t` at 0 in every piece: anything phased on `t` (drift,
  scroll, a loop) jumps at each cut. Either do not phase on `t`, or pass the phase in as
  a param per piece.
- `render_frame` returns alpha and `render_sequence` draws its cells on black, so the
  same empty region is white in one and black in the other. Never read a "background"
  from either — see `help('images')`.
- `three_view` / `three_grep` / `set_three_code` work on inline clips only; a `ref` clip
  has no code of its own (use the plugin tools).
- A clip that starts mid-motion can look wrong at its own `t = 0`; check the first frame
  instead of assuming the shot starts clean.
