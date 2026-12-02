# 阅见 (YueJian) v2.0 — 精仿微信读书离线版 Android 客户端

专为电子书与漫画重度收藏者打造的 **100% 离线本地化** Android 阅读器（基于 Capacitor + TypeScript + `foliate-js` + PDF.js + Kotlin 原生局域网传书插件），彻底突破 500 本书架容量限制，并去掉商业会员、充值币与冗余社交模块，高保真复刻微信读书核心书架与阅读统计体验。

---

## 核心特性（v2.0）

1. **精仿微信读书书架（无上限容量）**
   - 顶部集成「搜书/全书检索 + WiFi传书」胶囊条、`⊕ 导入` 与 `✓ 选择` 批量管理。
   - 完整支持 **默认 / 进度 / 书名 / 分类 / 字数 / 书单** 标签切换：
     - **封面「读完」角标**：读完的书籍右上角展示橙色「读完」标签（支持进度达 98% 自动提示或长按/详情卡手动标记）。
     - **三层叠放书堆视图**：「进度」分为 `尚未阅读 / 刚开始读 / 正在阅读 / 已读完`，点进子页在封面下方显示精确百分比（`1%`、`2%`…）。
     - **离线智能分类 & 字数估算**：导入时自动归类为 `文学小说 / 历史传记 / 社科哲学 / 经管商业 / 心理成长 / 科幻悬疑 / 科普技术 / 漫画绘本 / PDF资料 / 其他`（支持手动一键改类）。
2. **纯净「我」与「我的阅读」时长统计中心**
   - 彻底去除会员、书友社交、福利与排行榜，仅保留 **阅读时长**、**在读**、**读完**、**笔记**、**书单** 与全量 JSON/Markdown 备份。
   - **专注阅读计时引擎**（`readingTracker.ts`）：仅在活跃阅读时记录每日分书时长。
   - **5 段统计面板**（`周 / 月 / 年 / 总 / 阅历`）：含蓝色圆角渐变柱状图、年度报告卡片、阅读日历热力图、偏好作者 & 出版社/分类蓝色词云、以及单机阅读勋章。
2. **局域网 WiFi 传书（电脑拖拽批量秒传）**
   - 内置纯 Kotlin 嵌入式 HTTP 服务器（`WifiTransferServer.kt`，默认端口 `8899`），64KB 二进制流式写入手机存储，零 OOM 传输百兆大体积 PDF / 漫画，并支持手机端系统文件多选导入。
3. **全格式支持**
   - **EPUB**（流式排版 & 固定版式漫画）、**PDF**（PDF.js 高清缩放 + 全文检索）、**MOBI**、**AZW3 / KF8**、**FB2**、**CBZ 漫画**、**TXT**（`txtBookAdapter.ts` 自动识别 UTF-8 / GB18030 / GBK / UTF-16 编码并正则分章）。
4. **微信读书式划线 + 起点「本章说」段评**
   - 支持 5 色马克笔高亮、波浪线、下划线，不修改原书 DOM，通过独立透明覆盖层（`QidianOverlay.ts`）在段尾显示 `💬 N` 气泡与楼层式追评抽屉。
   - 漫画 / PDF 固定版式支持右下角 **`💬 本页说`** 批注；全局「笔记」中心支持聚合检索、原位跳转与导出 Markdown / JSON 备份。
5. **漫画阅读三件套（条漫 / 大跨页拼接 / 增强控制）**
   - **条漫模式**（`MangaScrollView.ts`）：基于 `IntersectionObserver` 虚拟窗口的上下连续滚动瀑布流。
   - **大跨页拼接**（`MangaSpreadModal.ts`）：左下角 **`📖 拼跨页`** 一键将当前页与上/下一页 0 缝隙拼接成双页全景，支持 **左右互换**、**上下页切换**、**横屏 90° 全景旋转** 与双指缩放平移。
   - **传统漫画增强**（`MangaController.ts`）：日漫右翻左（RTL）、全屏去白边沉浸黑底、双指无级缩放（1x–4x）与双击放大。
