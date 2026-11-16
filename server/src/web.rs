use crate::{Event, World};

fn play(input: &[u8], now: u64) -> Result<String, &'static str> {
    let (saved, event): (Option<World>, Option<Event>) =
        serde_json::from_slice(input).map_err(|_| "无法读取这幅画卷。")?;
    let mut world = saved.unwrap_or_default();
    let advanced = world.advance(now);
    let played = event.map_or(Ok(false), |event| world.apply(event, now))?;
    serde_json::to_string(&(advanced || played, world.snapshot(now)))
        .map_err(|_| "暂时无法保存这一笔。")
}

#[cfg(target_arch = "wasm32")]
mod exports {
    use super::play;
    use std::cell::RefCell;

    thread_local! {
        static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn prepare_input(len: usize) -> *mut u8 {
        BUFFER.with_borrow_mut(|buffer| {
            buffer.resize(len, 0);
            buffer.as_mut_ptr()
        })
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn play_world(now: f64) -> usize {
        BUFFER.with_borrow_mut(|buffer| {
            *buffer = match play(buffer, now as u64) {
                Ok(result) => result,
                Err(error) => serde_json::json!({ "error": error }).to_string(),
            }
            .into_bytes();
            buffer.len()
        })
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn result_address() -> *const u8 {
        BUFFER.with_borrow(|buffer| buffer.as_ptr())
    }
}

#[cfg(test)]
mod tests {
    use super::play;
    use serde_json::{Value, json};

    #[test]
    fn browser_can_resume_a_scroll_and_receives_rule_errors() {
        let opened: (bool, Value) =
            serde_json::from_str(&play(br#"[null,{"type":"unroll"}]"#, 1000).unwrap()).unwrap();
        assert!(opened.0);
        assert_eq!(opened.1["dimension"], "scroll");
        assert!(opened.1["valley"].is_object());
        let input = json!([opened.1, { "type": "roll_up" }]).to_string();
        let resumed: (bool, Value) =
            serde_json::from_str(&play(input.as_bytes(), 1001).unwrap()).unwrap();
        assert_eq!(resumed.1["dimension"], "line");
        assert_eq!(resumed.1["valley"], opened.1["valley"]);
        let invalid = br#"[null,{"type":"revise","id":"missing","previous":"","text":"new"}]"#;
        assert_eq!(play(invalid, 1002), Err("请在展卷后改字。"));
    }
}
