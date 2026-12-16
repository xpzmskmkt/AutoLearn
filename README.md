# AutoLearn v2.2 维护预览

AutoLearn 是面向 Windows 的课程辅助工具，提供课程目录浏览、进度核对和本地记录管理。这里保留修复前的源码快照，便于复现问题和跟踪后续改动。

> [!WARNING]
> 本版尚未通过发布验收。**请暂停使用采集功能**。已有 `harvest.json` 损坏或暂时无法读取时，采集可能覆盖原有历史。请先独立备份数据，仅在隔离目录中使用模拟数据测试。

## 已知问题

- 会话过期或浏览器重启后，程序可能误判登录成功。
- 目录重载时可能访问旧页面。正确率达到 100% 不能证明平台已记录完成。
- 带转义引号和逗号的 CSV 可能导入错列，请保留原文件并检查结果。

## 反馈

请先[搜索已有问题](https://github.com/xpzmskmkt/AutoLearn/issues)，再[提交故障或功能建议](https://github.com/xpzmskmkt/AutoLearn/issues/new/choose)。请提供版本、复现步骤、预期结果和实际结果。

Issue 对外可见。请勿上传个人信息、完整日志、课程链接、账号、浏览器资料、答案库或配置文件。请用虚构数据复现并检查截图。

## 本地验证

Windows x64，Node.js 22.13 或更高版本，浏览器测试需要 Microsoft Edge。请在独立目录中运行，不要复制原安装的运行数据。

```powershell
npm.cmd ci --ignore-scripts
npm.cmd test
npm.cmd run test:edge
npm.cmd run build
npm.cmd run verify
```

构建会替换当前目录下 `dist` 中的同名产物。验证会检查构建清单并在临时目录测试程序。离线测试未覆盖真实平台。仓库不附带预编译程序、登录状态或运行记录。

## 项目来源与维护

AutoLearn v2.2 的原作者希望保持匿名，已授权项目维护者进行升级、维护和源码公开。

- 项目维护者 [@xpzmskmkt](https://github.com/xpzmskmkt)
- AI 协作工具 GPT-6.3 Astra 与 Gemini Neon，参与代码维护、测试和独立审查。

## 许可

本仓库暂未指定开源许可证。如需再分发或另作授权使用，请先联系项目维护者。
