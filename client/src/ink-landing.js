import { Camera, CanvasTexture, Color, Mesh, PlaneGeometry, Scene, ShaderMaterial, Vector2, Vector4, WebGLRenderTarget } from 'three';
import { clamp, ease, inkCurrent, mix } from './terrain.js';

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

export const LANDING_MS = 1860;

const quad = new PlaneGeometry(1, 1);
const vertexShader = `
  varying vec2 paperUv;
  void main() {
    paperUv = vec2(uv.x, 1. - uv.y);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }
`;
const inkSampling = `
  float inside(vec2 uv) {
    vec2 edge = min(uv, 1. - uv);
    return step(0., min(edge.x, edge.y));
  }

  vec2 dye(sampler2D field, vec2 uv) {
    vec4 texel = texture2D(field, uv);
    return (texel.rb + texel.ga / 255.) * inside(uv);
  }
`;

const wetPass = new ShaderMaterial({
  depthTest: false, depthWrite: false, vertexShader,
  uniforms: {
    previous: { value: null }, letters: { value: null }, size: { value: null },
    current: { value: new Vector2() }, phase: { value: 0 }, dt: { value: 0 }, seed: { value: false },
  },
  fragmentShader: `
    uniform sampler2D previous, letters;
    uniform vec2 size, current;
    uniform float phase, dt;
    uniform bool seed;
    varying vec2 paperUv;
    ${inkSampling}

    void main() {
      vec2 uv = vec2(paperUv.x, 1. - paperUv.y);
      vec2 p = (uv - .5) * size;
      vec2 density;
      if (seed) {
        vec2 glyph = vec2(textureSize(letters, 0));
        vec2 at = .5 + p * glyph.y / glyph;
        density = vec2(texture2D(letters, at).a * inside(at));
      } else {
        // shortcut: drive dye with local eddies and valley flow; solve pressure if ink needs solid boundaries.
        vec2 eddies = vec2(.43, -.30) * sin(dot(p, vec2(3.8, 5.5)) + phase * 6.)
          + vec2(.57, .34) * sin(dot(p, vec2(-4.2, 7.1)) - phase * 6.5)
          + vec2(.145, -.081) * cos(dot(p, vec2(9.4, 16.8)) - phase * 8.);
        vec2 flow = current + eddies + .23 * p / (1. + length(p));
        vec2 from = uv - dt * flow / size;
        vec2 cell = 1.35 / vec2(textureSize(previous, 0));
        vec2 nearby = dye(previous, from + vec2(cell.x, 0.)) + dye(previous, from - vec2(cell.x, 0.))
          + dye(previous, from + vec2(0., cell.y)) + dye(previous, from - vec2(0., cell.y));
        density = mix(dye(previous, from), nearby * .25, min(vec2(.65), vec2(3.8, 25.) * dt))
          * (1. - vec2(.23, .47) * dt);
      }
      // Two bytes per layer keep dilute ink from being rounded away on each pass.
      vec2 high = floor(density * 255.) / 255.;
      vec2 low = (density - high) * 255.;
      gl_FragColor = vec4(high.x, low.x, high.y, low.y);
    }
  `,
});
const wetScene = new Scene();
const wetCamera = new Camera();
const wetQuad = new Mesh(quad, wetPass);
wetQuad.scale.set(2, 2, 1);
wetQuad.frustumCulled = false;
wetScene.add(wetQuad);

const fragmentShader = `
  uniform sampler2D letters, wash, image;
  uniform vec4 bounds, lettering, object, imageCell;
  uniform vec2 washSize;
  uniform vec3 pigment;
  uniform float phase, gain, imageAlpha, imageAngle;
  varying vec2 paperUv;
  ${inkSampling}

  vec2 spin(vec2 p, float angle) {
    float c = cos(angle), s = sin(angle);
    return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  }

  vec4 cel(sampler2D sheet, vec2 uv, vec4 cell) {
    vec4 sampleColor = texture2D(sheet, clamp(uv, 0., 1.) * cell.zw + cell.xy);
    return vec4(sampleColor.rgb, sampleColor.a * inside(uv));
  }

  void main() {
    vec2 p = bounds.xy + paperUv * bounds.zw;
    vec2 fromLetter = (p - lettering.xy) * vec2(1., -1.);
    vec2 letterUv = .5 + fromLetter / lettering.zw;
    float letter = texture2D(letters, letterUv).a * inside(letterUv);
    vec2 wetUv = .5 + fromLetter / (washSize * lettering.w);
    vec2 margin = min(wetUv, 1. - wetUv) * washSize;
    vec2 density = dye(wash, wetUv) * smoothstep(0., .22, min(margin.x, margin.y));
    float wet = smoothstep(.12, .30, phase);
    float stained = mix(letter, 1. - exp(-dot(vec2(2.7, 1.18), density)), wet) * (1. - smoothstep(.44, .94, phase));
    vec3 ink = pigment * mix(1., mix(1.27, .67, smoothstep(.035, .46, density.x)), wet);

    float form = smoothstep(.23, .90, phase);
    vec2 contour = spin(p - object.xy, imageAngle) / max(object.zw, vec2(1.));
    vec2 ripple = vec2(sin(contour.y * 23. + contour.x * 13.), cos(contour.x * 22. - contour.y * 12.));
    vec2 objectUv = .5 + (contour + ripple * .029 * (1. - form)) * vec2(1., -1.);
    vec4 shape = cel(image, objectUv, imageCell);
    float edge = smoothstep(.235, .82, phase + .19 * density.y - .10 * length(contour) + .025 * ripple.y);
    float body = mix(imageAlpha, max(.72, imageAlpha), sin(form * 3.14159) * min(1., 2. * imageAlpha));
    float formed = shape.a * body * mix(edge, 1., smoothstep(.81, .98, phase));
    float alpha = stained * (1. - formed) + formed;
    vec3 dry = mix(pigment, shape.rgb, smoothstep(.43, .97, phase));
    vec3 color = mix(ink, dry, formed / max(alpha, .0001));
    gl_FragColor = vec4(color, alpha * gain);
    #include <colorspace_fragment>
  }
`;

