use crate::valley::{Point, Valley, ground, river_point};
use serde::{Deserialize, Serialize};

const LINE_Y: f64 = 0.53;

#[derive(Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Dimension {
    #[default]
    Line,
    Scroll,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Motif {
    Wind,
    Water,
    Flower,
    Leaf,
    Bird,
    Moon,
    Rain,
    Mountain,
    Fish,
    Ink,
}

impl Motif {
    fn from_text(text: &str) -> Self {
        // shortcut: a small local vocabulary, extend when new painted motifs are added.
        use Motif::*;
        const TERMS: &[(&str, Motif)] = &[
            ("山风", Wind),
            ("山風", Wind),
            ("山茶", Flower),
            ("水仙", Flower),
            ("雨燕", Bird),
            ("桂花", Flower),
            ("月光", Moon),
            ("流水", Water),
            ("微风", Wind),
            ("微風", Wind),
            ("风", Wind),
            ("風", Wind),
            ("水", Water),
            ("溪", Water),
            ("河", Water),
            ("浪", Water),
            ("花", Flower),
            ("梅", Flower),
            ("荷", Flower),
            ("桃", Flower),
            ("叶", Leaf),
            ("葉", Leaf),
            ("银杏", Leaf),
            ("銀杏", Leaf),
            ("鸟", Bird),
            ("鳥", Bird),
            ("燕", Bird),
            ("鹤", Bird),
            ("鶴", Bird),
            ("月", Moon),
            ("雨", Rain),
            ("山", Mountain),
            ("岭", Mountain),
            ("嶺", Mountain),
            ("鱼", Fish),
            ("魚", Fish),
            ("鲤", Fish),
            ("鯉", Fish),
        ];
        const ENGLISH: &[(&str, Motif)] = &[
            ("wind", Wind),
            ("breeze", Wind),
            ("water", Water),
            ("river", Water),
            ("flower", Flower),
            ("blossom", Flower),
            ("leaf", Leaf),
            ("leaves", Leaf),
            ("bird", Bird),
            ("swallow", Bird),
            ("moon", Moon),
            ("rain", Rain),
            ("mountain", Mountain),
            ("fish", Fish),
            ("koi", Fish),
        ];

        text.char_indices()
            .find_map(|(index, _)| {
                TERMS
                    .iter()
                    .find(|(term, _)| text[index..].starts_with(term))
                    .map(|(_, motif)| *motif)
            })
            .or_else(|| {
                text.split(|c: char| !c.is_ascii_alphabetic())
                    .find_map(|word| {
                        ENGLISH
                            .iter()
                            .find(|(term, _)| word.eq_ignore_ascii_case(term))
                            .map(|(_, motif)| *motif)
                    })
            })
            .unwrap_or(Ink)
    }
}

#[derive(Clone, Deserialize, Serialize)]
struct Mark {
    id: String,
    text: String,
    x: f64,
    y: f64,
    motif: Motif,
    #[serde(default)]
    awakened: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    line_x: Option<f64>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct World {
    dimension: Dimension,
    marks: Vec<Mark>,
    #[serde(default, skip_serializing)]
    gathered: [bool; 3],
    #[serde(default, skip_serializing)]
    wind_started_at_ms: Option<u64>,
    #[serde(default)]
    valley: Option<Valley>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Event {
    Unroll,
    RollUp,
    Write {
        id: String,
        text: String,
        x: f64,
        y: f64,
        #[serde(default)]
        line_x: Option<f64>,
    },
    Stir {
        x: f64,
        y: f64,
        to: Point,
    },
    Wake {
        id: String,
    },
    Touch {
        x: f64,
        y: f64,
    },
}

#[derive(Serialize)]
pub struct Snapshot<'a> {
    #[serde(flatten)]
    world: &'a World,
    now: u64,
}

impl World {
    pub fn snapshot(&self, now: u64) -> Snapshot<'_> {
        Snapshot { world: self, now }
    }

