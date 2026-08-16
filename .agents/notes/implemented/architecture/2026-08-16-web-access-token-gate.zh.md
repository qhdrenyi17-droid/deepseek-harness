# Agent Note: 面向远程 `dsh web` 实例的 Web 访问令牌门

Status: implemented

[English](2026-08-16-web-access-token-gate.md) | 中文

## Problem

Web GUI 是一个远程代码执行面：`session.prompt` 驱动一个能运行 bash 的 agent，而浏览器信任栅栏（[api 浏览器信任边界](2026-07-28-api-browser-trust-boundary.md)）是混淆代理人防御，明确不是认证。任何可被操作者本人以外的设备访问到的实例——隧道、端口转发、局域网绑定或共享桌面——都会让所有能打开这个链接的人完全控制宿主机。文档直接写明（"没有 TLS、认证或 origin 策略"），CLI 也以"在远程访问具备认证层之前"为由拒绝 `--host 0.0.0.0`，但当时并不存在这样的认证层，唯一安全的部署只能是纯回环。

## Decision

在 `/api` 载体上加入一个可选访问令牌门。配置了 `accessToken` 的部署（web 应用的 `--access-token` 标志）要求每个 `/api` 请求和每个事件 WebSocket upgrade 都携带会话 Cookie；没有会话的请求应答 401，upgrade 在任何事件帧发出前被拒绝。该门（`dsh-client-connection/src/access-gate.ts`）在信任栅栏之后运行，保留自己的三个无需认证的端点，且是刻意设计的单一共享密钥，而不是用户账户：

- `POST /api/auth/login` 用恒定时间比较（SHA-256 + `timingSafeEqual`，先哈希以归一化长度）把提交的令牌与配置的密钥比对，并签发随机 HttpOnly `SameSite=Strict` 会话 Cookie。会话保存在进程内 Map 中，寿命为 `sessionTtlMs`（默认 7 天）；重启会让所有浏览器重新登录。只有当请求本身已通过 TLS 到达时 Cookie 才标记 `Secure`——服务器只讲明文 HTTP，TLS 仍是代理的职责，并按此记录在文档中。
- `POST /api/auth/logout` 删除会话并清除 Cookie；`GET /api/auth/status` 返回 `{ enabled, authenticated }`，供浏览器判断是否需要登录。
- `dsh-client-connection` 的 Config 新增 `accessToken`（空字符串会让加载明确报错）与 `sessionTtlMs`；web 启动提供方解析 `--access-token`；`cordis.patch.yml` 中的 connection 行从 `webStartup` 读取该值。

客户端侧：传输层现在区分 HTTP 401（来自 `dsh-host-apiproxy/client` 的 `TransportHttpError`）与其他故障；`ConnectionController` 在遇到 401 时把循环停在新状态 `auth-required`，而不是永远重试，登录后经 `retry()` 恢复。`ctx.connection` 句柄新增 `auth` 面（`status`/`login`/`logout`）、`state` 可观察源与 `retry()`。新的 `dsh-client-ui-auth` 插件在 `shell.overlay` 注册一个条目：全屏登录卡片，仅在界面被门控且浏览器没有会话时显示，因此普通的未门控 `dsh web` 不会多渲染任何东西。使用中途会话过期时，无需刷新即可让登录门重新出现（连接报告 `auth-required`，登录门重新检查）。

## Alternatives considered

- **HTTP Basic Auth。** 已拒绝：浏览器不会把 `Authorization` 附加到 WebSocket 握手，事件下行通道永远无法建立；Cookie 是同源下唯一同时流向 fetch 与 WebSocket 的凭据。
- **`localStorage` 存 Bearer 令牌 + 请求头。** 已拒绝：WebSocket 无法设置请求头（令牌会泄漏到查询串或子协议里），而 HttpOnly Cookie 让密钥留在 JS 可读存储之外。
- **仅用反向代理认证。** 保留为 TLS 的配套建议，但那是部署基础设施，不是产品答案；内置门无需额外服务即可覆盖隧道与局域网场景。

## Consequences

- 门启用后，任何 `/api` 方法与两条事件下行通道都天然被覆盖——与载体级信任栅栏一样，没有留给将来遗忘的逐方法决策。
- 门是可选且默认关闭的：现有回环与可信网络部署的行为完全不变；`--access-token` 把界面切换为密码门控。
- 公网部署应把令牌与代理处的 TLS 搭配使用；暂无应用内登出界面（调用方可用 `connection.auth.logout()`）。恢复层保证操作者不会把自己锁在外面：`superPassword`（登录端点始终接受的独立凭据）与可选的 `recoveryQuestions`（只下发问题文本，答案经内存哈希比较）。失败尝试按对端限速（HTTP bridge 盖戳的 `x-dsh-peer`）——登录在连续失败后锁定，恢复通道更早且更久；阈值是固定的安全不变量。当 `trustedHosts` 声明了远程权威却没有令牌时，连接插件会在启动时警告（采纳 OpenClaw 的非回环认证护栏，作为警告；硬性要求可后续跟进）。
- 浏览器信任栅栏仍是可达性/CSRF 边界；令牌门是认证边界。`--host 0.0.0.0` 在 CLI 层仍被拒绝——远程服务仍然经由隧道或代理，并配合 `--trusted-host`。
