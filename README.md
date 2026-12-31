# 出门靠手机、回家借大屏：一位拒绝登录任何账号、拒绝被云端删书、独自在本地屯满小说与漫画并坚持在段落后面自言自语写本章说的现代读书人的私人藏书小窝

*The Life and Offline Reading Adventures of a Book Hoarder: Who Refuses Cloud Accounts, Keeps All Books on His Phone, Talks to Himself in Margin Notes, and Casually Borrows Any Nearby PC Screen over Wi-Fi*

> **平时简称**：**借大屏** / **藏书小窝**（仓库代号与内部包名沿用 `yuejian-reader` / `com.yuejian.reader`）  
> **当前版本**：Android 端 `v2.3.5`（`versionCode 55`，`minSdk 26` / `targetSdk 35`）· PC 伴侣与大屏阅读端 `v2.3.6`  
> **开源协议**：[GNU General Public License v3.0 (GPL-3.0)](./LICENSE)

---

## 这玩意到底是个啥？

简单说，这是一个**死活不肯上云、全靠手机当家**的电子书与漫画阅读器：

- 你的所有电子书、漫画、阅读进度、划线和「本章说」，**100% 存在你自己的手机本地**——不注册账号、不交会员费、不买 NAS、不折腾网盘，也不用担心哪天书架上的书凭空“消失”。
- **出门地铁上**，手机掏出来单手就能翻；
- **回到家坐到电脑桌前**，连着同一个 Wi-Fi，浏览器打开手机地址（或者用自带的轻量 PC 伴侣自动找手机，连 IP 都不用记），直接把手机里的整座书架**“借”到电脑大屏**接着读。读到哪、划了什么线、写了哪句吐槽，自动回写进手机，电脑上啥也不用留。

代码里的老代号还叫 `yuejian-reader`，但既然叫“阅见”的项目在 GitHub 上多得能凑好几桌麻将，干脆照着《鲁滨逊漂流记》那股一本正经唠家常的劲儿换个长招牌——平时叫它**「借大屏」**或者**「藏书小窝」**就行。

---

## 核心特性

### 1. 手机当主机，电脑随时“借大屏”（核心特色）
- **手机即书库服务器**：手机内置 Kotlin 嵌入式 HTTP 服务（默认端口 `8899`），支持下拉控制中心**快捷磁贴一键开关**、`LanHostForegroundService` 息屏保活与 UDP 局域网自动发现。
- **电脑零安装即连 + 轻量伴侣**：同 Wi-Fi 下任意浏览器直接打开手机地址就能大屏续读；也可运行自带的 `scripts/yuejian-pc-companion.mjs`（默认监听 `http://localhost:18899`），自动发现手机 IP 并托管最新 PC 前端。
- **PC 端专属可折叠左侧目录**：宽屏下默认隐藏不打扰，点一下左上角目录按钮、底部进度条章节名或按键盘 **`T`** 键即可展开非遮挡左侧目录大纲；实时高亮当前阅读章并随翻页跟踪，查工具书、翻章节结构不用来回关弹窗（移动端仍保持原汁原味的底部抽屉目录）。
- **丝滑双向同步与安全防护**：
  - 阅读进度、划线批注与删除操作（通过 `deletedBookIds` 墓碑）双向同步；电脑上传新书即使手机息屏也能即传即见。
  - 服务端支持 `Range` `206 Partial Content` 分片流式加载（大 PDF / 漫画不再傻等）、`ETag` `304 Not Modified` 封面缓存、`HEAD` 响应。
  - 内置**可选 6 位配对码保护**（含防爆破限速，自家 Wi-Fi 可关可开）、`Host` 校验防 DNS Rebinding、同源防 CSRF 及书目骤降保护。

