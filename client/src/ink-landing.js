import { CanvasTexture, Color, Mesh, PlaneGeometry, ShaderMaterial, Vector4 } from 'three';
import { clamp, ease, mix } from './terrain.js';

export const LETTERING = {
  wind: ['Zhi Mang Xing', '#527e77'],
  water: ['Long Cang', '#407266'],
  flower: ['Slide Chunfeng', '#9d5554'],
  leaf: ['Slide Qiuhong', '#9a692b'],
  bird: ['Liu Jian Mao Cao', '#3d4653'],
  moon: ['Slide Youran', '#a38d65'],
  rain: ['BaoCanMou HuiTing', '#596e7c'],
  mountain: ['Ma Shan Zheng', '#48544e'],
  fish: ['Slide Xiaxing', '#9e4e34'],
  ink: ['Wanwu Moon Lettering', '#455b6c'],
};

export const LANDING_MS = 1420;

const quad = new PlaneGeometry(1, 1);
const vertexShader = `
  varying vec2 paperUv;
  void main() {
    paperUv = vec2(uv.x, 1. - uv.y);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }
`;
const fragmentShader = `
  uniform sampler2D letters, ink, image;
  uniform vec4 bounds, lettering, object;
  uniform vec4 inkCell, imageCell;
  uniform vec3 pigment;
  uniform float phase, gain, imageAlpha, imageAngle;
  varying vec2 paperUv;

  vec2 spin(vec2 p, float angle) {
    float c = cos(angle), s = sin(angle);
    return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  }

  float inside(vec2 uv) {
    vec2 edge = min(uv, 1. - uv);
    return step(0., min(edge.x, edge.y));
  }

  vec4 cel(sampler2D sheet, vec2 uv, vec4 cell) {
    vec4 sampleColor = texture2D(sheet, clamp(uv, 0., 1.) * cell.zw + cell.xy);
    return vec4(sampleColor.rgb, sampleColor.a * inside(uv));
  }

  void main() {
    vec2 p = bounds.xy + paperUv * bounds.zw;
    vec2 fromLetter = p - lettering.xy;
    float melt = smoothstep(.04, .73, phase);
    float form = smoothstep(.21, .89, phase);
    float radius = max(24., lettering.w * .91);
    vec2 wetUv = spin(fromLetter / radius, -.9 * melt) * .46 + .5;
    vec4 damp = cel(ink, vec2(wetUv.x, 1. - wetUv.y), inkCell);
    float grain = damp.a * (.67 + damp.r * .33);
    float eddy = sin(melt * 2.4) * (2.15 - 1.55 * smoothstep(.18, 1.65, length(fromLetter) / radius));
    vec2 pulled = spin(fromLetter, -eddy);
    pulled /= mix(1., .75, melt);
    pulled += melt * radius * .39 * vec2(damp.r - damp.a * .28, grain - .31);
    vec2 letterUv = .5 + pulled / lettering.zw * vec2(1., -1.);
    float letter = texture2D(letters, letterUv).a * inside(letterUv);
    vec2 spread = mix(.4, 7.8, melt) / lettering.zw;
    float bleed = max(texture2D(letters, clamp(letterUv + spread, 0., 1.)).a,
      texture2D(letters, clamp(letterUv - spread, 0., 1.)).a) * inside(letterUv);
    float remains = 1. - smoothstep(.21 + grain * .22, .77, phase);
    float stained = max(letter, bleed * melt * .72) * remains;
    stained = max(stained, pow(grain, 1.5) * smoothstep(.09, .55, phase)
      * (1. - smoothstep(.58, .98, phase)) * .49);

    vec2 toObject = p - object.xy;
    vec2 objectUv = .5 + spin(toObject, imageAngle - .53 * (1. - form))
      / max(object.zw, vec2(1.)) * vec2(1., -1.);
    vec4 shape = cel(image, objectUv, imageCell);
    float edge = smoothstep(.13, .91, phase + .30 * grain - .17 * length(objectUv - .5));
    float formed = shape.a * mix(imageAlpha, max(.86, imageAlpha), sin(form * 3.14159))
      * mix(max(edge, form * .42) * sqrt(form), 1., smoothstep(.86, 1., phase));
    float alpha = stained * (1. - formed) + formed;
    vec3 dry = mix(pigment, shape.rgb, smoothstep(.50, .99, phase));
    vec3 color = mix(pigment, dry, formed / max(alpha, .0001));
    gl_FragColor = vec4(color, alpha * gain);
    #include <colorspace_fragment>
  }
`;

