# 阅见 (YueJian) — 私人离线书房

> **当前版本**：`v2.3.0`（Android `versionCode 50`）  
> **包名**：`com.yuejian.reader`（Android `minSdk 26` / `targetSdk 35`）  
> **开源协议**：[GNU General Public License v3.0 (GPL-3.0)](./LICENSE)  
> **定位**：**100% 离线、零账号**的 Android 电子书与漫画阅读器——微信读书式划线与「本章说」批注、一键导出 Markdown、手机当主机电脑浏览器大屏续读（**支持可开关 6 位配对码保护**）、默认简约图标（可随时开启猫娘动态皮肤彩蛋）。

---

## 核心特性

1. **无限书架与离线分类管理**
   - 无藏书上限，彻底移除商业会员、充值币与冗余社交模块，支持 **默认 / 进度 / 书名 / 分类 / 字数 / 书单** 六视图与三层叠放进度书堆。
   - 导入时离线自动分类（`文学小说 / 历史传记 / 社科哲学 / 经管商业 / 心理成长 / 科幻悬疑 / 科普技术 / 漫画绘本 / PDF资料 / 其他`）、估算字数、提取封面或生成排版封面。
   - 支持 **仅移出书架（保留本地文件）** 与 **删除本地副本（保留笔记与统计）**，重新导入同一本书时自动恢复历史笔记与阅读进度。

2. **全格式阅读与排版引擎**
   - 支持 **EPUB（流式与固定版式）、PDF、MOBI、AZW3 / KF8、FB2、CBZ 漫画、TXT**（`txtBookAdapter.ts` 自动识别 UTF-8 / UTF-16 / GB18030 / GBK 并正则切章）。
   - **默认保留原书自带字体**，仅在用户主动选择内置字体（宋体 / 楷体 / 黑体）时覆盖。
   - 支持 **3D 仿真卷曲 / 左右滑动 / 无动画 / 上下滚动** 四种翻页模式，支持跨全书库全文检索与段落直达。
   - **目录交互优化**：当前所在章高亮并显示进度百分比；每章右侧对齐显示起始页码（EPUB/TXT 按位置比例映射，PDF/漫画按物理页 `1..N`）。
   - **50% / 80% 动态剩余时长提醒**（`readingMilestone.ts`）：结合当前会话有效阅读速度自适应预估本卷/本书剩余阅读分钟数。

3. **微信式划线批注 & 起点式「本章说」**
   - 支持 5 色高亮、单波浪线、下划线，不篡改原书 DOM；通过独立透明覆盖层（`QidianOverlay.ts`）在段尾渲染 `💬 N` 气泡与楼层式追评抽屉；固定版式（漫画 / PDF）支持右下角 **`💬 本页说`**。
   - 全局「笔记」中心：最近划线书籍置顶，书内支持 **按章节 / 按最新** 切换，支持导出 Markdown 与全量 JSON 备份。

4. **漫画阅读三件套**
   - **条漫连续滚动模式**（`MangaScrollView.ts`）：基于 `IntersectionObserver` 的虚拟窗口上下连续瀑布流。
   - **大跨页无缝拼接**（`MangaSpreadModal.ts`）：支持双页 0 缝隙拼接、左右互换、上下页切换、90° 横屏旋转及双指缩放平移。
   - **日漫控制增强**（`MangaController.ts`）：RTL 右翻左、全屏去白边沉浸黑底、双指无级缩放（1x–4x）与缩放记忆。

5. **阅读统计与单机成就馆**
   - **5 段统计视图**（`周 / 月 / 年 / 总 / 阅历`）：每日柱状图、年度报告、阅读日历热力图、偏好作者 & 分类词云。
   - **单机成就馆**：内置 **42 枚**纯单机离线成就与多级中国文学读书境界称号。

6. **手机当主机 + 电脑端局域网直连联动**
   - 手机内置 Kotlin 嵌入式 HTTP 服务（默认端口 `8899`，配合 `LanHostForegroundService` 前台保活），电脑同 Wi-Fi 浏览器访问手机局域网地址即可直接大屏阅读手机上的全部书籍。
   - 阅读进度、划线批注与删除操作（通过 `deletedBookIds` 墓碑）双向同步；服务端支持 `Range` `206 Partial Content` 分片流、`ETag` `304 Not Modified` 封面缓存、`HEAD` 响应、`Host` 校验防 DNS Rebinding、同源防 CSRF 及书目骤降保护。

---

## 技术栈与目录结构

- **技术栈**：Capacitor 7 + TypeScript + Vite 6 + `foliate-js` / PDF.js + Android Kotlin

```text
yuejian-reader/
├── public/
│   ├── foliate-js/                         # 第三方开源排版解析内核（运行时 ES Module 加载）
│   └── wifi-portal-preview.html            # 传书网页静态预览（与 android assets 保持同步）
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
│       ├── ReaderView.ts                   # 阅读器壳层、HUD、目录/设置/笔记抽屉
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

> **安全与配对保护（v2.3.0）**：手机端「传书」弹窗内置**「6 位配对码保护」开关**（默认关闭，自家 Wi-Fi 输网址直接访问；开启后电脑浏览器访问书架、同步数据及 `/upload` 传书页均需输入手机显示的 6 位数字配对码，含防爆破限速）。同时默认启用 `Host` 白名单防 DNS Rebinding 与同源校验防 CSRF。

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