### 2. 无限离线书架，书存自己兜里最踏实
- 无藏书上限，彻底移除商业会员、充值币与冗余社交模块，支持 **默认 / 进度 / 书名 / 分类 / 字数 / 书单** 六视图与三层叠放进度书堆。
- 导入时离线自动分类（`文学小说 / 历史传记 / 社科哲学 / 经管商业 / 心理成长 / 科幻悬疑 / 科普技术 / 漫画绘本 / PDF资料 / 其他`）、估算字数、提取封面或生成排版封面。
- 支持 **仅移出书架（保留本地文件）** 与 **删除本地副本（保留笔记与统计）**，重新导入同一本书时自动恢复历史笔记与阅读进度。
- 默认使用克制简约的应用图标，同时在设置里偷偷藏了可随时开启的**猫娘动态皮肤彩蛋**。

### 3. 全格式阅读与舒服的排版
- 支持 **EPUB（流式与固定版式）、PDF、MOBI、AZW3 / KF8、FB2、CBZ 漫画、TXT**（`txtBookAdapter.ts` 自动识别 UTF-8 / UTF-16 / GB18030 / GBK 并正则切章）。
- **默认保留原书自带字体**，仅在用户主动选择内置字体（宋体 / 楷体 / 黑体）时覆盖。
- 支持 **3D 仿真卷曲 / 左右滑动 / 无动画 / 上下滚动** 四种翻页模式，支持跨全书库全文检索与段落直达。
- **目录与里程碑体验**：当前所在章高亮并显示进度百分比；每章右侧对齐显示起始页码（EPUB/TXT 按位置比例映射，PDF/漫画按物理页 `1..N`）；阅读到 **50% / 80%** 时结合当前有效阅读速度动态预估剩余分钟数（`readingMilestone.ts`）。

### 4. 一个人的「本章说」& 微信式划线
- 支持 5 色高亮、单波浪线、下划线，不篡改原书 DOM；通过独立透明覆盖层（`QidianOverlay.ts`）在段尾渲染 `💬 N` 气泡与楼层式追评抽屉；固定版式（漫画 / PDF）支持右下角 **`💬 本页说`**——就算全网只有你一个读者，也能痛痛快快在段尾自言自语留吐槽。
- 全局「笔记」中心：最近划线书籍置顶，书内支持 **按章节 / 按最新** 切换，记住上次阅读位置，支持导出 Markdown 与全量 JSON 备份。

### 5. 漫画阅读三件套
- **条漫连续滚动模式**（`MangaScrollView.ts`）：基于 `IntersectionObserver` 的虚拟窗口上下连续瀑布流。
- **大跨页无缝拼接**（`MangaSpreadModal.ts`）：支持双页 0 缝隙拼接、左右互换、上下页切换、90° 横屏旋转及双指缩放平移。
- **日漫控制增强**（`MangaController.ts`）：RTL 右翻左、全屏去白边沉浸黑底、双指无级缩放（1x–4x）与缩放记忆。
- 纯文字书籍界面自动隐藏漫画专属按钮，眼不见心不烦。

### 6. 阅读统计与 42 枚单机成就馆
- **5 段统计视图**（`周 / 月 / 年 / 总 / 阅历`）：每日柱状图、年度报告、阅读日历热力图、偏好作者 & 分类词云。
- **单机成就馆**：内置 **42 枚**纯单机离线成就与多级中国文学读书境界称号。

---

## 技术栈与目录结构

- **技术栈**：Capacitor 7 + TypeScript + Vite 6 + `foliate-js` / PDF.js + Android Kotlin

