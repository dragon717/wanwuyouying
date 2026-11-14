use crate::valley::{Point, Valley, ground, river_point};
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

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

#[derive(Deserialize)]
struct MotifTerms {
    chinese: Vec<(String, Motif)>,
    english: Vec<(String, Motif)>,
}

static MOTIFS: LazyLock<MotifTerms> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../client/src/motifs.json")).expect("valid motif terms")
});

impl Motif {
    fn from_text(text: &str) -> Self {
        // shortcut: a small local vocabulary, extend when new painted motifs are added.
        text.char_indices()
            .find_map(|(index, _)| {
                MOTIFS
                    .chinese
                    .iter()
                    .find(|(term, _)| text[index..].starts_with(term))
                    .map(|(_, motif)| *motif)
            })
            .or_else(|| {
                text.split(|c: char| !c.is_ascii_alphabetic())
                    .find_map(|word| {
                        MOTIFS
                            .english
                            .iter()
                            .find(|(term, _)| word.eq_ignore_ascii_case(term))
                            .map(|(_, motif)| *motif)
                    })
            })
            .unwrap_or(Self::Ink)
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
    Revise {
        id: String,
        previous: String,
        text: String,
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
        if self.dimension == Dimension::Scroll
            && (self.valley.is_none() || self.marks.iter().any(|mark| mark.awakened.is_none()))
        {
            self.open_valley(now);
            return true;
        }
        let restored = self.dimension == Dimension::Scroll && self.restore_written_leaves(now);
        let has_bird = self.has(Motif::Bird);
        let Some(valley) = &mut self.valley else {
            return false;
        };
        if restored || valley.next_change.is_some_and(|due| due <= now) {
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
                let text = validate_text(&text)?;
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
            Event::Revise { id, previous, text } => {
                if self.dimension != Dimension::Scroll {
                    return Err("请在展卷后改字。");
                }
                let text = validate_text(&text)?;
                let mark = self
                    .marks
                    .iter_mut()
                    .find(|mark| mark.id == id)
                    .ok_or("画卷里找不到这一笔。")?;
                if mark.text == text {
                    return Ok(false);
                }
                if mark.text != previous {
                    return Err("这一笔已有新题字，收笔后重新打开。");
                }
                mark.text = text.to_owned();
                let motif = Motif::from_text(text);
                if mark.motif != motif {
                    if mark.motif == Motif::Leaf
                        && let Some(valley) = &mut self.valley
                    {
                        valley
                            .leaves
                            .retain(|leaf| leaf.mark_id.as_deref() != Some(id.as_str()));
                    }
                    mark.motif = motif;
                    mark.awakened = None;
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
            if mark.motif == Motif::Leaf {
                valley.add_leaf(&mark.id, [mark.x, mark.y], now);
            } else {
                Self::respond(valley, mark.motif, [mark.x, mark.y], now);
            }
        }
        for mark in self.marks.iter_mut().filter(|mark| mark.awakened.is_none()) {
            if mark.motif == Motif::Wind {
                Self::respond(valley, mark.motif, [mark.x, mark.y], now);
            }
            mark.awakened = Some(now);
        }
        self.restore_written_leaves(now);
        let bird = self.has(Motif::Bird);
        self.valley.as_mut().unwrap().advance(now, bird);
    }

    fn restore_written_leaves(&mut self, now: u64) -> bool {
        let Some(valley) = &mut self.valley else {
            return false;
        };
        let mut changed = false;
        for mark in &self.marks {
            if mark.motif != Motif::Leaf
                || mark.awakened.is_none()
                || valley
                    .leaves
                    .iter()
                    .any(|leaf| leaf.mark_id.as_deref() == Some(mark.id.as_str()))
            {
                continue;
            }
            let at = [mark.x, mark.y];
            if let Some(leaf) = valley.leaves.iter_mut().find(|leaf| {
                leaf.mark_id.is_none() && Some(leaf.moves) == mark.awakened && leaf.source == at
            }) {
                leaf.mark_id = Some(mark.id.clone());
            } else {
                // shortcut: old saves lost the link when leaves moved, restore if no original can be identified.
                valley.add_leaf(&mark.id, at, now);
            }
            changed = true;
        }
        changed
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
            Motif::Mountain => valley.raise(at, now),
            _ => {}
        }
    }
}

fn validate_text(text: &str) -> Result<&str, &'static str> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 32 || text.chars().any(char::is_control) {
        return Err("请写 1 至 32 个字。");
    }
    Ok(text)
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
    fn revising_keeps_the_landing_point_and_applies_a_new_motif_once() {
        let mut world = World::default();
        let point = [0.4, 0.3];
        world.apply(Event::Unroll, 100).unwrap();
        world.apply(write(1, "望月", point), 200).unwrap();
        let id = world.marks[0].id.clone();
        let revise = |previous: &str, text: &str| Event::Revise {
            id: id.clone(),
            previous: previous.into(),
            text: text.into(),
        };

        assert!(world.apply(revise("望月", ""), 300).is_err());
        assert!(world.apply(revise("旧字", "雨"), 300).is_err());
        assert!(world.apply(revise("望月", "明月"), 300).unwrap());
        assert_eq!(world.marks[0].awakened, Some(200));
        assert!(world.apply(revise("明月", "细雨"), 400).unwrap());
        assert!(!world.apply(revise("明月", "细雨"), 500).unwrap());
        assert_eq!(world.valley.as_ref().unwrap().showers.len(), 1);
        assert_eq!(world.marks.len(), 1);
        assert_eq!(world.marks[0].id, id);
        assert_eq!(world.marks[0].text, "细雨");
        assert_eq!(world.marks[0].motif, Motif::Rain);
        assert_eq!(world.marks[0].awakened, Some(400));
        assert_eq!([world.marks[0].x, world.marks[0].y], point);
    }

