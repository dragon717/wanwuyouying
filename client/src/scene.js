import {
  Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial,
  Sprite, SpriteMaterial, SRGBColorSpace, TextureLoader, WebGLRenderer,
} from 'three';

export const LINE_Y = 0.53;
export const EXAMPLE_WORDS = ['风', '水', '花', '月'];

const ART = [
  'valley', 'valley-before', 'line', 'dot', 'leaf', 'sprig', 'breeze', 'wind', 'water',
  'flower', 'bird', 'moon', 'rain', 'mountain', 'fish',
];
const HAND_LEAVES = [[.603, .708], [.718, .744], [.849, .727]];
const WIND_LEAVES = [[.571, .761], [.895, .788], [.922, .647]];
const CROWN = [[.567, .351], [.632, .283], [.689, .123], [.768, .204], [.886, .192]];
const ROOT = [.752, .695];
const MOTION = {
  wind:     [1.5, 1.15, .12, .9],
  water:    [1.0, .24, .22, 1.4],
  flower:   [1.0, .15, .26, .9],
  leaf:     [.7, .33, .26, .9],
  bird:     [1.1, 1.05, .4, 1.4],
  moon:     [1.2, .08, .18, .55],
  rain:     [1.1, .10, .29, 1.1],
  mountain: [1.3, .08, .06, .65],
  fish:     [1.0, .69, .23, 1.25],
  ink:      [.2, .05, .08, .7],
};

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const mix = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);

function loadArt() {
  const loader = new TextureLoader();
  return Promise.all(ART.map(async (name) => {
    const texture = await loader.loadAsync(`/art/${name}.webp`);
    texture.colorSpace = SRGBColorSpace;
    return [name, texture];
  })).then(Object.fromEntries);
}

export class InkScene {
  static async mount(host) {
    return new InkScene(host, await loadArt());
  }