```text
yuejian-reader/
├── public/
│   ├── foliate-js/                         # 第三方开源排版解析内核（运行时 ES Module 加载）
│   └── wifi-portal-preview.html            # 传书网页静态预览（与 android assets 保持同步）
├── scripts/
│   ├── yuejian-pc-companion.mjs            # PC 伴侣代理（自动发现手机 IP、托管最新 dist 前端）
│   └── open-yuejian-pc.ps1                 # Windows 桌面一键启动脚本
├── src/
│   ├── main.ts                             # 入口、底部导航、LAN 主/从模式调度、上传队列消费
│   ├── types/models.ts                     # 核心数据模型 (BookRecord, AnnotationItem, ReaderSettings...)
│   ├── services/
│   │   ├── db.ts                           # IndexedDB 持久化、双向合并、deletedBookIds 墓碑与导出
│   │   ├── lanSync.ts                      # 手机/电脑 LAN 轮询推送、keepalive 64KB 保护、封面 ETag 缓存
│   │   ├── bookIngest.ts                   # 指纹计算、元数据与封面提取、入库去重/恢复
│   │   ├── bookClassifier.ts               # 离线分类、文件名清洗与字数估算
│   │   ├── txtBookAdapter.ts               # TXT 编码检测与章节目录构建
│   │   ├── globalSearch.ts                 # 全书库全文检索
│   │   ├── readingTracker.ts               # 活跃阅读计时器
│   │   ├── achievements.ts                 # 42 项单机成就与境界称号引擎
│   │   ├── nativeBridge.ts                 # Capacitor 原生插件桥接 + 电脑端降级读取
│   │   ├── uploadQueue.ts                  # 原生串行入库队列与孤儿文件扫描
│   │   └── sampleBooks.ts                  # 内置引导示例书生成器
│   ├── reader/
│   │   ├── FoliateEngine.ts                # <foliate-view> 封装、字体注入、目录解析、选区/坐标映射
│   │   ├── progressFormat.ts               # 进度读写格式化与目录章节起始页码计算
│   │   ├── QidianOverlay.ts                # 划线样式与段尾「本章说」覆盖层
│   │   ├── readingMilestone.ts             # 50%/80% 动态剩余时长里程碑提醒
│   │   ├── scrolledNav.ts                  # 滚动模式边界防误触切章保护
│   │   ├── MangaController.ts              # 漫画 RTL、去白边与双指缩放
│   │   ├── MangaScrollView.ts              # 条漫虚拟滚动引擎
│   │   ├── MangaSpreadModal.ts             # 大跨页双页拼接与横屏查看器
│   │   └── PageCurlEngine.ts               # Canvas 2D 3D 书页卷曲翻页引擎
│   └── ui/
│       ├── BookshelfView.ts                # 无限书架、分组、书堆、批量管理
│       ├── ReaderView.ts                   # 阅读器壳层、HUD、目录/设置/笔记抽屉 + PC 可折叠左侧目录
│       ├── NotesHubView.ts                 # 全局笔记中心
│       ├── notesSort.ts                    # 笔记排序纯函数（最近划线置顶 + 章节/最新切换）
│       ├── ProfileView.ts                  # 「我」页面与设置/备份抽屉
│       ├── ReadingStatsView.ts             # 「我的阅读」5 段统计、柱状图、词云、年度报告
│       ├── AchievementsView.ts             # 成就馆与称号装配弹窗
│       ├── WifiTransferModal.ts            # 手机端电脑直连二维码与服务控制台
│       ├── GlobalSearchModal.ts            # 跨书全文检索弹窗
│       └── styles/theme.css                # 主题变量与移动端安全区样式
├── native-android-src/                     # Kotlin 原生代码镜像目录
└── android/
    └── app/src/main/
        ├── assets/wifi-portal.html         # 独立批量传书页 (/upload)
        └── java/com/yuejian/reader/
            ├── MainActivity.kt             # WebView Activity 与系统选词菜单抑制
            ├── YueJianNativePlugin.kt      # 文件拾取/删除、待入库清单、快照落盘、服务启停
            ├── LanHostForegroundService.kt # 前台常驻服务保活通知栏
            └── WifiTransferServer.kt       # 嵌入式 HTTP 服务 (端口 8899)
```

---

## 局域网 HTTP 接口速览

服务默认监听 `0.0.0.0:8899`，主要接口如下：

