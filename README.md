# LingoLens

![Version](https://img.shields.io/badge/version-1.0.4-2563eb)
![Manifest](https://img.shields.io/badge/manifest-V3-0f766e)
![Browser](https://img.shields.io/badge/browser-Chrome%20%7C%20Edge-475569)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

轻量级浏览器 AI 划词翻译扩展（Manifest V3），零构建依赖，支持 Google Chrome 与 Microsoft Edge，可接入任意 OpenAI 兼容的大模型 API。

## 功能特性

- **划词流式翻译**：选中网页文本即刻弹出浮窗并逐字流式输出，支持即时中止请求、拖拽定位、原文展开/折叠与思考模型标签过滤。
- **弹窗长文本翻译**：点击工具栏图标即可输入或粘贴最多 10,000 字符进行翻译，支持一键互换语言（`⇄`）、快捷复制与临时草稿保留。
- **灵活触发方式**：支持划词自动翻译、关闭自动翻译后仅显示轻量「译」按钮，以及右键菜单与全局快捷键触发（自动补注脚本，免刷新接管已打开标签页）。
- **多服务商与本地模型**：内置 OpenAI、DeepSeek、OpenRouter、Ollama 预设，也支持任意 OpenAI 兼容中转或局域网本地接口。
- **零空载性能与深色适配**：按需挂载 Shadow DOM 浮窗，页面空闲零后台唤醒；原生跟随系统浅色/深色主题。
- **会话级内存缓存**：相同文本短期内直接命中内存缓存，节省 API 额度，关闭浏览器后自动清空。

## 安装方法

支持 **Google Chrome 109+** 与 **Microsoft Edge 109+**（统一基于 Chromium Manifest V3）。

1. 前往 [Releases](../../releases) 下载最新 ZIP 包并解压到长期保留的文件夹（或克隆本仓库使用 `extension/` 目录）。
2. 在浏览器地址栏打开扩展管理页并开启 **开发者模式**：
   - **Chrome**：`chrome://extensions/` → 右上角开启「开发者模式」→ 点击「加载已解压的扩展程序」
   - **Edge**：`edge://extensions/` → 左侧开启「开发人员模式」→ 点击「加载解压缩的扩展」
3. 选择包含 `manifest.json` 的文件夹完成加载。
4. 点击工具栏中的 **LingoLens** 图标，切至「设置」填写 API 地址、模型与密钥并保存。

> 从旧版本原地更新时，在扩展管理页点击刷新按钮即可生效（v1.0.4 新增 `scripting` 权限用于免刷新接管已打开标签页）。

## API 配置

扩展调用 OpenAI 兼容的 `chat/completions` 接口（默认启用 SSE 流式输出，自动兼容非流式 JSON 响应）：

| 服务商 | 默认接口地址 | 默认模型 |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1/chat/completions` | `gpt-4o-mini` |
| DeepSeek | `https://api.deepseek.com/chat/completions` | `deepseek-chat` |
| OpenRouter | `https://openrouter.ai/api/v1/chat/completions` | `openai/gpt-4o-mini` |
| Ollama | `http://localhost:11434/v1/chat/completions` | `qwen2.5:7b` |

其他兼容接口选择 **自定义** 并填写完整 URL 与模型名即可。本机（`localhost` / `127.0.0.1`）、局域网私有地址及 Ollama 预设允许留空 API 密钥。

## 快捷键与交互

| 操作 | 说明 |
| --- | --- |
| `Alt+Shift+T` | 翻译当前选中文字（可在浏览器扩展快捷键页自定义） |
| `Ctrl+Enter` / `⌘+Enter` | 在扩展弹窗中快速提交翻译 |
| `Esc` | 关闭当前网页翻译浮窗并中止进行中的请求 |
| 右键菜单 | 选中文本后右键选择「使用 LingoLens 翻译」 |

## 隐私与安全

- **密钥严格隔离**：API 密钥仅保存在浏览器扩展本地存储中，不向网页内容脚本暴露，也绝不写入网页 DOM 或缓存键。
- **公网强制 HTTPS**：向非本地/非内网接口携带密钥时强制要求使用 HTTPS，防止明文泄露。
- **最小数据传输**：仅将你主动选中或输入的文本发送至你自己配置的 API 服务，扩展本身不收集、不上传任何用户数据。
- **会话级缓存**：翻译缓存与弹窗草稿仅保存在纯内存 `chrome.storage.session` 中，关闭浏览器自动清空。

## 目录结构

```text
LingoLens/
├── extension/            # 扩展源码（直接加载此目录）
│   ├── icons/            # 扩展图标
│   ├── manifest.json     # Manifest V3 清单
│   ├── shared.js         # 共享配置、语言表与安全校验
│   ├── background.js     # 流式/非流式请求、缓存、右键菜单与快捷键
│   ├── content.js / .css # 按需注入的划词翻译浮窗
│   └── popup.html/.css/.js # 弹窗翻译与设置界面
├── LICENSE
└── README.md
```

## 配套项目

如果你同时需要**网页整页/全屏双语翻译**与**网页图片翻译**，欢迎搭配姊妹项目 [**LingoPage**](https://github.com/lwl718/LingoPage) 使用——两者快捷键与样式完全隔离，可同时启用、互不冲突。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