export class InkLanding {
  constructor(scene, mark, ink, started, fromLine) {
    this.mark = mark;
    this.started = started;
    this.fromLine = fromLine;
    this.canvas = document.createElement('canvas');
    this.letters = new CanvasTexture(this.canvas);
    this.letters.generateMipmaps = false;
    this.letters.minFilter = this.letters.magFilter;
    this.uniforms = {
      letters: { value: this.letters }, ink: { value: ink }, image: { value: ink },
      bounds: { value: new Vector4() }, lettering: { value: new Vector4() }, object: { value: new Vector4() },
      inkCell: { value: new Vector4(ink.offset.x, ink.offset.y, ink.repeat.x, ink.repeat.y) },
      imageCell: { value: new Vector4() },
      pigment: { value: new Color((LETTERING[mark.motif] ?? LETTERING.ink)[1]) },
      phase: { value: 0 }, gain: { value: 0 }, imageAlpha: { value: 0 }, imageAngle: { value: 0 },
    };
    this.mesh = new Mesh(quad, new ShaderMaterial({
      uniforms: this.uniforms, vertexShader, fragmentShader,
      transparent: true, depthTest: false, depthWrite: false,
    }));
    this.mesh.visible = false;
    scene.add(this.mesh);

    const [family] = LETTERING[mark.motif] ?? LETTERING.ink;
    this.font = `64px "${family}", "Wanwu Moon Lettering", "Kaiti SC", KaiTi, serif`;
    this.writeGlyphs();
    document.fonts.load(this.font, mark.text).then(() => {
      if (this.mesh.parent && performance.now() - this.started < 420) this.writeGlyphs(true);
    }).catch(() => {});
  }

  writeGlyphs(loaded = false) {
    const ctx = this.canvas.getContext('2d');
    ctx.font = this.font;
    const { width } = ctx.measureText(this.mark.text);
    if (!loaded) {
      this.canvas.width = Math.min(2432, Math.ceil(width) + 48);
      this.canvas.height = 106;
    } else {
      // The animation may already be sampling the allocated GPU texture.
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    ctx.font = this.font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    ctx.fillText(this.mark.text, this.canvas.width / 2, 53, this.canvas.width - 20);
    this.letters.needsUpdate = true;
  }

  draw(view, sprite, time, opening) {
    const phase = clamp((time - this.started) / LANDING_MS);
    const [px, py] = view.screen(this.origin ?? [this.mark.x, this.mark.y]);
    const letterSize = clamp(view.width * .0425, 32, 62);
    const scale = Math.min(letterSize / 64, view.width * .78 / this.canvas.width);
    const w = this.canvas.width * scale;
    const h = this.canvas.height * scale;
    const x = this.fromLine ? mix((this.mark.line_x ?? this.mark.x) * view.width, px, opening) : px;
    const y = this.fromLine ? mix(view.movingLineY((this.mark.line_x ?? this.mark.x) * view.width), py, opening) : py;
    const u = this.uniforms;
    u.phase.value = phase;
    u.gain.value = this.fromLine ? clamp(opening * 2.4) : 1;
    u.imageAlpha.value = 0;
    this.mesh.renderOrder = 22;
    let tx = x, ty = y, extent = 0;
    if (sprite?.visible) {
      const easing = ease(clamp((phase - .30) / .63));
      tx = mix(x, sprite.position.x, easing);
      ty = mix(y, view.height - sprite.position.y, easing);
      const { x: width, y: height } = sprite.scale;
      const map = sprite.material.map;
      u.object.value.set(tx, ty, width * mix(.63, 1, easing), height * mix(.63, 1, easing));
      u.image.value = map;
      u.imageCell.value.set(map.offset.x, map.offset.y, map.repeat.x, map.repeat.y);
      u.imageAlpha.value = sprite.material.opacity;
      u.imageAngle.value = sprite.material.rotation;
      this.mesh.renderOrder = sprite.renderOrder + .1;
      extent = Math.hypot(width, height) * .52;
      sprite.visible = false;
    }
    const letterX = clamp(x, w * .36, view.width - w * .36);
    const letterY = clamp(y, h * .32, view.height - h * .32);
    u.lettering.value.set(mix(letterX, tx, phase * .55), mix(letterY, ty, phase * .55), w, h);

    const spread = Math.hypot(w, h) * .53 + 24;
    const left = Math.min(letterX - spread, tx - extent);
    const right = Math.max(letterX + spread, tx + extent);
    const top = Math.min(letterY - spread, ty - extent);
    const bottom = Math.max(letterY + spread, ty + extent);
    u.bounds.value.set(left, top, right - left, bottom - top);
    this.mesh.position.set((left + right) / 2, view.height - (top + bottom) / 2, 0);
    this.mesh.scale.set(right - left, bottom - top, 1);
    this.mesh.visible = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.material.dispose();
    this.letters.dispose();
  }
}
