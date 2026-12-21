# 阅见猫娘动态图标源图槽位

这里是 5 个固定情绪槽位的源图目录。以后如果你想更换任意一张或多张图标，**不需要改 `AndroidManifest.xml`、Kotlin 或 TypeScript 代码**，只要按下面 3 步操作：

1. 直接覆盖替换本目录下对应的 PNG 文件（文件名保持不变）：
   - `1_fire.png` → 连续阅读 ≥ 7 天（`fire`）
   - `2_happy.png` → 默认 / 当天已阅读（`happy`，同时作为安装包默认图标）
   - `3_wait.png` → 1～2 天未阅读（`wait`）
   - `4_sad.png` → 3～6 天未阅读（`sad`）
   - `5_melted.png` → ≥ 7 天未阅读（`melted`）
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