| 接口 | 方法 | 作用与行为 |
| --- | --- | --- |
| `/api/ping` | `GET` / `HEAD` | 返回服务端存活状态、运行模式与版本号 |
| `/api/sync/state` | `GET` / `HEAD` | 返回去除 base64 封面的完整同步快照 JSON（含 `books` / `deletedBookIds` / `annotations` / `readingLogs` 等） |
| `/api/sync/covers` | `GET` / `HEAD` | 返回书籍封面映射，支持 `If-None-Match` (`304`) 及 `?ids=id1,id2` 按需过滤 |
| `/api/book-file` | `GET` / `HEAD` | 通过 `?path=` 或 `?name=` 读取手机 `books/` 内文件；限制规范路径在 `booksDir` 内；支持 `Range` (`206` / `416`) |
| `/api/books` | `GET` / `HEAD` | 列出手机 `books/` 目录下的物理文件列表（文件名、字节数、修改时间） |
| `/api/sync/push` | `POST` | 电脑端回推完整快照 JSON；校验结构、大小、同源头、`Host` 与书目骤降拦截 |
| `/api/upload?name=` | `POST` | 流式写入新书至手机 `books/` 并触发入库队列 |
| `/upload` | `GET` / `HEAD` | 返回独立批量拖拽传书网页 (`wifi-portal.html`) |

> **安全与配对保护（v2.3.0+）**：手机端「传书」弹窗内置**「6 位配对码保护」开关**（默认关闭，自家 Wi-Fi 输网址直接访问；开启后电脑浏览器访问书架、同步数据及 `/upload` 传书页均需输入手机显示的 6 位数字配对码，含防爆破限速）。同时默认启用 `Host` 白名单防 DNS Rebinding 与同源校验防 CSRF。

---

## 本地开发与编译 APK

需准备 **Node.js 20+**、**JDK 21** 与 **Android SDK（Platform 35 / Build-Tools 35.0.0）**。

```bash
# 1. 安装依赖与前端构建
npm install
npm run dev       # 本地 Vite 开发预览
npm run build     # 执行 tsc --noEmit && vite build，输出至 dist/

# 2. 同步静态资源至 Android 工程
npx cap sync android

# 3. 首次配置签名密钥（仓库不包含 .jks 私钥文件，请自行生成并妥善保管）
keytool -genkeypair -v -keystore android/app/yuejian-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias yuejian -storepass yuejian123 -keypass yuejian123 -dname "CN=YueJian, OU=Reader, O=YueJian, L=CN, ST=CN, C=CN"

# 4. 编译 Release APK
cd android
./gradlew assembleRelease
```

编译产物路径：`android/app/build/outputs/apk/release/app-release.apk`。

PC 端伴侣可单独运行：`node scripts/yuejian-pc-companion.mjs`，运行后会自动发现局域网内的手机书库主机并代理访问（默认 `http://localhost:18899`）。

---

## 开源致谢

本项目使用了以下优秀开源项目与组件：

- [foliate-js](https://github.com/johnfactotum/foliate-js)（MIT License）— EPUB / MOBI / AZW3 / FB2 / CBZ 解析与分页内核
- [PDF.js](https://github.com/mozilla/pdf.js)（Apache-2.0 License）— PDF 文档渲染引擎
- [Capacitor](https://github.com/ionic-team/capacitor)（MIT License）— Web 与 Android 原生桥接框架
- [JSZip](https://github.com/Stuk/jszip)（MIT / GPLv3）— ZIP / 压缩包处理
- [node-qrcode](https://github.com/soldair/node-qrcode)（MIT License）— 局域网连接二维码生成

---

## 开源协议

本项目基于 **[GNU General Public License v3.0 (GPL-3.0)](./LICENSE)** 开源。

根据 GPL-3.0 协议要求，任何基于本项目源代码进行的修改、二次开发或衍生作品在对外分发时，**均须以兼容的 GPL-3.0 协议开放完整源代码**。