6. **3D 仿真书页卷曲翻页**
   - 自研 Canvas 2D 真实纸张卷曲引擎（`PageCurlEngine.ts`），支持点击自动卷页与手势跟手拖拽折角/卷曲，透出底层真实目标页面并带背面透印与柱面光影；可在设置中自由切换 **仿真翻页 / 左右滑动 / 无动画 / 上下滚动**。
7. **跨全书库全文搜索**
   - 支持搜索全书库正文及笔记并直达段落，阅读器底部浮动导航条支持 **上一处 / 下一处 / 下一段/翻页**。

---

## 目录与模块架构（供开发者 / AI 代理快速定位）

```text
yuejian-reader/
├── public/
│   ├── foliate-js/                 # 开源排版与解析内核（非 Vite 打包，运行时 ES Module 加载）
│   └── wifi-portal-preview.html    # 电脑端 WiFi 传书页面（与 android assets 保持同步）
├── src/
│   ├── types/models.ts             # 全局数据模型接口 (BookRecord, AnnotationItem, ReaderSettings...)
│   ├── main.ts                     # 应用入口、底部导航、Android 返回键与原生传书恢复
│   ├── services/
│   │   ├── db.ts                   # IndexedDB 持久化与 Markdown / JSON 导出
│   │   ├── bookIngest.ts           # 封面提取缩略图生成、格式探测与入库
│   │   ├── txtBookAdapter.ts       # TXT 编码检测与章节目录分割适配器
│   │   ├── globalSearch.ts         # 跨全书库增量全文检索引擎
│   │   ├── nativeBridge.ts         # Capacitor 原生插件桥接 + Web 降级适配
│   │   └── sampleBooks.ts          # 首次启动内置引导书与漫画演示画册生成器
│   ├── reader/
│   │   ├── FoliateEngine.ts        # <foliate-view> 封装、主题注入、选区与坐标映射
│   │   ├── QidianOverlay.ts        # 微信划线渲染与起点「本章说」段尾气泡覆盖层
│   │   ├── MangaController.ts      # RTL、去白边与双指缩放平移手势控制
│   │   ├── MangaScrollView.ts      # 漫画/PDF 上下连续滚动（条漫模式）虚拟化引擎
│   │   ├── MangaSpreadModal.ts     # 漫画大跨页双页无缝拼接与 90° 横屏旋转查看器
│   │   └── PageCurlEngine.ts       # 60fps Canvas 2D 真实 3D 书页卷曲翻页引擎
│   └── ui/
│       ├── BookshelfView.ts        # 无限书架、分组、批量管理与搜索入口
│       ├── ReaderView.ts           # 阅读器主壳层、HUD、设置/漫画/本章说抽屉
│       ├── WifiTransferModal.ts    # WiFi 传书二维码弹窗与实时入库列表
│       ├── GlobalSearchModal.ts    # 跨书全文检索结果流式展示界面
│       ├── NotesHubView.ts         # 全局笔记与想法中心
│       └── styles/theme.css        # 微信读书风主题与移动端安全区样式
├── native-android-src/             # Kotlin 原生代码备份镜像
└── android/                        # Capacitor Android 工程
    ├── app/build.gradle            # 应用配置（包名 com.yuejian.reader）
    ├── app/src/main/assets/wifi-portal.html
    └── app/src/main/java/com/yuejian/reader/
        ├── MainActivity.kt
        ├── YueJianNativePlugin.kt
        └── WifiTransferServer.kt
```

---

## 本地开发与编译 APK

### 1. 前端调试与构建
```bash
npm install
npm run dev      # 本地浏览器开发预览
npm run build    # TypeScript 检查 + Vite 构建至 dist/
```

### 2. 同步 Android 工程并打包 APK
需安装 JDK 21 与 Android SDK（Platform 35 / Build-Tools 35.0.0）：

```bash
# 如首次配置签名密钥（仓库中出于安全未包含 .jks 文件）：
keytool -genkeypair -v -keystore android/app/yuejian-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias yuejian -storepass yuejian123 -keypass yuejian123 -dname "CN=YueJian, OU=Reader, O=YueJian, L=CN, ST=CN, C=CN"

npm run build
npx cap sync android
cd android
./gradlew assembleRelease
```

生成的安装包位于 `android/app/build/outputs/apk/release/app-release.apk`。