    pub fn advance(&mut self, now: u64) -> bool {
        if self.dimension == Dimension::Scroll && self.valley.is_none() {
            self.open_valley(now);
            return true;
        }
        let has_bird = self.has(Motif::Bird);
        let Some(valley) = &mut self.valley else {
            return false;
        };
        if valley.next_change.is_some_and(|due| due <= now) {
            valley.advance(now, has_bird);
            return true;
        }
        false
    }

    pub fn apply(&mut self, event: Event, now: u64) -> Result<bool, &'static str> {
        match event {
            Event::Unroll => {
                if self.dimension == Dimension::Scroll {
                    return Ok(false);
                }
                self.dimension = Dimension::Scroll;
                self.open_valley(now);
                Ok(true)
            }
            Event::RollUp => {
                Ok(std::mem::replace(&mut self.dimension, Dimension::Line) != Dimension::Line)
            }
            Event::Write {
                id,
                text,
                x,
                y,
                line_x,
            } => {
                let text = text.trim();
                if text.is_empty()
                    || text.chars().count() > 32
                    || text.chars().any(char::is_control)
                {
                    return Err("请写 1 至 32 个字。");
                }
                validate([x, y])?;
                if line_x.is_some_and(|position| !(0.0..=1.0).contains(&position)) {
                    return Err("这一笔的位置无效。");
                }
                if id.len() != 36 || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
                    return Err("这一笔的编号无效。");
                }
                if let Some(previous) = self.marks.iter().find(|mark| mark.id == id) {
                    let same_y =
                        previous.y == y || previous.line_x.is_none() && previous.y == LINE_Y;
                    return if previous.text == text
                        && previous.x == x
                        && same_y
                        && previous.line_x == line_x
                    {
                        Ok(false)
                    } else {
                        Err("这一笔的编号已使用。")
                    };
                }
                if self.marks.len() >= 128 {
                    return Err("这幅画卷已经落满墨迹。");
                }
                let y = if self.dimension == Dimension::Line && line_x.is_none() {
                    LINE_Y
                } else {
                    y
                };
                self.marks.push(Mark {
                    id,
                    text: text.to_owned(),
                    x,
                    y,
                    motif: Motif::from_text(text),
                    awakened: None,
                    line_x,
                });
                if self.dimension == Dimension::Scroll {
                    self.open_valley(now);
                }
                Ok(true)
            }
            Event::Stir { x, y, to } => {
                validate([x, y])?;
                validate(to)?;
                if let Some(valley) = self
                    .valley
                    .as_mut()
                    .filter(|_| self.dimension == Dimension::Scroll)
                {
                    valley.stir([x, y], to, now);
                    valley.refresh_schedule(now);
                    return Ok(true);
                }
                Ok(false)
            }
            Event::Wake { id } => {
                if self.dimension != Dimension::Scroll {
                    return Ok(false);
                }
                let Some(mark) = self.marks.iter().find(|mark| mark.id == id) else {
                    return Ok(false);
                };
                if !matches!(mark.motif, Motif::Wind | Motif::Water | Motif::Rain) {
                    return Ok(false);
                }
                let at = [mark.x, mark.y];
                let has_bird = self.has(Motif::Bird);
                let Some(valley) = &mut self.valley else {
                    return Ok(false);
                };
                if mark.motif == Motif::Wind && valley.has_wind(at, now)
                    || mark.motif == Motif::Rain && valley.has_rain(at, now)
                {
                    return Ok(false);
                }
                Self::respond(valley, mark.motif, at, now);
                valley.advance(now, has_bird);
                Ok(true)
            }
            Event::Touch { x, y } => {
                validate([x, y])?;
                Ok(self
                    .valley
                    .as_mut()
                    .filter(|_| self.dimension == Dimension::Scroll)
                    .is_some_and(|valley| valley.touch([x, y], now)))
            }
        }
    }

    fn has(&self, motif: Motif) -> bool {
        self.marks
            .iter()
            .any(|mark| mark.motif == motif && mark.awakened.is_some())
    }

    fn open_valley(&mut self, now: u64) {
        let valley = self.valley.get_or_insert_with(|| {
            Valley::new(now, self.gathered, self.wind_started_at_ms.is_some())
        });
        // An unfurled layer can create matter and stir it in the same moment.
        for mark in self
            .marks
            .iter()
            .filter(|mark| mark.awakened.is_none() && mark.motif != Motif::Wind)
        {
            Self::respond(valley, mark.motif, [mark.x, mark.y], now);
        }
        for mark in self.marks.iter_mut().filter(|mark| mark.awakened.is_none()) {
            if mark.motif == Motif::Wind {
                Self::respond(valley, mark.motif, [mark.x, mark.y], now);
            }
            mark.awakened = Some(now);
        }
        let bird = self.has(Motif::Bird);
        self.valley.as_mut().unwrap().advance(now, bird);
    }

    fn respond(valley: &mut Valley, motif: Motif, at: Point, now: u64) {
        match motif {
            Motif::Wind => valley.stir(
                at,
                [(at[0] + 0.12).min(0.98), (at[1] + 0.032).min(0.99)],
                now,
            ),
            Motif::Water if valley.open_water(at) => {
                let [center, width] = river_point(at[1]);
                valley.wet([center + width + 0.023, at[1]], 0.59, now);
                valley.ripple(at, now);
            }
            Motif::Water => {
                valley.wet(at, 0.71, now);
                valley.ripple(ground(at), now);
            }
            Motif::Rain => valley.rain(at, now),
            Motif::Flower => valley.plant(ground(at), now, false),
            Motif::Leaf => valley.add_leaf(at, now),
            Motif::Mountain => valley.raise(at, now),
            _ => {}
        }
    }
}

