# Majir Claude plugin

The plugin lives in [`plugin/`](plugin/). Its README covers what it does, what it sends and how to connect.

To verify Claude-pure directory compliance on `plugin/` and build a deterministic OpenAI portal upload ZIP in `dist/majir-plugin-v<version>.zip` (injecting `extensions["com.openai"]` only into the archive), run `npm run build:zip` (`node scripts/build-portal-zip.mjs`).

To report a security issue, see [SECURITY.md](SECURITY.md).
