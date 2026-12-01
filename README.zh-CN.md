# Side Input

[English](README.md) | **中文版** | [Deutsch](README.de.md)

让本地 Agent 把截图或交互页面发到 iPad。你可以手写批注、审阅网站前端，也可以试用触控交互。Agent 可以为每项任务自行编写页面和控件。直接在页面上指出要改的地方，和 Agent 配合时就能少花时间解释。

![Agent 把页面发到 iPad，用户用笔圈出需要调整的地方。](docs/assets/side-input-workflow.webp)

## 安装

你可以用自然语言让 Agent 安装 Side Input。任选下面一句，连同仓库链接复制给 Agent 即可。

**项目级安装**

> 请按本仓库的安装指南为当前项目安装 Side Input 并打开一张试笔画布。 <https://github.com/AndrewKTevis/side-input>

**用户级安装**

> 请按本仓库的安装指南为我的电脑账号安装 Side Input，让这个账号下的项目都能用，再打开一张试笔画布。 <https://github.com/AndrewKTevis/side-input>

Side Input 是一个轻量的本地工具，电脑装有 Node.js 22 或更新版本就能直接运行。能在本机运行命令的 Agent 可以按安装指南完成接入。Codex 和其他本地 Agent 可以使用 MCP stdio 或 Node SDK。

[安装指南](docs/AGENT_INSTALL.md)

## 在 iPad 上使用

1. 让 Agent 使用 Side Input 把页面截图、设计稿或交互页面发到 iPad。
2. 请将设备与电脑连接到同一局域网。在 iPad 上打开任务链接或扫描二维码。
3. 标注或试用后点 **发送**。回到原对话，让 Agent 读取结果。

界面支持英文和中文。

安卓设备的触控和兼容手写笔预计可以使用，目前未测试。

[示例](examples/README.md) | [接口文档](docs/API.md) | [自定义页面](docs/CUSTOM_APPS.md) | [验证记录](docs/VERIFICATION.md)

[二维码组件声明](vendor/qrcode/NOTICE.md) | [字体许可](public/fonts/Roboto-OFL.txt)
