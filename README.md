# 万物有应

一幅可以动手改变的水墨山谷。右下角的文房四宝按笔、墨、纸、砚展开。一维可取笔落字、以墨试色、用纸上的镇纸拨弦，或用砚铺出墨阶。拨弦时墨点随线颤动，登阶时点踏面或按左右方向键可让行者沿阶走。

轻点卷轴可展卷或归弦。长按后左右拖动可选一维或二维，也可在卷轴按钮上按方向键。展卷后墨点化成意象。二维的笔可题字或改字，墨可唤起风、水和雨，纸可在窄屏移卷，砚可拂风或轻触溪水和落叶。

「栖风谷」里的事按各自的条件发生。雨会润土，水落在溪里会漾开，也能湿润一侧的溪岸。草木有了水会长，燕子找到开过的花会把花籽带去别处。古树得到滋养后，微风开始把落叶拢回根边。风、水、雨可点击意象再唤起。

## 本地运行

macOS 双击 [启动游戏.command](启动游戏.command)，或在终端运行 `./启动游戏.command --no-open`。默认地址是 [本地试玩](http://127.0.0.1:4320)。需要 Node.js 20.19+ 或 22.12+、Rust 1.89+ 和 Python 3。

- Three.js 与 Vite 播放序列帧和运动。Rust/Axum 记录画卷坐标并计算水土、花木、风和燕子的世界变化。溪岸与石块按底图标定，两端读取同一张地图。
- 文字、落点与山谷变化保存在本项目的 `server/data/world.json`，归弦与重新打开都能接着玩。
- 验证命令为 `cargo test --locked --manifest-path server/Cargo.toml`、`npm --prefix client test` 与 `npm --prefix client run build`。

## ChatGPT 站点

安装 `rustup target add wasm32-unknown-unknown` 后，运行 `npm --prefix client run build:site`，发布包位于 `dist/`。公开版在浏览器运行同一套 Rust 规则，每位访客的画卷保存在当前浏览器。

界面、场景与意象贴图均使用 ImageGen 制作。详见 [美术提示词](docs/美术资产.md)。
