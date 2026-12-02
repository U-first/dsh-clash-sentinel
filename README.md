<h1 align="center">dsh-clash-sentinel</h1>

<p align="center">
  <strong>零依赖 DeepSeek Harness 代理节点体检与智能选路插件：一站式实测延迟抖动、IPPure 风控纯净度与 AI 防降智连通性。</strong>
</p>

<p align="center">
  <a href="https://github.com/U-first/dsh-clash-sentinel/actions/workflows/ci.yml"><img src="https://github.com/U-first/dsh-clash-sentinel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/U-first/dsh-clash-sentinel/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-0F172A?style=flat-square" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-339933?style=flat-square" alt="Node >= 22">
  <img src="https://img.shields.io/badge/runtime%20deps-0-16A34A?style=flat-square" alt="Zero Runtime Dependencies">
  <img src="https://img.shields.io/badge/bundle-%3C80%20KB-2563EB?style=flat-square" alt="Bundle < 80 KB">
  <img src="https://img.shields.io/badge/DSH-Plugin%20v0.1-4B6FFF?style=flat-square" alt="DeepSeek Harness Plugin">
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="#为什么需要它">核心对比</a> ·
  <a href="#四套场景预设">场景预设</a> ·
  <a href="#1-分钟快速开始">快速开始</a> ·
  <a href="#四阶段流水线原理">工作原理</a> ·
  <a href="#dsh-深度集成">DSH 集成</a> ·
  <a href="#探测隔离与安全设计">隔离与安全</a> ·
  <a href="#常见问题">常见问题</a> ·
  <a href="CHANGELOG.md">更新日志</a>
</p>

---

> **一句话说明**：在 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 中装上本插件后，**无需手动配置 External Controller**——插件自动发现本机 **Clash Verge Rev / Mihomo** 命名管道或 Unix Socket，一键对全部代理节点执行 **多轮 P95 延迟抖动 + IPPure / IPInfo / Cloudflare 三源风控共识 + Claude / OpenAI / Gemini / GitHub 防降智直通实测**，列出透明得分排行；默认**安全只读（不擅自切节点）**，开启后可按滞回防抖策略自动切换并在异常时**自动回滚**。

---

## 为什么需要它

普通的 Clash `URLTest` 只测单次 HTTP 延迟，往往把用户切到 **延迟低但被 AI 平台风控/弹验证盾/静默降智的万人骑机房 IP**。`dsh-clash-sentinel` 将“快”与“干净、不降智”合并为一套可观测的工程流水线：

| 维度 | 传统 Clash `URLTest` / 手动测速 | `dsh-clash-sentinel` |
| --- | --- | --- |
| **测速指标** | 单次 `204` 瞬时延迟，易受偶发抖动误导 | **全节点并发初筛 + Top-K 多轮复测**（P50 / P95 / 抖动 / 丢包率） |
| **IP 风险与纯净度** | 完全盲选，分不清机房/广播/高 Bot 占比 IP | **IPPure 风险系数 + 住宅/ISP/机房 + 原生/广播 + 三源定位共识** |
| **AI 防降智检测** | 不感知地区封锁、Cloudflare 盾或静默劫持 | 并行实测 **Claude / OpenAI / Gemini / GitHub**，识别地区拦截、CF 验证盾、认证门户劫持与非 443 异常跳转 |
| **零配置接入** | 常需手动开 `external-controller` 和填 Secret | 自动发现 **Clash Verge Windows 命名管道**、macOS/Linux **Unix Socket** 与 `verge.yaml` 代理端口，兼容 HTTP 回退 |
| **切换安全性** | 波动即频繁来回切，容易打断长对话 | **默认不自动切换**；开启后采用 **EMA 历史平滑 + 滞回阈值 + 冷却期 + 切换后连通校验与自动回滚** |
| **运行开销** | 额外脚本或常驻外部程序 | **0 第三方运行时依赖**，Host / Client 单文件均 `< 80 KB`，真正一键热插拔零残留 |

---

## 四套场景预设

内置 3 套即用策略与 1 套可视化自定义权重模式，在设置页卡片中一键切换：

