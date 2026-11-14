import {
  Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial,
  Sprite, SpriteMaterial, SRGBColorSpace, TextureLoader, WebGLRenderer,
} from 'three';
import {
  LINE_Y, clamp, coverFor, distance, ease, fishPoint, ground, inkHeightAt, inkPath,
  inWater, leafPoint, mix, pointOnInk, projectOnInk, riverPoint, terrain,
} from './terrain.js';
import { InkLanding, LANDING_MS } from './ink-landing.js';

const STILL = ['valley', 'valley-before', 'line', 'dot', 'sprig'];
const CELLS = { bird: 6, fish: 6, wind: 4, water: 4, flower: 6, leaf: 4, rain: 4, moon: 4, mountain: 4, ink: 4, bank: 3, droplets: 4, climber: 4 };
const SPRITE_MOTIFS = ['bird', 'fish', 'moon', 'ink'];
const MOTIF_CELS = {
  wind: ['gusts', 'starts', 'at'],
  water: ['ripples', 'starts', 'at'],
  flower: ['plants', 'planted', 'at'],
  rain: ['showers', 'starts', 'at'],
  mountain: ['rocks', 'since', 'at'],
};
const WEATHER_CELS = {
  wind: [2, .112, 16, .003],
  water: [2, .079, 6, .002],
  rain: [1, .104, 20, .038],
};
const CROWN = [[.474, .330], [.594, .247], [.641, .116], [.791, .210], [.894, .164]];
const TAU = Math.PI * 2;
const PATROL_MS = 13_500;

function patrol(mark, index, now) {
  const [x, y] = terrain.perches[index % terrain.perches.length];
  const age = Math.max(0, now - mark.awakened);
  const angle = age / PATROL_MS * TAU + index * 1.7;
  const settle = ease(clamp(age / 2200));
  return [
    mix(mark.x, clamp(x + Math.sin(angle) * .116, .04, .97), settle),
    mix(mark.y, clamp(y + Math.cos(angle) * .068, .075, .76), settle),
  ];
}

function birdRoute(mark, index, now, flight) {
  if (!flight) return patrol(mark, index, now);
  const departure = flight.starts - 1350;
  const home = flight.lands + 1900;
  const from = [flight.from[0], flight.from[1] - .048];
  const to = [flight.to[0], flight.to[1] - .031];
  const segment = (a, b, t, lift) => {
    const p = ease(clamp(t));
    return [mix(a[0], b[0], p), mix(a[1], b[1], p) - Math.sin(p * Math.PI) * lift];
  };
  if (now < flight.starts) return segment(patrol(mark, index, departure), from, (now - departure) / 1350, .052);
  if (now < flight.lands) return segment(from, to, (now - flight.starts) / (flight.lands - flight.starts), .20);
  return segment(to, patrol(mark, index, home), (now - flight.lands) / 1900, .062);
}

