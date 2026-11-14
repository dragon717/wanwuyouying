use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

pub type Point = [f64; 2];

#[derive(Deserialize)]
pub struct Terrain {
    river: Vec<[f64; 3]>,
    stones: Vec<[f64; 4]>,
    pub root: Point,
    pub meadow: Vec<Point>,
    pub seedbeds: Vec<Point>,
    pub leaves: Vec<Point>,
}

pub static TERRAIN: LazyLock<Terrain> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../client/public/valley.json")).expect("valid valley map")
});

pub fn distance(a: Point, b: Point) -> f64 {
    ((a[0] - b[0]) * 1.5).hypot(a[1] - b[1])
}

pub fn river_point(y: f64) -> Point {
    let first = TERRAIN.river[0];
    let last = TERRAIN.river[TERRAIN.river.len() - 1];
    let y = y.clamp(first[0], last[0]);
    let pair = TERRAIN
        .river
        .windows(2)
        .find(|pair| y <= pair[1][0])
        .unwrap();
    let [a, b] = [pair[0], pair[1]];
    let t = (y - a[0]) / (b[0] - a[0]);
    [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

pub fn in_water([x, y]: Point) -> bool {
    if y < TERRAIN.river[0][0] {
        return false;
    }
    let [center, half_width] = river_point(y);
    (x - center).abs() < half_width && !on_stone([x, y])
}

pub fn on_bank([x, y]: Point) -> bool {
    y >= 0.57 && x >= 0.20 && !in_water([x, y]) && !on_stone([x, y])
}

fn on_stone([x, y]: Point) -> bool {
    TERRAIN
        .stones
        .iter()
        .any(|[sx, sy, w, h]| ((x - sx) / w).powi(2) + ((y - sy) / h).powi(2) < 1.0)
}

pub fn ground(point: Point) -> Point {
    if on_bank(point) {
        return point;
    }
    let [x, y] = point;
    if y >= 0.57 {
        let [center, width] = river_point(y);
        let bank_x = (center + width + 0.016).min(0.973);
        if on_bank([bank_x, y]) && (x - bank_x).abs() < 0.19 {
            return [bank_x, y];
        }
    }
    *TERRAIN
        .meadow
        .iter()
        .min_by(|a, b| distance(**a, point).total_cmp(&distance(**b, point)))
        .unwrap()
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub struct Moisture {
    pub at: Point,
    pub amount: f64,
    pub since: u64,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub struct Plant {
    pub at: Point,
    pub planted: u64,
    pub open_at: Option<u64>,
    pub wild: bool,
    #[serde(default)]
    pub seed_taken: bool,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub struct SeedFlight {
    pub from: Point,
    pub to: Point,
    pub starts: u64,
    pub lands: u64,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Leaf {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mark_id: Option<String>,
    pub at: Point,
    pub source: Point,
    pub target: Point,
    pub moves: u64,
    pub lands: u64,
    pub nestled: bool,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub struct Gust {
    pub at: Point,
    pub to: Point,
    pub starts: u64,
    pub until: u64,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub struct Rainfall {
    pub at: Point,
    pub starts: u64,
    pub until: u64,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub struct Rock {
    pub at: Point,
    pub since: u64,
    pub in_water: bool,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub struct Ripple {
    pub at: Point,
    pub starts: u64,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Valley {
    pub moisture: Vec<Moisture>,
    pub plants: Vec<Plant>,
    pub leaves: Vec<Leaf>,
    pub gusts: Vec<Gust>,
    pub showers: Vec<Rainfall>,
    pub flights: Vec<SeedFlight>,
    pub rocks: Vec<Rock>,
    pub ripples: Vec<Ripple>,
    pub tree_health: f64,
    pub breeze_since: Option<u64>,
    pub next_breeze: Option<u64>,
    pub next_leaf: Option<u64>,
    pub next_change: Option<u64>,
}

const RAIN_MS: u64 = 5_800;
const GUST_MS: u64 = 3_400;
const NATURAL_LEAF_LIMIT: usize = 36;

impl Valley {
    pub fn new(now: u64, gathered: [bool; 3], tended: bool) -> Self {
        let mut valley = Self {
            tree_health: if tended {
                1.0
            } else {
                0.11 * gathered.iter().filter(|&&v| v).count() as f64
            },
            breeze_since: tended.then_some(now),
            next_breeze: tended.then_some(now + 4_000),
            next_leaf: Some(now + 11_000),
            ..Self::default()
        };
        for (i, &at) in TERRAIN.leaves.iter().enumerate() {
            let nestled = tended || gathered.get(i).copied().unwrap_or(false);
            let at = if nestled { Self::root_leaf(i) } else { at };
            valley.leaves.push(Leaf {
                mark_id: None,
                at,
                source: at,
                target: at,
                moves: now,
                lands: now,
                nestled,
            });
        }
        valley.plant(TERRAIN.meadow[0], now, true);
        valley.refresh_schedule(now);
        valley
    }

    pub fn has_wind(&self, at: Point, now: u64) -> bool {
        self.gusts
            .iter()
            .any(|gust| gust.at == at && gust.until > now)
    }

    pub fn has_rain(&self, at: Point, now: u64) -> bool {
        self.showers
            .iter()
            .any(|rain| rain.at == Self::rain_impact(at) && rain.until > now)
    }

    fn rain_impact(at: Point) -> Point {
        if in_water(at) { at } else { ground(at) }
    }

    pub fn wet(&mut self, at: Point, amount: f64, now: u64) {
        let at = ground(at);
        if let Some(patch) = self
            .moisture
            .iter_mut()
            .find(|patch| distance(patch.at, at) < 0.065)
        {
            patch.amount = (patch.amount + amount).min(1.0);
        } else if self.moisture.len() < 48 {
            self.moisture.push(Moisture {
                at,
                amount,
                since: now,
            });
        }
        let reach = distance(at, TERRAIN.root);
        if reach < 0.175 {
            self.feed_tree(amount * (1.0 - 2.7 * reach), now);
        }
    }

    pub fn plant(&mut self, at: Point, now: u64, wild: bool) {
        if self.plants.len() < 48
            && self
                .plants
                .iter()
                .all(|plant| distance(plant.at, at) > 0.039)
            && self.rocks.iter().all(|rock| distance(rock.at, at) > 0.048)
        {
            self.plants.push(Plant {
                at,
                planted: now,
                open_at: None,
                wild,
                seed_taken: false,
            });
        }
    }

    fn feed_tree(&mut self, amount: f64, now: u64) {
        self.tree_health = (self.tree_health + amount).min(1.0);
        if self.tree_health >= 0.56 && self.breeze_since.is_none() {
            self.breeze_since = Some(now);
            self.next_breeze = Some(now + 4_200);
            self.next_leaf = Some(now + 8_000);
        }
    }

    pub fn add_leaf(&mut self, id: &str, at: Point, now: u64) {
        let mut target = if in_water(at) {
            let y = (at[1] + 0.10).min(0.98);
            let [center, width] = river_point(y);
            ground([center + width + 0.018, y])
        } else {
            ground(at)
        };
        target[0] = target[0].clamp(0.018, 0.982);
        let [landing_x, landing_y] = target;
        target = std::iter::once(target)
            .chain((1..=12).map(|n| {
                let angle = n as f64 * 2.399_96;
                let radius = 0.024 * (n as f64).sqrt();
                [
                    (landing_x + angle.cos() * radius).clamp(0.018, 0.982),
                    (landing_y + angle.sin() * radius).clamp(0.022, 0.978),
                ]
            }))
            .find(|&point| {
                on_bank(point)
                    && self
                        .leaves
                        .iter()
                        .all(|leaf| distance(leaf.target, point) >= 0.038)
            })
            .unwrap_or(target);
        self.leaves.push(Leaf {
            mark_id: Some(id.to_owned()),
            at: target,
            source: at,
            target,
            moves: now,
            lands: now + 2_700,
            nestled: false,
        });
    }

    fn root_leaf(index: usize) -> Point {
        let phase = index as f64 * 2.399_96;
        let radius = 0.012 + (index % 8) as f64 * 0.0022;
        [
            TERRAIN.root[0] + phase.cos() * radius,
            TERRAIN.root[1] + phase.sin() * radius * 0.48,
        ]
    }

    fn resting_target(&self, index: usize) -> Point {
        if self.leaves[index].mark_id.is_none() {
            return Self::root_leaf(index);
        }
        let [x, y] = Self::root_leaf(index);
        let [root_x, root_y] = TERRAIN.root;
        [root_x + (x - root_x) * 2.6, root_y + (y - root_y) * 2.6]
    }

    pub fn leaf_position(leaf: &Leaf, now: u64) -> Point {
        let duration = leaf.lands.saturating_sub(leaf.moves);
        let t = if duration == 0 {
            1.0
        } else {
            (now.saturating_sub(leaf.moves) as f64 / duration as f64).min(1.0)
        };
        let t = t * t * (3.0 - 2.0 * t);
        [
            leaf.source[0] + (leaf.target[0] - leaf.source[0]) * t,
            leaf.source[1] + (leaf.target[1] - leaf.source[1]) * t
                - (t * std::f64::consts::PI).sin() * 0.037,
        ]
    }

    fn lift_leaf(&mut self, index: usize, target: Point, now: u64, duration: u64) {
        let leaf = &mut self.leaves[index];
        leaf.source = Self::leaf_position(leaf, now);
        leaf.target = target;
        leaf.moves = now;
        leaf.lands = now + duration;
        leaf.nestled = false;
    }

    pub fn stir(&mut self, at: Point, to: Point, now: u64) {
        let radius = 0.151;
        let direction = [to[0] - at[0], to[1] - at[1]];
        let aim_at_root = distance(to, TERRAIN.root) < 0.106;
        self.gusts.push(Gust {
            at,
            to,
            starts: now,
            until: now + GUST_MS,
        });
        if self.gusts.len() > 12 {
            self.gusts.remove(0);
        }
        for i in 0..self.leaves.len() {
            let leaf = &self.leaves[i];
            let pos = Self::leaf_position(leaf, now);
            if leaf.nestled || distance(pos, at) > radius {
                continue;
            }
            let toward_root = aim_at_root || distance(at, TERRAIN.root) < 0.10;
            let target = if toward_root {
                self.resting_target(i)
            } else {
                ground([
                    (pos[0] + direction[0] * 0.74).clamp(0.01, 0.99),
                    (pos[1] + direction[1] * 0.74).clamp(0.57, 0.98),
                ])
            };
            self.lift_leaf(i, target, now, 1_080 + i as u64 * 24);
        }
    }

    pub fn rain(&mut self, at: Point, now: u64) {
        let at = Self::rain_impact(at);
        self.showers.push(Rainfall {
            at,
            starts: now,
            until: now + RAIN_MS,
        });
        if self.showers.len() > 8 {
            self.showers.remove(0);
        }
    }

    pub fn raise(&mut self, at: Point, now: u64) {
        let at = if in_water(at) { at } else { ground(at) };
        if self.rocks.len() < 24
            && self.rocks.iter().all(|rock| distance(rock.at, at) > 0.051)
            && self
                .plants
                .iter()
                .all(|plant| distance(plant.at, at) > 0.043)
        {
            self.rocks.push(Rock {
                at,
                since: now,
                in_water: in_water(at),
            });
        }
    }

    pub fn ripple(&mut self, at: Point, now: u64) {
        self.ripples.push(Ripple { at, starts: now });
        if self.ripples.len() > 20 {
            self.ripples.remove(0);
        }
    }

    pub fn touch(&mut self, at: Point, now: u64) -> bool {
        let mut changed = false;
        if let Some(i) = self
            .leaves
            .iter()
            .position(|leaf| !leaf.nestled && distance(Self::leaf_position(leaf, now), at) < 0.04)
        {
            self.lift_leaf(i, self.resting_target(i), now, 1_300);
            changed = true;
        }
        if self.open_water(at) {
            self.ripple(at, now);
            changed = true;
        }
        if changed {
            self.refresh_schedule(now);
        }
        changed
    }

    pub fn open_water(&self, at: Point) -> bool {
        in_water(at)
            && !self
                .rocks
                .iter()
                .any(|rock| rock.in_water && distance(rock.at, at) < 0.035)
    }

    fn is_wet(&self, at: Point) -> bool {
        (0.60..=0.97).contains(&at[1]) && {
            let [center, width] = river_point(at[1]);
            ((at[0] - center).abs() - width).abs() < 0.031
        } || self
            .moisture
            .iter()
            .any(|patch| distance(patch.at, at) < 0.121 && patch.amount >= 0.19)
    }

    pub fn advance(&mut self, now: u64, has_bird: bool) {
        for i in 0..self.leaves.len() {
            let leaf = &mut self.leaves[i];
            if leaf.lands > now || leaf.source == leaf.target {
                continue;
            }
            leaf.at = leaf.target;
            leaf.source = leaf.target;
            let root_reach = if leaf.mark_id.is_some() { 0.14 } else { 0.05 };
            if !leaf.nestled && distance(leaf.at, TERRAIN.root) < root_reach {
                leaf.nestled = true;
                self.feed_tree(0.12, now);
            }
        }
        let finished: Vec<_> = self
            .showers
            .iter()
            .filter(|rain| rain.until <= now)
            .copied()
            .collect();
        self.showers.retain(|rain| rain.until > now);
        for rain in finished {
            self.wet(rain.at, 0.67, rain.until);
        }
        self.gusts.retain(|gust| gust.until > now);
        self.ripples.retain(|ripple| now < ripple.starts + 1_800);

        let seeds: Vec<_> = self
            .flights
            .iter()
            .filter(|flight| flight.lands <= now)
            .copied()
            .collect();
        self.flights.retain(|flight| flight.lands + 1_900 > now);
        for seed in seeds {
            if self
                .plants
                .iter()
                .all(|plant| distance(plant.at, seed.to) > 0.039)
                && self
                    .rocks
                    .iter()
                    .all(|rock| distance(rock.at, seed.to) > 0.048)
            {
                self.wet(seed.to, 0.25, seed.lands);
                self.plant(seed.to, seed.lands, true);
            }
        }

        for i in 0..self.plants.len() {
            let plant = self.plants[i];
            if plant.open_at.is_none() && (self.is_wet(plant.at) || plant.wild && i == 0) {
                self.plants[i].open_at =
                    Some(now.max(plant.planted) + if plant.wild { 2_100 } else { 1_500 });
            }
        }
        if has_bird && self.flights.is_empty() && self.plants.len() < 48 {
            if let Some(i) = self.plants.iter().position(|plant| {
                !plant.seed_taken && plant.open_at.is_some_and(|opened| now >= opened + 900)
            }) {
                let from = self.plants[i].at;
                if let Some(&to) = TERRAIN.seedbeds.iter().find(|&&bed| {
                    distance(bed, from) > 0.17
                        && self
                            .plants
                            .iter()
                            .all(|plant| distance(plant.at, bed) > 0.069)
                        && self.rocks.iter().all(|rock| distance(rock.at, bed) > 0.048)
                }) {
                    self.plants[i].seed_taken = true;
                    self.flights.push(SeedFlight {
                        from,
                        to,
                        starts: now + 1_350,
                        lands: now + 4_950,
                    });
                }
            }
        }

        if let Some(i) = self
            .leaves
            .iter()
            .position(|leaf| !leaf.nestled && leaf.lands <= now)
        {
            if self.breeze_since.is_some() && self.next_breeze.is_none() {
                self.next_breeze = Some(now + 2_700);
            }
            if self.next_breeze.is_some_and(|due| now >= due) {
                let at = self.leaves[i].at;
                self.lift_leaf(i, self.resting_target(i), now, 2_700);
                self.gusts.push(Gust {
                    at,
                    to: TERRAIN.root,
                    starts: now,
                    until: now + 3_000,
                });
                self.next_breeze = Some(now + 5_400);
            }
        } else if self.next_breeze.is_some_and(|due| now >= due) {
            self.next_breeze = None;
        }
        if self.next_leaf.is_some_and(|due| now >= due) {
            let natural = self.leaves.iter().filter(|leaf| leaf.mark_id.is_none());
            let count = natural.clone().count();
            let spare = natural.filter(|leaf| !leaf.nestled).count();
            let grows = spare < 8 && count < NATURAL_LEAF_LIMIT;
            if grows {
                let i = count;
                let mut at = TERRAIN.leaves[i % TERRAIN.leaves.len()];
                at[0] += (i as f64 * 2.4).cos() * 0.026;
                at[1] += (i as f64 * 2.4).sin() * 0.021;
                let at = ground(at);
                let source = [at[0].max(0.61), 0.30 + (i % 4) as f64 * 0.031];
                self.leaves.push(Leaf {
                    mark_id: None,
                    at,
                    source,
                    target: at,
                    moves: now,
                    lands: now + 3_600,
                    nestled: false,
                });
            }
            self.next_leaf = (count + usize::from(grows) < NATURAL_LEAF_LIMIT).then_some(
                now + if self.breeze_since.is_some() {
                    11_000
                } else {
                    19_000
                },
            );
        }
        self.refresh_schedule(now);
    }

    pub fn refresh_schedule(&mut self, now: u64) {
        self.next_change = self
            .next_leaf
            .into_iter()
            .chain(self.next_breeze)
            .chain(self.leaves.iter().map(|leaf| leaf.lands))
            .chain(self.showers.iter().map(|rain| rain.until))
            .chain(self.gusts.iter().map(|gust| gust.until))
            .chain(self.ripples.iter().map(|ripple| ripple.starts + 1_800))
            .chain(
                self.plants
                    .iter()
                    .filter_map(|plant| plant.open_at.map(|time| time + 900)),
            )
            .chain(self.flights.iter().map(|flight| flight.lands))
            .chain(self.flights.iter().map(|flight| flight.lands + 1_900))
            .filter(|&time| time > now)
            .min();
    }
}