fn validate(at: Point) -> Result<(), &'static str> {
    at.iter()
        .all(|coordinate| (0.0..=1.0).contains(coordinate))
        .then_some(())
        .ok_or("这一笔的位置无效。")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::valley::{TERRAIN, distance};

    fn write(id: usize, text: &str, [x, y]: Point) -> Event {
        Event::Write {
            id: format!("00000000-0000-0000-0000-{id:012}"),
            text: text.into(),
            x,
            y,
            line_x: None,
        }
    }

    #[test]
    fn scroll_keeps_ink_meaning_and_normalized_world_position() {
        let mut world = World::default();
        assert!(world.apply(write(1, " 山风 ", [0.27, 0.19]), 0).unwrap());
        assert!(world.valley.is_none());
        assert!(world.apply(Event::Unroll, 100).unwrap());
        assert!(!world.apply(write(1, "山风", [0.27, 0.19]), 200).unwrap());
        assert!(world.apply(write(2, "月", [0.7, 0.35]), 200).unwrap());
        assert!(world.apply(Event::RollUp, 250).unwrap());
        assert!(world.apply(Event::Unroll, 300).unwrap());
        let world: World = serde_json::from_str(&serde_json::to_string(&world).unwrap()).unwrap();
        assert_eq!(world.marks[0].motif, Motif::Wind);
        assert_eq!(
            (world.marks[0].x, world.marks[0].y, world.marks[0].awakened),
            (0.27, LINE_Y, Some(100))
        );
        assert_eq!(
            (world.marks[1].motif, world.marks[1].y),
            (Motif::Moon, 0.35)
        );
        assert_eq!(world.valley.unwrap().gusts.len(), 1);
    }

    #[test]
    fn writes_are_validated_and_unknown_words_make_ink() {
        let mut world = World::default();
        assert!(world.apply(write(1, "", [0.0, 0.0]), 0).is_err());
        assert!(world.apply(write(1, "字", [f64::NAN, 1.0]), 0).is_err());
        assert!(world.apply(write(1, "字", [1.1, 0.0]), 0).is_err());
        assert!(world.apply(write(1, "字\n字", [0.0, 0.0]), 0).is_err());
        assert!(world.marks.is_empty());
        world.apply(write(1, "相逢", [1.0, 0.0]), 0).unwrap();
        assert_eq!(
            (world.marks[0].motif, world.marks[0].text.as_str()),
            (Motif::Ink, "相逢")
        );
        assert!(world.apply(write(1, "另一笔", [1.0, 0.0]), 0).is_err());
    }

    #[test]
    fn old_save_retains_writing_and_tended_tree() {
        let saved = r#"{"dimension":"scroll","marks":[{"id":"old","text":"燕","x":0.2,"y":0.3,"motif":"bird"}],"gathered":[true,true,true],"wind_started_at_ms":900}"#;
        let mut world: World = serde_json::from_str(saved).unwrap();
        assert!(world.advance(1000));
        let valley = world.valley.unwrap();
        assert_eq!(world.marks[0].text, "燕");
        assert_eq!(world.marks[0].awakened, Some(1000));
        assert_eq!(valley.tree_health, 1.0);
        assert!(valley.leaves.iter().all(|leaf| leaf.nestled));
    }

    #[test]
    fn rain_and_spring_water_independently_wake_the_wind() {
        for motif in ["雨", "水"] {
            let mut world = World::default();
            world.apply(Event::Unroll, 1000).unwrap();
            world.apply(write(1, motif, TERRAIN.root), 1100).unwrap();
            if motif == "雨" {
                assert!(world.valley.as_ref().unwrap().moisture.is_empty());
                assert!(world.advance(6900));
            }
            let valley = world.valley.as_ref().unwrap();
            assert!(valley.breeze_since.is_some());
            assert!(valley.tree_health >= 0.56);
            let due = valley.next_breeze.unwrap();
            assert!(world.advance(due));
            assert!(world.advance(due + 2700));
            let valley = world.valley.unwrap();
            assert!(
                valley
                    .leaves
                    .iter()
                    .any(|leaf| leaf.nestled && distance(leaf.at, TERRAIN.root) < 0.05)
            );
        }
    }

    #[test]
    fn a_bird_carries_seed_without_requiring_an_order_of_inputs() {
        for bird_first in [true, false] {
            let mut world = World::default();
            world.apply(Event::Unroll, 1000).unwrap();
            let at = [0.66, 0.74];
            if bird_first {
                world.apply(write(1, "燕", [0.51, 0.29]), 1050).unwrap();
            }
            world.apply(write(2, "花", at), 1100).unwrap();
            world.apply(write(3, "水", at), 1200).unwrap();
            if !bird_first {
                world.apply(write(1, "燕", [0.51, 0.29]), 1300).unwrap();
            }
            assert!(world.advance(4100));
            let flight = world.valley.as_ref().unwrap().flights[0];
            assert!(distance(flight.from, flight.to) > 0.17);
            let mut world: World =
                serde_json::from_str(&serde_json::to_string(&world).unwrap()).unwrap();
            assert!(world.advance(flight.lands));
            assert!(
                world
                    .valley
                    .unwrap()
                    .plants
                    .iter()
                    .any(|plant| plant.at == flight.to && plant.wild)
            );
        }
    }

    #[test]
    fn a_painted_wind_can_be_called_again_without_adding_another_mark() {
        let mut world = World::default();
        world.apply(Event::Unroll, 1000).unwrap();
        let at = TERRAIN.leaves[0];
        world.apply(write(1, "风", at), 1100).unwrap();
        world.advance(5500);
        assert!(world.valley.as_ref().unwrap().gusts.is_empty());
        let id = world.marks[0].id.clone();
        assert!(world.apply(Event::Wake { id }, 6000).unwrap());
        assert_eq!(world.marks.len(), 1);
        assert_eq!(world.valley.unwrap().gusts[0].starts, 6000);
    }

    #[test]
    fn rock_and_water_use_the_same_stream_footprint() {
        let mut world = World::default();
        world.apply(Event::Unroll, 1000).unwrap();
        let at = [0.334, 0.752];
        world.apply(write(1, "水", at), 1100).unwrap();
        assert_eq!(world.valley.as_ref().unwrap().ripples[0].at, at);
        world.apply(write(2, "山", at), 1200).unwrap();
        let valley = world.valley.unwrap();
        assert!(valley.rocks[0].in_water);
        assert!(!valley.open_water(at));
    }
}