async function loadArt() {
  const loader = new TextureLoader();
  const files = [...STILL.map((name) => [name, '/art/' + name + '.webp']),
    ...Object.keys(CELLS).map((name) => [name, '/art/animation/' + name + '.webp'])];
  return Object.fromEntries(await Promise.all(files.map(async ([name, url]) => {
    const image = await loader.loadAsync(url);
    image.colorSpace = SRGBColorSpace;
    return [name, Array.from({ length: CELLS[name] ?? 1 }, (_, frame) => {
      if (frame === 0 && !CELLS[name]) return image;
      const texture = image.clone();
      const count = CELLS[name];
      const inset = .7 / image.image.naturalWidth;
      texture.offset.x = frame / count + inset;
      texture.repeat.x = 1 / count - 2 * inset;
      texture.generateMipmaps = false;
      texture.minFilter = texture.magFilter;
      texture.needsUpdate = true;
      return texture;
    })];
  })));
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
    this.camera = new OrthographicCamera(0, 1, 1, 0, .1, 20);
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
        paper: { value: art['valley-before'][0] },
        tended: { value: art.valley[0] },
        revival: { value: 0 },
        moonlight: { value: 0 },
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
        uniform float moonlight;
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
          vec3 dusk = paint.rgb * vec3(.52, .66, .80) + vec3(.019, .030, .052);
          gl_FragColor = vec4(mix(paint.rgb, dusk, moonlight), edge);
          #include <colorspace_fragment>
        }`,
    }));
    this.scene.add(this.valley);

    this.line = this.sprite('line', 2);
    this.tread = this.art.line[0].clone();
    this.tread.repeat.x = .76;
    this.tread.offset.x = .12;
    this.tread.needsUpdate = true;
    this.steps = [];
    this.climber = this.sprite('climber', 23);
    this.inkSample = this.sprite('ink', 5);
    this.grade = 0;
    this.climbing = false;
    this.walk = { along: 0, goal: 0, facing: 1 };
    this.actors = new Map();
    this.cels = new Map();
    this.landings = new Map();
    this.progress = 0;
    this.target = 0;
    this.state = null;
    this.clock = 0;
    this.received = 0;
    this.lastFrame = performance.now();
    this.tree = 0;
    this.offset = 0;
    this.resize();
    new ResizeObserver(() => this.resize()).observe(host);
    this.renderer.setAnimationLoop((now) => this.draw(now));
  }

  sprite(name, order) {
    const sprite = new Sprite(new SpriteMaterial({
      map: this.art[name][0], transparent: true, depthTest: false, depthWrite: false,
    }));
    sprite.visible = false;
    sprite.renderOrder = order;
    this.scene.add(sprite);
    return sprite;
  }

  cel(name, index, order) {
    const key = name + '/' + index;
    if (!this.cels.has(key)) this.cels.set(key, this.sprite(name, order));
    return this.cels.get(key);
  }

  resize() {
    const { width, height } = this.host.getBoundingClientRect();
    const oldLength = this.inkLength();
    this.width = Math.max(width, 1);
    this.height = Math.max(height, 1);
    this.cover = coverFor(this.width, this.height);
    this.camera.right = this.width;
    this.camera.top = this.height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.width, this.height, false);
    this.path = inkPath(this.width, this.height, ease(this.grade));
    if (oldLength) {
      const scale = this.inkLength() / oldLength;
      this.walk.along *= scale;
      this.walk.goal *= scale;
    }
    this.reframe();
  }

  reframe() {
    const { width, height, left, top, min } = this.cover;
    this.left = clamp(left + this.offset, min, 0);
    this.valley.position.set(this.left + width / 2, this.height - top - height / 2, 0);
    this.valley.scale.set(width, height, 1);
    this.valley.material.uniforms.lineOrigin.value = 1 - (this.height * LINE_Y - top) / height;
    if (this.state) this.draw(performance.now());
    this.onResize?.();
  }

  pan(dx) {
    this.offset = clamp(this.left + dx, this.cover.min, 0) - this.cover.left;
    this.reframe();
  }

  screen([u, v]) {
    return [this.left + u * this.cover.width, this.cover.top + v * this.cover.height];
  }

  normalized(x, y) {
    return [clamp((x - this.left) / this.cover.width), clamp((y - this.cover.top) / this.cover.height)];
  }

  now(time = performance.now()) {
    return this.clock + time - this.received;
  }

  inkLength() {
    if (!this.path) return 0;
    const [left, bottom] = this.path[0];
    const [right, top] = this.path.at(-1);
    return right - left + bottom - top;
  }

  lineY(x) {
    return inkHeightAt(this.path, x);
  }

  movingLineY(x) {
    const y = this.lineY(x);
    if (!this.line.visible) return y;
    const { position, material } = this.line;
    // Screen y grows down while the sprite rotates in world space.
    const swing = this.height - position.y - this.height * LINE_Y - (x - position.x) * Math.tan(material.rotation);
    return y + (1 - this.grade) * swing;
  }

  lineClearance(left, right) {
    const top = this.path.reduce((y, [x, level]) => x >= left && x <= right ? Math.min(y, level) : y, this.lineY(left));
    return top - 13;
  }

  selectClimb(selected) {
    this.climbing = selected;
    if (selected && !this.walk.along && !this.walk.goal) {
      this.walk.along = this.walk.goal = this.inkLength() * .075;
    }
    this.draw(performance.now());
  }

  walkTo(x, y) {
    const hit = projectOnInk(this.path, x, y);
    if (hit.gap > 34) return;
    const total = this.inkLength();
    this.walk.goal = clamp(hit.along, total * .027, total * .973);
  }

  walkBy(direction) {
    const total = this.inkLength();
    this.walk.goal = clamp(this.walk.goal + direction * Math.max(25, this.width * .035), total * .027, total * .973);
  }

  stampInk(x, y) {
    this.inkTouch = { at: [x / this.width, y / this.height], time: performance.now() };
  }

  drawInkLine(time, dt, opening, reduced) {
    const fade = 1 - opening;
    const target = Number(this.climbing && this.target === 0);
    const grade = reduced ? target : this.grade + clamp(target - this.grade, -dt / 490, dt / 490);
    if (grade !== this.grade) {
      const oldLength = this.inkLength();
      this.grade = grade;
      this.path = inkPath(this.width, this.height, ease(grade));
      const scale = this.inkLength() / oldLength;
      this.walk.along *= scale;
      this.walk.goal *= scale;
      if (this.target === 0) this.onLineChange?.();
    }

    const age = this.plucked != null ? Math.max(0, time - this.plucked) / 1000 : 1;
    const swing = reduced ? 0 : Math.sin(age * 27) * Math.max(0, 1 - age * 2);
    this.place(this.line, 'line', 0, this.width / 2, this.height * LINE_Y + 4 * swing,
      this.width * 1.04, fade * (1 - grade), swing * .002, false, clamp(540 / this.width, .32, 1.13));
    this.inkSample.visible = false;
    if (this.inkTouch) {
      const { at: [x, y], time: start } = this.inkTouch;
      const progress = clamp((time - start) / 950);
      this.place(this.inkSample, 'ink', reduced ? 3 : Math.min(3, Math.floor(progress * 7)),
        x * this.width, y * this.height, reduced ? 44 : mix(23, 54, ease(progress)),
        fade * .83 * (1 - ease(clamp((progress - .53) / .47))));
      if (progress === 1 || this.target === 1) this.inkTouch = null;
    }
    if (!grade || fade <= .012) {
      for (const sprite of this.steps) sprite.visible = false;
      this.climber.visible = false;
      return;
    }

    for (let i = 1; i < this.path.length; i++) {
      const [x, y] = this.path[i - 1];
      const [endX, endY] = this.path[i];
      const length = Math.hypot(endX - x, endY - y);
      const riser = x === endX;
      const sprite = (this.steps[i - 1] ??= this.sprite('line', 2));
      const width = length + (riser ? 3 : 1);
      this.place(sprite, 'line', 0, (x + endX) / 2, (y + endY) / 2, width,
        fade * grade, riser ? Math.PI / 2 : 0, false, (riser ? 110 : 185) / width);
      sprite.material.map = this.tread;
    }

    const remaining = this.walk.goal - this.walk.along;
    const moving = Math.abs(remaining) > .7;
    if (moving) this.walk.facing = Math.sign(remaining);
    const stride = dt * clamp(this.width * .00023, .13, .35);
    this.walk.along += reduced ? remaining : clamp(remaining, -stride, stride);
    const [x, y] = pointOnInk(this.path, this.walk.along);
    const size = clamp(this.width * .039, 29, 58);
    const frame = moving && !reduced ? 1 + (Math.floor(time / 135) % 3) : 0;
    this.place(this.climber, 'climber', frame, x, y - size * .668, size,
      fade * grade, 0, this.walk.facing < 0);
  }

  leafAt(at) {
    return this.state.valley?.leaves.some((leaf) =>
      !leaf.nestled && distance(leafPoint(leaf, this.reduced.matches ? leaf.lands : this.now()), at) < .04);
  }

  markAt(x, y) {
    let closest;
    let nearest = Infinity;
    for (const mark of this.state.marks) {
      const sprite = this.drawnMark(mark);
      const [atX, atY] = this.markScreen(mark, sprite);
      const reach = Math.max(18, sprite ? Math.min(sprite.scale.x, sprite.scale.y) * .38 : 0);
      const gap = Math.hypot(x - atX, y - atY);
      if (gap > reach || gap > nearest) continue;
      closest = mark;
      nearest = gap;
    }
    return closest;
  }

  drawnMark(mark) {
    const actor = this.actors.get(mark.id)?.sprite;
    if (actor?.visible) return actor;
    if (mark.motif === 'leaf') {
      const leaf = this.cels.get('leaf/' + this.writtenLeaves.get(mark.id));
      return leaf?.visible ? leaf : null;
    }
    const entry = MOTIF_CELS[mark.motif];
    if (!entry) return null;
    const [group, timestamp, place] = entry;
    let closest = null;
    let gap = Infinity;
    const weather = WEATHER_CELS[mark.motif];
    const target = this.motifPoint(mark);
    this.state.valley?.[group]?.forEach((item, i) => {
      if (item.wild) return;
      const sprite = this.cels.get(mark.motif + '/' + i);
      if (!sprite?.visible) return;
      const distanceFromMark = distance(item[place], target);
      const sameEntry = item[timestamp] === mark.awakened;
      if (weather ? (distanceFromMark > .0001 && !sameEntry) : (!sameEntry && distanceFromMark > .055)) return;
      if (distanceFromMark > gap) return;
      closest = sprite;
      gap = distanceFromMark;
    });
    return closest;
  }

  motifPoint(mark) {
    const at = [mark.x, mark.y];
    if (mark.motif === 'wind') return at;
    const rocks = mark.motif === 'water' ? this.state.valley?.rocks : undefined;
    return mark.motif !== 'flower' && inWater(at, rocks) ? at : ground(at);
  }

  markScreen(mark, sprite = this.drawnMark(mark)) {
    if (sprite) return [sprite.position.x, this.height - sprite.position.y];
    const leafIndex = this.writtenLeaves.get(mark.id);
    const leaf = this.state?.valley?.leaves[leafIndex];
    if (leaf) return this.screen(leafPoint(leaf, this.reduced.matches ? leaf.lands : this.now()));
    return this.screen([mark.x, mark.y]);
  }

  setState(state, edited) {
    const time = performance.now();
    const prior = this.state;
    this.target = state.dimension === 'scroll' ? 1 : 0;
    if (!this.state || this.reduced.matches) {
      this.progress = this.target;
      this.tree = state.valley?.tree_health ?? 0;
    }
    this.clock = state.now;
    this.received = time;
    this.state = state;
    this.writtenLeaves = new Map();
    state.valley?.leaves.forEach((leaf, index) => {
      if (leaf.mark_id) this.writtenLeaves.set(leaf.mark_id, index);
    });
    for (const mark of state.marks) {
      if (this.actors.has(mark.id)) continue;
      this.actors.set(mark.id, {
        dot: this.sprite('dot', 21),
        sprite: this.sprite('ink', 7),
        entered: time,
      });
    }
    if (prior && !this.reduced.matches && this.target === 1) {
      const oldMarks = new Map(prior.marks.map((mark) => [mark.id, mark]));
      for (const mark of state.marks) {
        const old = oldMarks.get(mark.id);
        if (mark.awakened == null || (old?.text === mark.text && old.awakened === mark.awakened)) continue;
        // shortcut: only animate the last six drops at once, batch the textures for denser openings.
        if (this.landings.size >= 6 && !this.landings.has(mark.id)) {
          const [oldId, landing] = this.landings.entries().next().value;
          landing.dispose();
          this.landings.delete(oldId);
        }
        this.landings.get(mark.id)?.dispose();
        const fromLine = prior.dimension === 'line';
        const landing = new InkLanding(this.scene, mark, this.art.ink[2], time + (fromLine ? 140 : 0), fromLine);
        if (edited?.id === mark.id) landing.origin = edited.point;
        this.landings.set(mark.id, landing);
      }
    }
    this.draw(time);
  }

  place(sprite, name, frame, x, y, width, opacity, angle = 0, flip = false, stretch = 1) {
    sprite.visible = opacity > .012 && x > -width && x < this.width + width;
    if (!sprite.visible) return;
    const image = this.art[name][frame].image;
    const height = width * image.naturalHeight * this.art[name].length / image.naturalWidth * stretch;
    sprite.position.set(x, this.height - y, 0);
    sprite.scale.set(width, height, 1);
    sprite.material.rotation = angle;
    sprite.material.opacity = clamp(opacity);
    // SpriteMaterial uses shared atlas coordinates. Mirror the entire sprite in its vertex shader
    // via the signed UV transform while keeping the billboard geometry and world anchor fixed.
    sprite.material.map = flip ? this.flipped(name, frame) : this.art[name][frame];
  }

  flipped(name, frame) {
    const key = name + '/flip/' + frame;
    this.flips ??= new Map();
    if (!this.flips.has(key)) {
      const texture = this.art[name][frame].clone();
      texture.offset.x += texture.repeat.x;
      texture.repeat.x *= -1;
      texture.needsUpdate = true;
      this.flips.set(key, texture);
    }
    return this.flips.get(key);
  }

  paint(name, index, frame, at, width, opacity, order, angle = 0, flip = false, grounded = false) {
    const sprite = this.cel(name, index, order);
    sprite.renderOrder = order;
    const [x, y] = this.screen(at);
    const image = this.art[name][frame].image;
    const offset = grounded ? width * image.naturalHeight * this.art[name].length / image.naturalWidth * .42 : 0;
    this.place(sprite, name, frame, x, y - offset, width, opacity, angle, flip);
  }

  draw(time) {
    const dt = clamp(time - this.lastFrame, 0, 60);
    this.lastFrame = time;
    const reduced = this.reduced.matches;
    this.progress = reduced ? this.target : this.progress + clamp(this.target - this.progress, -dt / 1250, dt / 1250);
    const opening = ease(this.progress);
    const clock = this.now(time);
    this.valley.visible = opening > .001;
    const uniform = this.valley.material.uniforms;
    uniform.opening.value = opening;
    const valley = this.state?.valley;
    const health = valley?.tree_health ?? 0;
    this.tree = reduced ? health : mix(this.tree, health, dt / 320);
    uniform.revival.value = ease(clamp(this.tree * 1.55 - .08));
    const moons = this.state?.marks.filter((mark) => mark.motif === 'moon' && mark.awakened != null) ?? [];
    const moon = moons.at(-1);
    const night = moon ? .70 + .30 * Math.cos(TAU * Math.max(0, clock - moon.awakened) / 48_000) : 0;
    uniform.moonlight.value = moon ? night * .84 * ease(clamp((clock - moon.awakened) / 2200)) : 0;

    this.drawInkLine(time, dt, opening, reduced);
    for (const sprite of this.cels.values()) sprite.visible = false;
    const reveal = clamp((opening - .28) / .72);
    if (valley && reveal > .001) this.drawValley(valley, clock, reveal, reduced);
    for (const [i, mark] of (this.state?.marks ?? []).entries()) this.drawMark(mark, i, time, clock, opening, reveal, reduced);
    this.drawLandings(time, opening);
    this.renderer.render(this.scene, this.camera);
  }

  drawLandings(time, opening) {
    for (const [id, landing] of this.landings) {
      if (this.reduced.matches || this.target === 0 || time - landing.started >= LANDING_MS) {
        landing.dispose();
        this.landings.delete(id);
        continue;
      }
      // The transition samples the real sequence frame at its current world position.
      landing.draw(this, this.drawnMark(landing.mark), time, opening);
    }
  }

  drawValley(valley, now, alpha, reduced) {
    const width = this.cover.width;
    const seconds = now / 1000;
    for (const [i, patch] of valley.moisture.entries()) {
      const wet = ease(clamp((now - patch.since) / 900));
      this.paint('bank', i, 0, patch.at, width * (.112 + .025 * patch.amount), alpha * (.35 + .37 * patch.amount) * wet, 1);
      this.paint('bank', 90 + i, 1, patch.at, width * .062, alpha * patch.amount * wet * .88, 10, 0, false, true);
      if (distance(patch.at, terrain.root) > .072 && inWater([patch.at[0] - .064, patch.at[1]], valley.rocks)) {
        this.paint('bank', 180 + i, 2, patch.at, width * .084, alpha * patch.amount * wet * .58, 2);
      }
    }

    for (const [i, rock] of valley.rocks.entries()) {
      const frame = reduced ? 3 : Math.floor(clamp((now - rock.since) / 320, 0, 3));
      this.paint('mountain', i, frame, rock.at, width * .124, alpha, 11, 0, false, true);
      if (rock.in_water) {
        const downstream = [rock.at[0] + .016, rock.at[1] + .016];
        this.paint('water', 140 + i, reduced ? 2 : Math.floor(seconds * 3 + i) % 4,
          downstream, width * .084, alpha * .42, 4);
      }
    }

    for (const [i, plant] of valley.plants.entries()) {
      const remaining = plant.open_at == null ? Infinity : plant.open_at - now;
      let stage = reduced ? (remaining <= 0 ? 3 : 0) : Math.floor(clamp(3 - remaining / 480, 0, 3));
      const breeze = !reduced && valley.gusts.some((gust) => now < gust.until && distance(gust.at, plant.at) < .23);
      if (breeze && stage === 3) stage = [3, 4, 3, 5][Math.floor(seconds * 8 + i) % 4];
      const enter = reduced ? 1 : ease(clamp((now - plant.planted) / 620));
      this.paint('flower', i, stage, plant.at, width * (plant.wild ? .055 : .069), alpha * enter, 13, 0, false, true);
    }

    for (const [i, leaf] of valley.leaves.entries()) {
      const flying = now >= leaf.moves && now < leaf.lands;
      const at = leafPoint(leaf, reduced ? leaf.lands : now);
      const forming = this.landings.has(leaf.mark_id) && now - leaf.moves < LANDING_MS * .7;
      const frame = flying && !reduced && !forming ? Math.floor((now - leaf.moves) / 118 + i) % 4 : i % 3 === 1 ? 2 : 0;
      const turn = flying && !reduced ? .55 * Math.sin(seconds * 4 + i) + i * .43 : i * 1.37;
      const size = leaf.mark_id ? Math.max(leaf.nestled ? 47 : 62, width * (leaf.nestled ? .033 : .052))
        : width * (leaf.nestled ? .020 : .032);
      this.paint('leaf', i, frame, at, size, alpha * .94, flying ? 17 : 8, turn);
    }

    for (const [i, twig] of CROWN.entries()) {
      const bend = reduced ? 0 : Math.sin(seconds * 2.2 + i) * .11;
      this.paint('sprig', i, 0, twig, width * .052, alpha * this.tree * .75, 5, bend + i * .7);
    }

    for (const [i, gust] of valley.gusts.entries()) {
      const t = clamp((now - gust.starts) / (gust.until - gust.starts));
      if (t === 1) continue;
      const angle = Math.atan2(gust.at[1] - gust.to[1], (gust.to[0] - gust.at[0]) * 1.5);
      const at = [mix(gust.at[0], gust.to[0], t) + (gust.at[0] === gust.to[0] ? .06 * t : 0),
        mix(gust.at[1], gust.to[1], t) - Math.sin(t * Math.PI) * .042];
      const strength = reduced ? (t < .75 ? .48 : 0) : Math.sin(t * Math.PI) * .83;
      this.paint('wind', i, reduced ? 2 : Math.floor(t * 8) % 4, at, width * .206, alpha * strength, 16, angle);
    }

    for (const [i, rain] of valley.showers.entries()) {
      const t = clamp((now - rain.starts) / (rain.until - rain.starts));
      if (t === 1) continue;
      const [x, y] = rain.at;
      this.paint('rain', i, reduced ? 1 : Math.floor(seconds * 7) % 4, [x, y - .155],
        width * .177, alpha * Math.min(.43, Math.sin(Math.PI * t) * 1.7), 20);
      this.paint('droplets', i, reduced ? 1 : Math.floor(seconds * 12) % 4, [x, y - .061],
        width * .084, alpha * Math.min(.83, Math.sin(Math.PI * t) * 1.8), 20);
      if (inWater(rain.at, valley.rocks)) this.paint('water', 80 + i, reduced ? 2 : Math.floor(seconds * 5) % 4,
        rain.at, width * .09, alpha * .50, 6);
    }

    for (const [i, ripple] of valley.ripples.entries()) {
      const t = clamp((now - ripple.starts) / 1800);
      this.paint('water', i, reduced ? 2 : Math.floor(clamp(t * 4, 0, 3)), ripple.at,
        width * (.067 + t * .048), alpha * (1 - t) * .85, 6);
    }

    if (!reduced) {
      for (let i = 0; i < 4; i++) {
        const y = .68 + i * .075;
        const [x, w] = riverPoint(y);
        const at = [x + Math.sin(seconds * .9 + i) * w * .31, y];
        if (inWater(at, valley.rocks)) this.paint('water', 60 + i, Math.floor(seconds * 2.2 + i) % 4,
          at, width * (.048 + i * .008), alpha * (.19 + Math.sin(seconds * 1.6 + i) * .13), 3);
      }
    }
  }
  drawMark(mark, index, time, now, opening, reveal, reduced) {
    const actor = this.actors.get(mark.id);
    const ink = reduced ? 1 : ease(clamp((time - actor.entered) / 550));
    const [px, py] = this.screen([mark.x, mark.y]);
    const [endX, endY] = mark.motif === 'leaf' ? this.markScreen(mark) : [px, py];
    const lineX = (mark.line_x ?? mark.x) * this.width;
    const x = mix(lineX, endX, opening);
    const y = mix(this.movingLineY(lineX), endY, opening);
    this.place(actor.dot, 'dot', 0, x, y, mix(16 + 7 * ink, 11, opening), ink * (1 - ease(clamp(opening / .32))));
    actor.sprite.visible = false;
    if (mark.awakened == null || reveal <= .001 || !this.state.valley) return;

    const age = Math.max(0, now - mark.awakened) / 1000;
    const alpha = reveal * (reduced ? 1 : ease(clamp(age * 1.8)));
    const width = this.cover.width;
    const valley = this.state.valley;
    if (!SPRITE_MOTIFS.includes(mark.motif)) {
      const resting = WEATHER_CELS[mark.motif];
      if (resting && !this.drawnMark(mark)) {
        const [frame, size, order, lift] = resting;
        const wave = reduced ? 0 : Math.sin(age * 1.3 + index);
        const [originX, originY] = this.screen(this.motifPoint(mark));
        actor.sprite.renderOrder = order;
        this.place(actor.sprite, mark.motif, frame, originX + wave * width * .004,
          originY - width * lift, width * size, alpha * (.49 + wave * .06));
      }
      return;
    }
    if (mark.motif === 'fish') {
      const phase = reduced ? index : age * .54 + index * 1.2;
      const center = clamp(mark.y, .687, .885);
      const depth = .091 + Math.sin(phase) * .067;
      const y = clamp(center + Math.sin(phase) * .093, .60, .975);
      const lane = Math.cos(phase * .82) * .57;
      const at = fishPoint(y, lane, valley.rocks);
      if (!at) return;
      const next = fishPoint(clamp(y + Math.cos(phase) * .007, .60, .975), lane, valley.rocks) ?? at;
      const [x, sy] = this.screen(at);
      const facing = next[0] - at[0];
      const angle = clamp(Math.atan2(at[1] - next[1], Math.max(.001, Math.abs(facing) * 1.5)), -.65, .65);
      actor.sprite.renderOrder = 3;
      this.place(actor.sprite, 'fish', reduced ? 1 : Math.floor(age * 12) % 6,
        x, sy, width * (.038 + at[1] * .038), alpha * (.53 + depth), angle, facing < 0);
      if (!reduced) this.paint('water', 200 + index, Math.floor(age * 3) % 4,
        at, width * .048, alpha * .27, 6);
      return;
    }

    if (mark.motif === 'bird') {
      const firstBird = this.state.marks.find((other) => other.motif === 'bird');
      const flight = firstBird === mark ? valley.flights.at(-1) : null;
      const perch = terrain.perches[index % terrain.perches.length];
      const at = reduced ? perch : birdRoute(mark, index, now, flight);
      const next = reduced ? perch : birdRoute(mark, index, now + 50, flight);
      const right = next[0] >= at[0];
      const carrying = !reduced && flight && now >= flight.starts && now < flight.lands - 100;
      const glide = carrying ? now > flight.starts + 650 && now < flight.lands - 720
        : !flight && Math.sin(age * .46 + index) > .54;
      const [x, y] = this.screen(at);
      const frame = reduced || glide ? 2 : Math.floor(age * 14) % 6;
      actor.sprite.renderOrder = 18;
      this.place(actor.sprite, 'bird', frame, x, y, width * (.050 + at[1] * .040), alpha * .94,
        clamp(Math.atan2(at[1] - next[1], Math.max(.006, Math.abs(next[0] - at[0]) * 1.5)), -.32, .32), !right);
      if (carrying) this.paint('leaf', 100 + index, 0, [at[0] + (right ? .013 : -.013), at[1] + .009],
        width * .010, alpha, 19, .7);
      return;
    }

    const moon = mark.motif === 'moon';
    const t = reduced ? 1 : clamp(age / (moon ? 1.9 : 1.45));
    const name = moon ? 'moon' : 'ink';
    const frame = moon ? (reduced ? 3 : Math.floor(age * .9) % 4) : Math.floor(t * 3);
    actor.sprite.renderOrder = moon ? 4 : 7;
    this.place(actor.sprite, name, frame, px, py, width * (moon ? .092 : .039),
      alpha * (moon ? .87 : .63));
    if (moon && !reduced) {
      const y = .91;
      const [x, half] = riverPoint(y);
      const at = [clamp(mark.x, x - half * .55, x + half * .55), y];
      if (inWater(at, valley.rocks)) this.paint('water', 350 + index, Math.floor(age * 2) % 4, at,
        width * .096, reveal * (.34 + .12 * Math.sin(age * 2)), 5);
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
