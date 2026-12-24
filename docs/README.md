# Design notes

🌍 Português: [README.pt-BR.md](./README.pt-BR.md)

Why the plugin works the way it does. What it does and how to use it is in the [README](../README.md), and how to change it in [CONTRIBUTING.md](../CONTRIBUTING.md).

| Document                                               | What it answers                                                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| [Decisions](decisions.md)                              | The main choices and their reasons                                                                                 |
| [Security, identity and authorization](03-security.md) | Which rules the code keeps, how the data of one user is protected, and which findings of the scanners are accepted |
| [Grafana tools](05-tools-mcp.md)                       | What each tool does, what it sends to the provider, and how a change to a dashboard is prepared and saved          |
| [Authorization, tested](09-authorization-poc.md)       | Why the tools run in the browser, and the test that nobody sees more than Grafana shows them                       |
| [Install from GitHub](install.md)                      | How to install the plugin without the Grafana catalog                                                              |
