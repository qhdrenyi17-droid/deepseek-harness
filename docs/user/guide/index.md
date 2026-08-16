# Use the Web UI

English | [中文](index.zh.md)

Start the Web UI through the [root README](../../../README.md#run); the command prints its URL. This guide begins after that server is running. The `dsh` process uses its invoking directory as the default filesystem location, but a fresh Web UI has no selected workspace until you add one.

## Protect access with a token

The server binds `127.0.0.1` by default, so only this machine can open the UI. The moment the instance is reachable beyond it — a tunnel, port forwarding, or a shared machine — anyone who can open the URL can operate the agent, which is full remote control of the host. If that matters, start with an access token and the page will ask for it before anything works:

```sh
dsh web --access-token <a long random secret>
```

Every browser must then sign in through a login screen; sessions last seven days. For an instance reachable from the internet, also terminate TLS at a reverse proxy in front of the server (the token travels over whatever hop you put there).

## Configure a model

Open **Settings → Models**, enter a DeepSeek API key, and save it. The model route becomes usable immediately without restarting the server.

The [model configuration guide](./providers.md) covers other providers and custom OpenAI-compatible endpoints.

## Choose a workspace

Click **Choose workspace**, add the project directory where you started `dsh`, and select it. The session composer remains unavailable until a workspace is selected.

## Run a task

Start a session and send:

> Summarize this repository and identify its main packages.

The agent can read and edit workspace files, run commands, delegate work, and maintain a plan. The Web UI asks before operations that require approval under the active permission policy.

## Continue

- [Configure models](./providers.md)
- [Use the Python SDK](./python-sdk.md)
- [Use other CLI modes](../../../apps/cli/README.md)
- [Develop a plugin](../develop/basic/)