    #[test]
    fn writing_a_leaf_works_when_natural_leaves_are_full() {
        let mut world = World::default();
        world.apply(Event::Unroll, 100).unwrap();
        let valley = world.valley.as_mut().unwrap();
        let natural = valley.leaves[0].clone();
        valley.leaves.resize(36, natural);
        let point = [0.54, 0.37];
        assert!(world.apply(write(1, "叶", point), 200).unwrap());
        let id = world.marks[0].id.clone();
        let leaves = &world.valley.as_ref().unwrap().leaves;
        assert_eq!(leaves.len(), 37);
        assert_eq!(leaves[36].mark_id.as_deref(), Some(id.as_str()));
        assert_eq!(leaves[36].source, point);
        assert!(!world.apply(write(1, "叶", point), 250).unwrap());

        world
            .apply(
                Event::Stir {
                    x: point[0],
                    y: point[1],
                    to: [0.7, 0.56],
                },
                300,
            )
            .unwrap();
        let moved = &world.valley.as_ref().unwrap().leaves[36];
        assert_eq!(moved.mark_id.as_deref(), Some(id.as_str()));
        assert_ne!(moved.moves, 200);
        world
            .apply(
                Event::Revise {
                    id,
                    previous: "叶".into(),
                    text: "秋叶".into(),
                },
                350,
            )
            .unwrap();
        assert_eq!(world.valley.as_ref().unwrap().leaves.len(), 37);
    }

    #[test]
    fn old_leaf_marks_are_linked_or_restored_once() {
        let mut world = World::default();
        world.apply(Event::Unroll, 100).unwrap();
        world.apply(write(1, "银杏", [0.54, 0.37]), 200).unwrap();
        world.apply(write(2, "枫叶", [0.58, 0.41]), 250).unwrap();
        let valley = world.valley.as_mut().unwrap();
        valley.leaves.pop();
        valley.leaves.last_mut().unwrap().mark_id = None;
        let old_count = valley.leaves.len();

        let saved = serde_json::to_string(&world).unwrap();
        let mut world: World = serde_json::from_str(&saved).unwrap();
        assert!(world.advance(300));
        assert!(!world.advance(301));
        let leaves = &world.valley.as_ref().unwrap().leaves;
        assert_eq!(leaves.len(), old_count + 1);
        assert_eq!(
            leaves[old_count - 1].mark_id.as_deref(),
            Some(world.marks[0].id.as_str())
        );
        assert_eq!(
            leaves[old_count].mark_id.as_deref(),
            Some(world.marks[1].id.as_str())
        );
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
