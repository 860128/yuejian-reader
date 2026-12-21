# 阅见猫娘动态图标源图槽位（v2 · 14 套皮肤）

这里是 14 个固定皮肤槽位的源图目录。以后如果你想更换任意一张或多张图标，**不需要改 `AndroidManifest.xml`、Kotlin 或 TypeScript 代码**，只要按下面 3 步操作：

1. 直接覆盖替换本目录下对应的 PNG 文件（文件名保持不变）：
   - **正向激励皮肤（10 张，每日轮换 + 连读里程碑）**
     - `p01_classic.png` → 元气招牌（默认图标 `classic`）
     - `p02_coffee.png` → 晨读咖啡（`coffee`）
     - `p03_glasses.png` → 学霸推镜（`glasses`）
     - `p04_cool.png` → 墨镜大佬（`cool`）
     - `p05_detective.png` → 侦探放大镜（`detective`）
     - `p06_nightowl.png` → 被窝手电筒（`nightowl`）
     - `p07_sleepy.png` → 看书犯困（`sleepy`）
     - `p08_fire.png` → 烈焰觉醒（`fire`，连读 7 天）
     - `p09_crown.png` → 金冠加冕（`crown`，连读 14 天倍增）
     - `p10_cyber.png` → 赛博霓虹（`cyber`，连读 30 天倍增）
   - **断更搞笑提醒（4 张）**
     - `n01_sideeye.png` → 死亡斜视（`sideeye`，断更 1 天且 18:00 后）
     - `n02_rain.png` → 垂耳淋雨（`rain`，断更 2～3 天）
     - `n03_melted.png` → 彻底融化（`melted`，断更 4～6 天）
     - `n04_slime.png` → 紫猫史莱姆（`slime`，断更 ≥ 7 天）
   （也可以把新图放在别的文件夹，运行脚本时加 `--source "你的文件夹路径"`。）
2. 重新生成 Android 全尺寸图标和 App 内预览图：
   ```bash
   npm run icons:build
   ```
   如需微调某张图在桌面圆形/圆角矩形遮罩里的缩放比例或背景色，只需改 `manifest.json` 里对应槽位的 `safeScale` 或 `bgColor`。
3. 重新打包构建 APK 即可：
   ```bash
   npm run build && npx cap sync android
   ```