| 预设 ID | 场景名称 | 权重（纯净度 / AI / 网络） | AI 受限总分上限 | 适用场景 |
| --- | --- | --- | --- | --- |
| `ai-guard` | **AI 防降智（默认推荐）** | `35% / 35% / 30%` | **`45` 分** | 日常高频使用 Claude / ChatGPT / Gemini / GitHub，杜绝地区受限与高风险 IP 降智 |
| `balanced` | **均衡日常** | `30% / 20% / 50%` | `60` 分 | 兼顾网页浏览流畅度、基础 IP 纯净度与主流 AI 可达性 |
| `low-latency` | **极速低延迟** | `15% / 10% / 75%` | 无上限 | SSH、大文件拉取、依赖包同步及对最低 P95 延迟敏感的实时交互 |
| `custom` | **自定义权重** | 滑块自由配比（一键归一化） | 跟随自定义 | 针对个人节点池精细调整三项权重 |

---

## 1 分钟快速开始

前置环境：**Node.js >= 22**、**DeepSeek Harness (DSH)**、以及运行中的 **Clash Verge Rev / Mihomo**。

### 第 1 步：安装插件

#### 方式 A：DSH Desktop 图形界面（推荐，零命令行）

1. 打开 DeepSeek Harness，进入 **插件（Plugins） → 添加插件（Add plugin）**。
2. 输入 `github:U-first/dsh-clash-sentinel`。
3. 点击 **安装** 并 **启用**（也可以直接在对话里让 DSH 帮你安装这个 GitHub 仓库）。

> **提示**：由于 DSH Desktop 使用独立的桌面端 profile，推荐直接在应用内 **插件 → 添加插件** 安装；若在命令行操作，请确认 `--profile` 与当前宿主一致。

#### 方式 B：命令行安装（DSH Web / CLI）

```bash
dsh plugin --profile web add github:U-first/dsh-clash-sentinel
```

#### 方式 C：本地源码克隆与挂载

```bash
git clone https://github.com/U-first/dsh-clash-sentinel.git
cd dsh-clash-sentinel
pnpm install
npm run check
npm run deploy:local
```

---

### 第 2 步：3 步完成首次体检

安装启用后，点击左侧边栏底部 **「代理优选」** 按钮或打开 **设置 → 代理优选（Clash Sentinel）**：

1. **步骤 1（自动完成）**：插件自动探测本机 Clash Verge / Mihomo 连接状态与本地 `mixedPort`，选择目标 `Selector` 策略组（留空则自动识别主策略组）。
2. **步骤 2**：选择使用场景（推荐默认 **「AI 防降智」**）。
3. **步骤 3**：确认切换策略——默认 **关闭自动切换**（仅测速与排行推荐，安全无打扰）；按需开启自动切换、后台定时巡检或节点连续失联自动故障转移（Failover）。

点击顶部 **「立即测速优选」**，约 40–55 秒后即可在页面内嵌的 **节点排行与审计** 表格中查看每个节点的延迟、IPPure 风险、AI 直通明细，并支持一键手动切换或固定（Pin）节点。

---

## 四阶段流水线原理

```mermaid
flowchart LR
  S1["Stage 1 · 智能过滤<br/>剔除非叶子组 / 内置项 /<br/>流量到期信息节点（保留固定节点）"]
  S2["Stage 2 · 并发延迟漏斗<br/>全量并发初筛 + Top-K 多轮复测<br/>P50 / P95 / 抖动 / 丢包率"]
  S3["Stage 3 · 隔离深探 & 去重<br/>出口 IP 隔离自检 + LRU/Singleflight<br/>IPPure / IPInfo / CF + AI 4 目标并行"]
  S4["Stage 4 · 评分与安全决策<br/>多维加权 + EMA 平滑 + 滞回防抖<br/>切换后连通验证 & 异常自动回滚"]

  S1 --> S2 --> S3 --> S4
```

- **单飞去重（LRU + Singleflight）**：共享同一出口 IP 的中转/落地节点自动复用 IP 风控与 AI 探测缓存，大幅降低对第三方风控接口的请求频次与 429 限流风险。
- **不污染历史评分**：单次探测失败不覆盖正常历史 EMA 均分，仅叠加失联扣分；当风控源全部限流/不可用时，按保守未验证基准（`42 - 15`）扣分，避免未验证节点反超已验证优质节点。
- **防震荡滞回**：非强制切换时必须满足 `scoreDelta > 0 && scoreDelta >= hysteresisDelta` 且超过冷却期才切换；即使将滞回阈值设为 `0`，同分节点也不会因微弱延迟抖动来回震荡。

