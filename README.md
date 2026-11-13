# 万物有应

一个水墨互动试玩。点纸面落字，也可以横拨墨线听声。字先凝成线上墨点，展卷后从同一笔长出风、水、花、叶、鸟、月、雨、山或鱼。二维画面也能继续落字，归弦后保留文字和落点。没有匹配意象的字会留下墨韵。

画卷里的「第一缕风」从拾三片银杏叶开始。把叶送回树根、照料古树，枝梢发新芽，微风会接手拢回剩下三片远叶。

## 本地运行

macOS 双击 [启动游戏.command](启动游戏.command)，或在终端运行 `./启动游戏.command --no-open`。默认地址是 [本地试玩](http://127.0.0.1:4320)。需要 Node.js 20.19+ 或 22.12+、Rust 1.89+ 和 Python 3。

- Three.js 与 Vite 绘制一维和二维。Rust/Axum 负责文字映射、切维、拾叶和风的进度。
- 试玩进度保存在本项目的 `server/data/world.json`。重新打开会接着当前画卷。
- 验证命令为 `cargo test --locked --manifest-path server/Cargo.toml` 与 `npm --prefix client run build`。

界面、场景与意象贴图均使用 ImageGen 制作。详见 [美术提示词](docs/美术资产.md)。
