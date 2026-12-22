# AURA VOX-1 配套软件

AURA VOX-1 是一副开放式 AI 耳机：全天佩戴，能录音整理，也能用语音指挥电脑上的 AI 代理。本仓库是它的软件部分，在没有硬件时用虚拟耳机跑通同一套协议。

```
[ 耳机 / 虚拟耳机 ] ──► [ 链路协议 ] ──► [ 本机桥接 ] ──► [ 执行端：演练 / 外部代理 ]
   麦克风+骨传导            按键 音频 离线录音       │
                                              ├──► 桌面 HUD（悬浮窗）
                                              └──► 记忆 App（手机）
```

## 运行

需要 Node.js 22.18 或更高版本。

```bash
npm install
```

```bash
npm run demo
```

终端会打印三个带令牌的地址：记忆 App、桌面 HUD、虚拟耳机。先打开虚拟耳机，再打开另外两个。

桌面悬浮窗（macOS、Linux），在桥接运行时另开一个终端：

```bash
npm run hud
```

| 快捷键 | 作用 |
|---|---|
| `⌘/Ctrl + Shift + .` | 急停，在任何应用中都有效 |
| `⌘/Ctrl + Shift + 空格` | 显示或隐藏悬浮窗 |

不想启动任何服务时，生成一个可以直接发给别人的演示网页：

```bash
npm run build:single
```

## 按键

| 场景 | 按一下 | 连按两下 | 长按 |
|---|---|---|---|
| 佩戴模式 | 无 | 无 | 切换模式 |
| 记录模式 | 开始或结束录音 | 做标记 | 切换模式 |
| 指挥模式 | 开始说话，再按执行 | 急停 | 切换模式 |
| 代理执行中 | 冻结，再按继续 | **急停** | 冻结 |
| 等待确认 | 同意这一步 | **急停** | 冻结 |
| 已急停 | 解除锁定（需停顿 1.2 秒） | 无 | 无 |

代理执行时，手指一碰到按键就会冻结，不等系统判断这是单击还是双击。

## 配置

全部通过环境变量。默认设置下，除你主动配置的服务外，数据不离开本机。

| 变量 | 默认 | 说明 |
|---|---|---|
| `AURA_HOST` / `AURA_PORT` | `127.0.0.1` / `4170` | 让同一局域网的手机访问时设为 `0.0.0.0`。流量是明文 HTTP，只在可信网络中使用 |
| `AURA_DATA_DIR` | `~/.aura-vox1` | 录音、数据库和访问令牌 |
| `AURA_ASR_URL` | 无 | 语音识别接口，兼容常见的 `/v1/audio/transcriptions` 表单格式，可以是本机服务 |
| `AURA_ASR_KEY` / `AURA_ASR_MODEL` | 无 | 识别服务的密钥和模型名 |
| `AURA_ANALYZER` | `local` | `local` 用本地规则生成纪要；`claude` 把文字稿（不含音频）发送给 Claude API |
| `AURA_CLAUDE_MODEL` | 无 | 使用 `claude` 时必填。凭据由官方 SDK 从环境读取，如 `ANTHROPIC_API_KEY` |
| `AURA_AGENT_CONFIG` | 无 | 外部执行端的配置文件，格式见 [`examples/agent.example.json`](examples/agent.example.json)。不设置时只演练 |

手机浏览器只允许 https 或本机地址使用麦克风，所以通过局域网 HTTP 打开时，手机录音按钮不可用，其余功能正常。

## 目录

| 路径 | 内容 |
|---|---|
| `packages/core` | 协议、手势、安全会话、声音门控、纪要分析、虚拟耳机。没有第三方依赖 |
| `apps/bridge` | 本机服务：HTTP/WebSocket、SQLite、语音识别、外部执行端 |
| `apps/web` | 记忆 App、HUD、虚拟耳机、浏览器演示 |
| `apps/desktop` | 悬浮窗外壳（Electron） |
| [`docs/DESIGN.md`](docs/DESIGN.md) | 设计取舍、已证伪的前提、已知限制 |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | 给固件和方案商的链路协议 |

## 开发

```bash
npm run typecheck && npm test
```
