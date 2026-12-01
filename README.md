# Side Input

**English** | [中文版](docs/README.zh-CN.md) | [Deutsch](docs/README.de.md)

Send screenshots and interactive pages from a local coding agent to your iPad. Write on a screenshot, review a website's front end, or try a touch interaction. The agent can define the page and controls for each task. Side Input helps you work more efficiently with your agent and improves the experience. You can easily send handwritten annotations to your agent without a dedicated drawing tablet.

![A coding agent sends a page to an iPad for markup.](docs/assets/side-input-workflow.webp)

## Install

Copy either request below into your agent's chat to install Side Input.

**Project install**

```text
Use this repository to install Side Input for the current project and open a test canvas. https://github.com/AndrewKTevis/side-input
```

**User install**

```text
Use this repository to install Side Input for my user account so I can use it across projects, then open a test canvas. https://github.com/AndrewKTevis/side-input
```

Side Input is a lightweight local tool that runs from source with Node.js 22 or later. An agent that can run commands on your computer can follow the install guide. Codex and other local agents can use stdio MCP or the Node SDK.

[Install guide](docs/AGENT_INSTALL.md)

## Use on an iPad

1. Ask your agent to use Side Input to send a screenshot, mockup, or interactive page to your iPad.
2. Connect the device and computer to the same local network. Open the task link or scan the QR code on the iPad.
3. Mark up the page or try the interaction. Tap **Send** and ask the agent in the original conversation to read the result.

The interface is available in English and Chinese.

Touch input and compatible pens should work on Android. Android support is untested.

[Examples](examples/README.md) | [API](docs/API.md) | [Custom pages](docs/CUSTOM_APPS.md) | [Tested setups](docs/VERIFICATION.md)

[QR code notices](vendor/qrcode/NOTICE.md) | [Font license](public/fonts/Roboto-OFL.txt)
