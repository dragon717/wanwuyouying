use serde::{Deserialize, Serialize};

const WIND_LEAVES: u64 = 3;
const WIND_INTERVAL_MS: u64 = 2_700;
const MARK_LIMIT: usize = 128;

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
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct World {
    dimension: Dimension,
    marks: Vec<Mark>,
    gathered: [bool; 3],
    wind_started_at_ms: Option<u64>,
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
    },
    Gather {
        leaf: usize,
    },
    Care,
}

#[derive(Serialize)]
pub struct Snapshot<'a> {
    #[serde(flatten)]
    world: &'a World,
    wind: Option<Wind>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Wind {
    elapsed_ms: u64,
    interval_ms: u64,
    returned: u64,
    next_in_ms: Option<u64>,
}

impl World {
    pub fn snapshot(&self, now: u64) -> Snapshot<'_> {
        let wind = self.wind_started_at_ms.map(|start| {
            let elapsed_ms = now
                .saturating_sub(start)
                .min(WIND_LEAVES * WIND_INTERVAL_MS);
            let returned = elapsed_ms / WIND_INTERVAL_MS;
            Wind {
                elapsed_ms,
                interval_ms: WIND_INTERVAL_MS,
                returned,
                next_in_ms: (returned < WIND_LEAVES)
                    .then(|| WIND_INTERVAL_MS - elapsed_ms % WIND_INTERVAL_MS),
            }
        });
        Snapshot { world: self, wind }
    }

    pub fn apply(&mut self, event: Event, now: u64) -> Result<bool, &'static str> {
        match event {
            Event::Unroll => Ok(self.change_dimension(Dimension::Scroll)),
            Event::RollUp => Ok(self.change_dimension(Dimension::Line)),
            Event::Write { id, text, x, y } => {
                let text = text.trim();
                if text.is_empty()
                    || text.chars().count() > 32
                    || text.chars().any(char::is_control)
                {
                    return Err("请写 1 至 32 个字。");
                }
                if id.len() != 36
                    || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
                    || !(0.0..=1.0).contains(&x)
                    || !(0.0..=1.0).contains(&y)
                {
                    return Err("这一笔的位置无效。");
                }
                let y = if self.dimension == Dimension::Line {
                    0.53
                } else {
                    y
                };
                if let Some(previous) = self.marks.iter().find(|mark| mark.id == id) {
                    return if previous.text == text && previous.x == x {
                        Ok(false)
                    } else {
                        Err("这一笔的编号已使用。")
                    };
                }
                if self.marks.len() >= MARK_LIMIT {
                    return Err("这幅画卷已经落满墨迹。");
                }
                self.marks.push(Mark {
                    id,
                    text: text.to_owned(),
                    x,
                    y,
                    motif: Motif::from_text(text),
                });
                Ok(true)
            }
            Event::Gather { leaf } => {
                if self.dimension != Dimension::Scroll {
                    return Err("展卷后才能拾叶。");
                }
                let gathered = self.gathered.get_mut(leaf).ok_or("这里没有这片落叶。")?;
                Ok(!std::mem::replace(gathered, true))
            }
            Event::Care => {
                if self.dimension != Dimension::Scroll || !self.gathered.iter().all(|leaf| *leaf) {
                    return Err("先把画中的三片银杏叶拾到树根旁。");
                }
                if self.wind_started_at_ms.is_some() {
                    return Ok(false);
                }
                self.wind_started_at_ms = Some(now);
                Ok(true)
            }
        }
    }

    fn change_dimension(&mut self, dimension: Dimension) -> bool {
        std::mem::replace(&mut self.dimension, dimension) != dimension
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(id: &str, text: &str, x: f64, y: f64) -> Event {
        Event::Write {
            id: id.into(),
            text: text.into(),
            x,
            y,
        }
    }

    #[test]
    fn a_mark_keeps_its_meaning_and_anchor_as_the_scroll_opens_and_closes() {
        let mut world = World::default();
        let first = "00000000-0000-0000-0000-000000000001";
        let second = "00000000-0000-0000-0000-000000000002";
        assert!(world.apply(write(first, " 山风 ", 0.27, 0.19), 0).unwrap());
        assert!(world.apply(Event::Unroll, 0).unwrap());
        assert!(!world.apply(write(first, "山风", 0.27, 0.19), 0).unwrap());
        assert!(world.apply(write(second, "月", 0.7, 0.35), 0).unwrap());
        assert!(world.apply(Event::RollUp, 0).unwrap());
        let saved = serde_json::to_string(&world).unwrap();
        let world: World = serde_json::from_str(&saved).unwrap();
        assert_eq!(world.marks.len(), 2);
        assert_eq!(world.marks[0].motif, Motif::Wind);
        assert_eq!((world.marks[0].x, world.marks[0].y), (0.27, 0.53));
        assert_eq!(
            (world.marks[1].motif, world.marks[1].y),
            (Motif::Moon, 0.35)
        );
    }

    #[test]
    fn invalid_marks_are_rejected_and_unrecognized_words_are_kept() {
        let mut world = World::default();
        let id = "00000000-0000-0000-0000-000000000001";
        assert!(world.apply(write(id, "", 0.0, 0.0), 0).is_err());
        assert!(world.apply(write(id, "字", f64::NAN, 1.0), 0).is_err());
        assert!(world.apply(write(id, "字", 1.1, 0.0), 0).is_err());
        assert!(world.apply(write(id, "字\n字", 0.0, 0.0), 0).is_err());
        assert!(world.marks.is_empty());
        world.apply(write(id, "相逢", 1.0, 0.0), 0).unwrap();
        assert_eq!(world.marks[0].motif, Motif::Ink);
        assert_eq!(world.marks[0].text, "相逢");
        assert!(world.apply(write(id, "另一笔", 1.0, 0.0), 0).is_err());
    }

    #[test]
    fn a_breeze_finishes_without_input_and_survives_reopening_the_save() {
        let mut world = World::default();
        assert!(world.apply(Event::Gather { leaf: 0 }, 10).is_err());
        world.apply(Event::Unroll, 0).unwrap();
        assert!(world.apply(Event::Care, 10).is_err());
        assert!(world.apply(Event::Gather { leaf: 3 }, 10).is_err());
        for leaf in 0..3 {
            assert!(world.apply(Event::Gather { leaf }, 10).unwrap());
            assert!(!world.apply(Event::Gather { leaf }, 10).unwrap());
        }
        assert!(world.apply(Event::Care, 100).unwrap());
        assert!(!world.apply(Event::Care, 300).unwrap());
        let saved = serde_json::to_string(&world).unwrap();
        let world: World = serde_json::from_str(&saved).unwrap();
        assert_eq!(world.snapshot(0).wind.unwrap().returned, 0);
        assert_eq!(
            world
                .snapshot(100 + WIND_INTERVAL_MS)
                .wind
                .unwrap()
                .returned,
            1
        );
        let finished = world.snapshot(u64::MAX).wind.unwrap();
        assert_eq!(finished.returned, WIND_LEAVES);
        assert_eq!(finished.next_in_ms, None);
    }
}