export class InkLanding {
  constructor(scene, mark, started, fromLine) {
    this.mark = mark;
    this.started = started;
    this.fromLine = fromLine;
    this.canvas = document.createElement('canvas');
    this.letters = new CanvasTexture(this.canvas);
    this.letters.generateMipmaps = false;
    this.letters.minFilter = this.letters.magFilter;
    this.uniforms = {
      letters: { value: this.letters }, wash: { value: this.letters }, image: { value: this.letters },
      bounds: { value: new Vector4() }, lettering: { value: new Vector4() }, object: { value: new Vector4() },
      washSize: { value: new Vector2() },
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
    this.uniforms.washSize.value.set(this.canvas.width / this.canvas.height + 2.4, 3.4);
    document.fonts.load(this.font, mark.text).then(() => {
      if (this.mesh.parent && !this.wet) this.writeGlyphs(true);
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

  circulate(view, at, time, phase) {
    const seed = !this.wet;
    if (!seed && time <= this.wetTime) return;
    const size = this.uniforms.washSize.value;
    if (seed) {
      const resolution = Math.min(90, 960 / size.x);
      this.wet = [0, 1].map(() => new WebGLRenderTarget(Math.ceil(size.x * resolution), Math.ceil(size.y * resolution),
        { depthBuffer: false }));
    }
    const [x, y] = inkCurrent(at, view.state?.valley, view.now(time));
    const u = wetPass.uniforms;
    u.previous.value = this.wet[0].texture;
    u.letters.value = this.letters;
    u.size.value = size;
    u.current.value.set(x, -y);
    u.phase.value = phase;
    u.dt.value = seed ? 0 : clamp((time - this.wetTime) / 1000, 0, .055);
    u.seed.value = seed;
    this.wetTime = time;
    const { renderer } = view;
    const target = renderer.getRenderTarget();
    renderer.setRenderTarget(this.wet[1]);
    renderer.render(wetScene, wetCamera);
    renderer.setRenderTarget(target);
    this.wet.reverse();
    this.uniforms.wash.value = this.wet[0].texture;
  }

  draw(view, sprite, time, opening) {
    const phase = clamp((time - this.started) / LANDING_MS);
    const at = this.origin ?? [this.mark.x, this.mark.y];
    const [px, py] = view.screen(at);
    const letterSize = clamp(view.width * .0425, 32, 62);
    const scale = Math.min(letterSize / 64, view.width * .78 / this.canvas.width);
    const w = this.canvas.width * scale;
    const h = this.canvas.height * scale;
    const x = this.fromLine ? mix((this.mark.line_x ?? this.mark.x) * view.width, px, opening) : px;
    const y = this.fromLine ? mix(view.movingLineY((this.mark.line_x ?? this.mark.x) * view.width), py, opening) : py;
    const u = this.uniforms;
    if (phase >= .12 && phase < .94) this.circulate(view, at, time, phase);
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
    const follow = ease(clamp((phase - .22) / .63)) * .55;
    const letterX = mix(clamp(x, w / 2, view.width - w / 2), tx, follow);
    const letterY = mix(clamp(y, h / 2, view.height - h / 2), ty, follow);
    u.lettering.value.set(letterX, letterY, w, h);

    const spreadX = u.washSize.value.x * h / 2;
    const spreadY = u.washSize.value.y * h / 2;
    const left = Math.min(letterX - spreadX, tx - extent);
    const right = Math.max(letterX + spreadX, tx + extent);
    const top = Math.min(letterY - spreadY, ty - extent);
    const bottom = Math.max(letterY + spreadY, ty + extent);
    u.bounds.value.set(left, top, right - left, bottom - top);
    this.mesh.position.set((left + right) / 2, view.height - (top + bottom) / 2, 0);
    this.mesh.scale.set(right - left, bottom - top, 1);
    this.mesh.visible = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.material.dispose();
    this.letters.dispose();
    this.wet?.forEach((target) => target.dispose());
  }
}
