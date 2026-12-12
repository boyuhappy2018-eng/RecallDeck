# RecallDeck · 智能翻卡背词

Mac 原生桌面应用 + iPhone 离线 PWA，支持导入任意单词与定义自动打乱均分、先背一遍再翻卡测验、同 Wi-Fi 双向共享记忆，以及内置在线检查更新。

## 在线地址与下载
- **iPhone 离线版（GitHub Pages）**：<https://boyuhappy2018-eng.github.io/RecallDeck/>
  - 用 iPhone 自带 **Safari** 打开 → 底部分享 → **「添加到主屏幕」**，即可离线全屏使用。
- **Mac 桌面版下载**：前往 [Releases](https://github.com/boyuhappy2018-eng/RecallDeck/releases/latest) 下载 `RecallDeck-macOS.zip`，解压后拖入「应用程序」。
  - 也可在本地项目根目录运行 `./build-mac-app.sh` 重新编译。

## 端口分配约定（避免项目冲突）
- `8765`：DailyReading 专用（勿占用）
- `8792`：RecallDeck 专用局域网同步端口

## 内置更新说明
- **Mac 版**：点击顶栏「同步与更新」→「检查更新」→「一键下载并自动更新」，自动替换 `/Applications/RecallDeck.app` 并保留 `~/Library/Application Support/RecallDeck/state.json` 全部词库与进度。
- **iPhone PWA**：点击「同步与更新」→「检查更新」，发现新版后点「立即刷新升级」，自动保留本地 `IndexedDB` 数据。