---

## DSH 深度集成

### 1. Web GUI 原生体验
- **侧边栏状态胶囊**：随时展示当前连接状态、活动节点或实时测速进度。
- **引导式设置页 + 内嵌排行与审计面板**：支持按「全部 / 仅深度探测 / 仅达标」与关键词筛选，展开任意节点查看分项得分、加扣分原因、三源定位共识与 AI 站点明细，并查阅最近切换审计日志。
- **实时 SSE 通知与自定义 ToolView**：后台故障转移、隔离自检降级或回滚异常会推送右下角 Toast 告警；对话中调用插件工具会自动渲染结构化卡片。

### 2. Agent 工具（3 个）

| 工具名 | 能力说明 |
| --- | --- |
| `clash_sentinel_status` | 查询控制器连接状态、活动策略组、当前节点、健康巡检与最近排行摘要（支持 `refresh: true` 重新发现） |
| `clash_sentinel_evaluate` | 触发全流程分级评估（可选 `group`、`profile`、`topK`、`autoSwitch`） |
| `clash_sentinel_switch` | 手动切换目标策略组节点，内置切换后连通性验证与失败自动回滚 |

### 3. 斜杠命令 `/proxy-check`

```text
/proxy-check                                  # 按当前配置运行评估（默认不自动切换）
/proxy-check status                           # 查看控制器连接与当前节点状态
/proxy-check health                           # 对当前活动节点执行轻量健康探活
/proxy-check --auto --profile=ai-guard --top=10
/proxy-check --force --no-cache               # 忽略缓存并强制切至最优节点
/proxy-check switch "🇯🇵日本高速01"            # 手动切换指定节点并验证连通性
```

---

## 探测隔离与安全设计

### 探测隔离模式（`isolationMode`）

深度探测需经由本地 `mixedProxyUrl` 访问风控与 AI 目标站，支持三种隔离策略：

- **`auto`（默认）**：检测到与 `targetGroup` 不同的独立 `probeGroup` 时自动走零打断隔离；否则回退到 `snapshot-rollback` 事务快照回滚。
- **`probe-group`（零打断严格模式）**：强制要求配置独立 `Selector` 组（缺失则直接返回 `ISOLATION_UNAVAILABLE`，绝不静默切换主组）。需在 Clash 规则中将探测域名分流至该策略组：

  ```yaml
  rules:
    - DOMAIN-SUFFIX,cloudflare.com,PROBE_GROUP
    - DOMAIN-SUFFIX,ippure.com,PROBE_GROUP
    - DOMAIN-SUFFIX,ipinfo.io,PROBE_GROUP
    - DOMAIN-SUFFIX,ipify.org,PROBE_GROUP
    - DOMAIN-SUFFIX,claude.ai,PROBE_GROUP
    - DOMAIN-SUFFIX,chatgpt.com,PROBE_GROUP
    - DOMAIN-SUFFIX,gemini.google.com,PROBE_GROUP
    - DOMAIN,api.github.com,PROBE_GROUP
  ```

  每次深探前会自动执行 **出口 IP 隔离自检**（1 次基线 + 最多 2 个不同候选）：
  - 若切换 `probeGroup` 后出口 IP 始终未变（规则未生效），立即回滚并标记 `ISOLATION_NOT_EFFECTIVE`，跳过污染深探并发出告警；
  - 若基线出口 IP 探测全部失败，保守降级为 `ISOLATION_CHECK_SKIPPED` + `isolationDegraded: true`，仅保留初筛延迟；
  - 若无可用区分候选（例如仅 `topK = 1` 且就是当前节点），标记 `ISOLATION_CHECK_SKIPPED` 并提醒用户。
- **`snapshot-rollback`（事务快照回滚）**：显式轮换 `targetGroup` 并在 `finally` 中保证恢复原节点；若恢复遇控制器瞬断，支持 `DIRECT` 中间态保护与指数退避重试（3 次），失败后发出 `restore-failed` 告警。

