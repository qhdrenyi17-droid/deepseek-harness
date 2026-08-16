# @deepseek-ai/dsh-client-ui-auth

[English](README.md) | 中文

Web 访问令牌登录门：当部署启用了 `dsh web --access-token <token>` 时，浏览器半边会在 `shell.overlay` 注册一个条目，在浏览器持有有效会话之前，用令牌登录表单覆盖整个界面。同一个门的主机半边位于 `@deepseek-ai/dsh-client-connection`（会话 Cookie 签发、`/api` 与事件 WebSocket 的强制校验）；本包只是浏览器侧的呈现。

未启用令牌或已认证时，登录门什么都不渲染，因此普通的 `dsh web` 完全不受影响。挂载时会探测 `/api/auth/status`；当需要认证时，整个界面切换为登录卡片。提交令牌后，通过 `/api/auth/login` 换取 HttpOnly 会话 Cookie，并恢复被暂停的连接循环（`connection.retry()`）。使用中途会话过期时，连接进入 `auth-required` 状态，登录门无需刷新即可重新出现。密码错误时显示内联错误提示，且不会离开表单。当部署配置了安全问题时，「忘记密码？」入口会把表单切换为安全问答；全部答对即可获得同一个会话。所有服务端操作都通过注入面（`ctx.connection` 句柄位于 `apply` 中）提供，组件只持有自身的表单状态。

文案为双语：插件在 `dsh-client-locale` 的 `auth` 命名空间下注册中英文词典。

## Model Experience

无：登录门只涉及主机传输与界面。它永远不会到达模型——未认证的浏览器无法启动会话，已认证的浏览器行为与之前完全一致。

#### KV Cache effect

无失效；登录门不增加任何模型可见输入。

## Known Limitations and Deferred Work

- **暂无登出界面** — `connection.auth.logout()` 与 `/api/auth/logout` 已存在，但没有应用内入口；会话通过过期或清除 `dsh_session` Cookie 结束。
- **会话在进程内且为单一密钥** — 重启会让所有浏览器重新登录；所有浏览器共享同一个令牌（这正是单一访问令牌的意义；多用户账户不是目标）。
- **恢复答案与密码存放在部署配置中** — `superPassword` 与 `recoveryQuestions` 与 `accessToken` 放在一起（root-only 的 env 文件 / profile 补丁）；能读到它们的人就拥有整个界面，这与 shell 访问同等的信任级别。
