# Contributing to Extra Model / 参与贡献

Thank you for helping improve **Extra Model**! / 感谢你参与完善 **Extra Model**！

## Development Setup / 本地开发

Prerequisites / 环境要求: Node.js 20+

```bash
git clone https://github.com/zhengbi333/antigravity-extra-model.git
cd antigravity-extra-model
npm install
npm run typecheck
npm run build
npm test
```

To test your local changes inside Google Antigravity:

```bash
npm run install-plugin
```

## Pull Request Checklist / 提交 PR 前检查

1. **No secrets or personal data**: Never commit `providers.json`, `data/`, `.env*`, personal paths, or private API endpoints.
2. **Keep runtime dependency-free**: Both `dist/server.mjs` and `dist/app.html` are bundled into standalone files by `scripts/build.mjs` so end users can install without `node_modules`.
3. **Pass all checks**: Ensure `npm run typecheck`, `npm run build`, and `npm test` pass cleanly.
4. **Preserve bilingual support**: Keep user-facing UI strings in `ui/i18n.ts` updated for both English (`en`) and Simplified Chinese (`zh`).