  constructor(host, art) {
    this.host = host;
    this.art = art;
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)');
    this.scene = new Scene();
    this.camera = new OrthographicCamera(0, 1, 1, 0, 0.1, 20);
    this.camera.position.z = 4;
    this.renderer = new WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0, 0);
    host.append(this.renderer.domElement);

    this.valley = new Mesh(new PlaneGeometry(1, 1), new ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        paper: { value: art['valley-before'] },
        tended: { value: art.valley },
        revival: { value: 0 },
        opening: { value: 0 },
        lineOrigin: { value: .47 },
      },
      vertexShader: `
        varying vec2 inkUv;
        void main() {
          inkUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
        }`,
      fragmentShader: `
        uniform sampler2D paper;
        uniform sampler2D tended;
        uniform float opening;
        uniform float lineOrigin;
        uniform float revival;
        varying vec2 inkUv;
        void main() {
          float drift = sin(inkUv.x * 26.) * .022 + sin(inkUv.x * 99.) * .008;
          float distanceFromInk = abs(inkUv.y - lineOrigin) + drift * sin(opening * 3.14159);
          float reach = opening * max(lineOrigin, 1. - lineOrigin);
          float edge = (1. - smoothstep(reach - .06, reach + .026, distanceFromInk))
            * smoothstep(0., .17, opening);
          edge = mix(edge, 1., smoothstep(.87, 1., opening));
          float crown = smoothstep(.34, .46, inkUv.x) * smoothstep(.49, .63, inkUv.y);
          vec4 paint = mix(texture2D(paper, inkUv), texture2D(tended, inkUv), revival * crown);
          gl_FragColor = vec4(paint.rgb, edge);
          #include <colorspace_fragment>
        }`,
    }));
    this.scene.add(this.valley);

    this.line = this.sprite('line', 1);
    this.marks = new Map();
    this.leaves = [...HAND_LEAVES, ...WIND_LEAVES].map(() => this.sprite('leaf', 3));
    this.sprigs = CROWN.map(() => this.sprite('sprig', 2));
    this.breeze = this.sprite('breeze', 4);
    this.progress = 0;
    this.target = 0;
    this.state = null;
    this.received = 0;
    this.gathers = new Map();
    this.lastFrame = performance.now();
    this.resize();
    new ResizeObserver(() => this.resize()).observe(host);
    this.renderer.setAnimationLoop((now) => this.draw(now));
  }

  sprite(name, order) {
    const sprite = new Sprite(new SpriteMaterial({
      map: this.art[name], transparent: true, depthTest: false, depthWrite: false,
    }));
    sprite.visible = false;
    sprite.renderOrder = order;
    this.scene.add(sprite);
    return sprite;
  }

  resize() {
    const { width, height } = this.host.getBoundingClientRect();
    this.width = Math.max(width, 1);
    this.height = Math.max(height, 1);
    this.size = clamp(Math.min(width, height) * .085, 35, 83);
    this.camera.right = this.width;
    this.camera.top = this.height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.width, this.height, false);

    const coverWidth = Math.max(this.width, this.height * 1.5);
    const coverHeight = coverWidth / 1.5;
    const left = clamp(this.width * .55 - coverWidth * .745, this.width - coverWidth, 0);
    const top = clamp(this.height * .53 - coverHeight * .53, this.height - coverHeight, 0);
    this.cover = { width: coverWidth, height: coverHeight, left, top };
    this.valley.position.set(left + coverWidth / 2, this.height - top - coverHeight / 2, 0);
    this.valley.scale.set(coverWidth, coverHeight, 1);
    this.valley.material.uniforms.lineOrigin.value = 1 - (this.height * LINE_Y - top) / coverHeight;
    this.onResize?.();
  }

  screen([u, v]) {
    const { left, top, width, height } = this.cover;
    const x = left + u * width;
    // Keep leaf targets reachable when a narrow viewport crops the painting.
    return [clamp(x, 28, Math.max(28, this.width - 28)), top + v * height];
  }

  leafPosition(index) {
    return this.screen(HAND_LEAVES[index]);
  }

  setState(state) {
    const now = performance.now();
    this.target = state.dimension === 'scroll' ? 1 : 0;
    if (!this.state || this.reduced.matches) this.progress = this.target;
    state.gathered.forEach((gathered, index) => {
      if (gathered && this.state && !this.state.gathered[index]) this.gathers.set(index, now);
    });
    for (const mark of state.marks) {
      if (this.marks.has(mark.id)) continue;
      this.marks.set(mark.id, {
        ...mark,
        dot: this.sprite('dot', 9),
        image: this.sprite(mark.motif === 'ink' ? 'dot' : mark.motif, 8),
        born: this.state ? now : -10_000,
      });
    }
    this.received = now;
    this.state = state;
    this.draw(now);
  }

  place(sprite, x, y, width, opacity, rotation = 0, vertical = 1) {
    sprite.visible = opacity > .01;
    if (!sprite.visible) return;
    const { naturalWidth, naturalHeight } = sprite.material.map.image;
    sprite.position.set(x, this.height - y, 0);
    sprite.scale.set(width, width * naturalHeight / naturalWidth * vertical, 1);
    sprite.material.opacity = clamp(opacity, 0, 1);
    sprite.material.rotation = rotation;
  }

  draw(now) {
    const elapsed = clamp(now - this.lastFrame, 0, 60);
    this.lastFrame = now;
    if (this.reduced.matches) this.progress = this.target;
    else if (this.progress !== this.target) {
      this.progress += clamp(this.target - this.progress, -elapsed / 1250, elapsed / 1250);
    }
    const opening = ease(this.progress);
    this.valley.visible = opening > .001;
    this.valley.material.uniforms.opening.value = opening;
    const pluck = this.plucked ? (now - this.plucked) / 1000 : 1;
    const swing = this.reduced.matches ? 0 : Math.sin(pluck * 27) * Math.max(0, 1 - pluck * 2);
    const lineHeight = clamp(540 / this.width, .32, 1.13);
    this.place(this.line, this.width / 2, this.height * LINE_Y + 3 * swing,
      this.width * 1.04, 1 - opening, swing * .002, lineHeight * (1 + Math.abs(swing) * 1.6));

    for (const mark of this.marks.values()) this.drawMark(mark, now, opening);
    if (this.state) this.drawLeaves(now, clamp((opening - .45) / .55, 0, 1));
    this.renderer.render(this.scene, this.camera);
  }

  drawMark(mark, now, opening) {
    const reduced = this.reduced.matches;
    const age = Math.max(0, (now - mark.born) / 1000);
    const inked = reduced ? 1 : ease(clamp((age - .15) * 2.25, 0, 1));
    const x = clamp(mark.x * this.width, 7, this.width - 7);
    const y = mix(LINE_Y, mark.y, opening) * this.height;
    const [scale, driftX, driftY, rate] = MOTION[mark.motif] ?? MOTION.ink;
    const phase = now / 1000 * rate + mark.x * 7 + mark.y * 3;
    const animate = reduced ? 0 : Math.sin(phase);
    const lift = reduced ? 0 : Math.cos(phase);
    const size = this.size * scale * (.6 + .4 * inked);
    const px = x + this.size * driftX * animate;
    let py = y + this.size * driftY * lift;
    let turn = animate * .07;
    let spread = 1;
    let height = 1 + .025 * animate;
    let opacity = .88 + .10 * animate;
    if (!reduced) {
      switch (mark.motif) {
        case 'wind':
          spread = .96 + .14 * lift;
          break;
        case 'water':
          spread = 1.02 + .11 * lift;
          height = .92 + .18 * animate;
          break;
        case 'flower': {
          const blossom = ease(clamp((age - .2) * .9, 0, 1));
          spread = .7 + .3 * blossom + .04 * animate;
          break;
        }
        case 'leaf':
          turn = animate * .29;
          break;
        case 'bird':
          height = 1 + .18 * Math.sin(phase * 8);
          break;
        case 'moon':
          py = y + this.size * .34 * (1 - inked);
          turn = 0;
          break;
        case 'rain':
          py = y + this.size * .19 * animate;
          opacity = .78 + .17 * lift;
          break;
        case 'mountain':
          py = y + this.size * .25 * (1 - inked);
          turn = 0;
          break;
        case 'fish':
          turn = animate * .28;
          break;
        case 'ink':
          spread = 1 + .27 * animate;
          break;
      }
    }

    this.place(mark.dot, x, y, 15 + 10 * inked, inked * (1 - opening));
    this.place(mark.image, px, py, size * spread, inked * opening * opacity, turn, height);
  }

  drawLeaves(now, opacity) {
    const wind = this.state.wind;
    const reduced = this.reduced.matches;
    const age = wind ? Math.min(wind.interval_ms * WIND_LEAVES.length,
      wind.elapsed_ms + Math.max(0, now - this.received)) : 0;
    const [rootX, rootY] = this.screen(ROOT);
    const size = clamp(this.size * .52, 29, 45);
    let moving = null;
    for (let i = 0; i < this.leaves.length; i++) {
      const manual = i < HAND_LEAVES.length;
      const offset = i - HAND_LEAVES.length;
      const [x, y] = this.screen(manual ? HAND_LEAVES[i] : WIND_LEAVES[offset]);
      const gathered = manual && this.state.gathered[i];
      const stage = gathered ? (now - (this.gathers.get(i) ?? -10_000)) / 650
        : !manual && wind ? (age - offset * wind.interval_ms) / wind.interval_ms : 0;
      const progress = reduced ? Number(stage >= (manual ? 0 : 1)) : ease(clamp(stage, 0, 1));
      const resting = progress >= 1;
      const height = manual ? 42 : 73;
      const scatter = (i - 2.5) * 7;
      const airborne = Math.sin(progress * Math.PI);
      const pulse = reduced || !manual || gathered ? 1 : 1 + .09 * Math.sin(now / 420 + i * 2);
      const endX = rootX + scatter;
      const endY = rootY + 5 + (i % 3) * 4;
      const px = mix(x, endX, progress);
      const py = mix(y, endY, progress) - airborne * height;
      const readiness = manual || wind ? 1 : .44;
      const leafSize = resting ? .58 : manual ? 1 : .68;
      this.place(this.leaves[i], px, py, size * pulse * leafSize,
        opacity * readiness, i * .8 + airborne * 2);
      if (!manual && stage > 0 && stage < 1 && !reduced) {
        moving = [px, py + 9, Math.atan2(y - endY, endX - x), airborne];
      }
    }
    const sprout = wind ? (reduced ? 1 : ease(clamp(age / 1150, 0, 1))) : 0;
    this.valley.material.uniforms.revival.value = sprout;
    this.sprigs.forEach((sprite, i) => {
      const { left, top, width, height } = this.cover;
      const [u, v] = CROWN[i];
      const sway = reduced ? 0 : Math.sin(now / 700 + i) * .10;
      this.place(sprite, left + u * width, top + v * height, size * (.7 + .95 * sprout),
        sprout * opacity * .91, sway + i * .75 - .8);
    });
    if (moving) {
      const [x, y, angle, strength] = moving;
      this.place(this.breeze, x, y, size * 4.3, opacity * .78 * strength, angle * .55);
    } else {
      this.breeze.visible = false;
    }
  }

  pluck(position) {
    this.plucked = performance.now();
    const AudioContext = window.AudioContext ?? window.webkitAudioContext;
    if (!AudioContext) return;
    this.audio ??= new AudioContext();
    const audio = this.audio;
    audio.resume().then(() => {
      const start = audio.currentTime;
      const pitch = [0, 2, 4, 7, 9, 12, 14, 16, 19][Math.min(8, Math.floor(position * 9))];
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      tone.type = 'triangle';
      tone.frequency.value = 220 * 2 ** (pitch / 12);
      volume.gain.setValueAtTime(.001, start);
      volume.gain.exponentialRampToValueAtTime(.09, start + .012);
      volume.gain.exponentialRampToValueAtTime(.001, start + .56);
      tone.connect(volume).connect(audio.destination);
      tone.start(start);
      tone.stop(start + .58);
    }).catch(() => {});
  }
}