### 安全与热插拔边界

- **SSRF 防护**：控制器与代理地址默认仅允许本地回环；即使显式放开局域网远端控制器，依然永久封禁 `0.0.0.0/8`、云元数据/链路本地（`169.254.0.0/16`、`fe80::/10`、`fd00:ec2::254`）与组播段。
- **凭据脱敏与路由鉴权**：日志与错误信息自动脱敏 `Bearer`/`Basic` 认证头、URL 账密及 `token`/`api_key`/`secret`/`sig`/`sign`/`Signature` 等敏感查询参数；全部写操作 HTTP 路由强制校验 DSH `connection.browserAuth` 会话 Cookie。
- **真正一键热插拔**：卸载或停用插件时，自动中止在途探测、恢复挂起快照、销毁 Keep-Alive `http.Agent`、关闭全部 SSE 连接与定时器，并从前端移除所有注册 Slot 与 `<style>` 标签，零残留退出。

---

## 常见问题

<details>
<summary><b>一次完整测速大概要多久？为什么 Stage 3 深探不是全节点并发？</b></summary>

在默认 `Top-K = 15`、`latencyRounds = 3` 下，完整流程通常耗时 **50–56 秒**（其中 `probe-group` 预检约占 4–10 秒）。Stage 2 全量测速与单节点内 4 个 AI 目标、3 个风控源均高度并发；而 Stage 3 跨节点深探需按序轮换，是因为 Mihomo 将 `mixedPort` 流量绑定到静态策略组，运行时 API 不支持在不重载配置的前提下动态创建多路独立监听端口。

</details>

<details>
<summary><b>如果 IPPure 限流（429）或部分探测失败，分数怎么算？</b></summary>

- **风控部分降级**：单个源失败时自动降权置信度并由其余源补齐；
- **风控全部失败（界面标注「风控未测」）**：延迟与 AI 得分仍正常计算，纯净度采用保守未验证基准（`42` 分并叠加 `-15` 扣分），不会让未验证节点排在已验证优质节点前面；
- **仅初筛节点（未进 Top-K）**：明确标注「仅初筛」，纯净度与 AI 采用 `30` 分（`-20` 扣分）的保守基线。

</details>

<details>
<summary><b>仓库分层架构与本地开发测试命令</b></summary>

全仓严格遵循单向依赖 DAG：`shared → core → adapters → engine → host / client`（由 `test/engineering.test.ts` 自动强制校验）：

```text
dsh-clash-sentinel/
├── cordis.patch.yml          # DSH bundle 挂载清单
├── package.json              # 零运行时依赖插件元数据
├── scripts/
│   ├── build.mjs             # esbuild 双端构建 + 零依赖 & 80 KB 体积门禁
│   └── deploy-local.mjs      # 本地 DSH profile 同步与卸载脚本
├── src/
│   ├── shared/               # 纯类型、预设、零依赖契约校验、错误码与 SSRF/脱敏工具
│   ├── core/                 # 纯确定性算法（过滤、多维评分、EMA、滞回决策）— 零 I/O
│   ├── adapters/             # 外部边界（Mihomo 客户端、proxyFetch、风控源、AI 探测、隔离会话）
│   ├── engine/               # 有状态编排（LRU+Singleflight 缓存、四阶段流水线、调度器、服务）
│   ├── host/                 # DSH Cordis Host 绑定（HTTP/SSE 路由、Agent 工具、/proxy-check）
│   └── client/               # DSH Web GUI（侧边栏胶囊、3 步向导、节点排行/审计、Toast、ToolView）
└── test/                     # 43 项单元测试、架构/安全契约测试与本地 Mock 端到端集成测试
```

```bash
pnpm install
npm run check          # tsc 类型检查 + 零依赖压缩构建 + 体积门禁 + 43 项全量测试
npm run deploy:local   # 同步到本机 DSH profile
```

</details>

---

## 致谢与许可证

设计灵感参考了社区优秀的 Clash 节点检测与智能优选实践（如 [tombcato/clash-ip-checker](https://github.com/tombcato/clash-ip-checker)、[Uddoo/mihomo-smart-selector](https://github.com/Uddoo/mihomo-smart-selector)）。

本项目基于 [MIT License](LICENSE) 开源。
