# AutoLearn v2.2 维护预览

AutoLearn 是面向 Windows 的课程辅助工具，提供课程目录浏览、进度核对和本地记录管理。这里保留修复前的源码快照，便于复现问题和跟踪后续改动。

> [!WARNING]
> 本版尚未通过发布验收。**请暂停使用采集功能**。已有 `harvest.json` 损坏或暂时无法读取时，采集可能覆盖原有历史。请先独立备份数据，仅在隔离目录中使用模拟数据测试。

## Windows x64 下载与运行

[下载便携包 ZIP](https://github.com/xpzmskmkt/AutoLearn/releases/download/v2.2.0-preview.1/AutoLearn-v2.2.0-preview.1-win-x64.zip) · [发行说明与校验值](https://github.com/xpzmskmkt/AutoLearn/releases/tag/v2.2.0-preview.1)

1. 下载文件名以 `win-x64.zip` 结尾的附件。GitHub 自动生成的 Source code 压缩包仅包含源码。
2. 将整个压缩包解压到一个新的、可写的目录。不要覆盖旧版本或在压缩包内运行。
3. 确认已安装 Microsoft Edge，双击 `AutoLearn.exe` 打开界面。程序内含 Node.js 运行时，无需单独安装 Node.js。命令行帮助可用 `.\AutoLearn-cli.exe --help` 查看。

程序未签名。首次启动会在程序旁创建本地数据目录。使用后请勿分享整个运行目录，以免泄露登录状态或学习记录。

## 已知问题

- 会话过期或浏览器重启后，程序可能误判登录成功。
- 目录重载时可能访问旧页面。正确率达到 100% 不能证明平台已记录完成。
- 带转义引号和逗号的 CSV 可能导入错列，请保留原文件并检查结果。

## 反馈

请先[搜索已有问题](https://github.com/xpzmskmkt/AutoLearn/issues)，再[提交故障或功能建议](https://github.com/xpzmskmkt/AutoLearn/issues/new/choose)。请提供版本、复现步骤、预期结果和实际结果。

Issue 对外可见。请勿上传个人信息、完整日志、课程链接、账号、浏览器资料、答案库或配置文件。请用虚构数据复现并检查截图。

## 从源码构建与验证

Windows x64，Node.js 22.13 或更高版本，浏览器测试需要 Microsoft Edge。请在独立目录中运行，不要复制原安装的运行数据。

```powershell
npm.cmd ci --ignore-scripts
npm.cmd test
npm.cmd run test:edge
npm.cmd run build
npm.cmd run verify
```

构建会替换当前目录下 `dist` 中的同名产物。验证会检查构建清单并在临时目录测试程序。离线测试未覆盖真实平台。预编译程序见发行附件。

## 项目维护与致谢

本项目基于 AutoLearn v2.2 进行后续维护与升级。原作者希望保持匿名，已授权项目维护者继续维护和公开发布。

### 项目维护者

- [@xpzmskmkt](https://github.com/xpzmskmkt)

### AI 辅助开发与审核

- GPT-6.3 Astra
- Gemini Neon
- Claude Fable 5.2

AI 工具参与源码分析、功能开发、故障排查、自动化测试及独立代码审查。

项目的维护决策与版本发布由维护者负责。

## 许可证

本项目采用 [GNU 通用公共许可证第 3 版](LICENSE)（`GPL-3.0-only`），不提供任何担保。第三方组件的许可与声明见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。
