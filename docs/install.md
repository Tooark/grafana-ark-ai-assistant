# Install from GitHub

🌍 Português: [install.pt-BR.md](./install.pt-BR.md)

For a Grafana that does not get the plugin from the Grafana catalog. It has to be Grafana 13.2 or later on a server of your own: Grafana Cloud does not load unsigned plugins. A release that Grafana has not signed yet is a preview: use it on a server where you accept that.

`0.1.0` below stands for the version. The newest one is in the [latest release](https://github.com/Tooark/grafana-ark-ai-assistant/releases/latest).

## Allow the plugin

Only if the release is not signed. Grafana then loads this plugin without checking who made it. Separate it with a comma from other plugins that are already in the list.

In `grafana.ini`:

```ini
[plugins]
allow_loading_unsigned_plugins = tooark-arkaiassistant-app
```

In a container, the same setting is an environment variable, as below.

## Install it

### In a container

Grafana downloads the plugin when it starts. With Docker Compose:

```yaml
services:
  grafana:
    image: grafana/grafana:13.4.1 # 13.2 or later
    environment:
      GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS: tooark-arkaiassistant-app
      GF_PLUGINS_PREINSTALL_SYNC: tooark-arkaiassistant-app@0.1.0@https://github.com/Tooark/grafana-ark-ai-assistant/releases/download/v0.1.0/tooark-arkaiassistant-app-0.1.0.zip
```

The two variables are the same in the Helm chart of Grafana, under `env`.

### On a server

```bash
sudo grafana cli --pluginUrl https://github.com/Tooark/grafana-ark-ai-assistant/releases/download/v0.1.0/tooark-arkaiassistant-app-0.1.0.zip plugins install tooark-arkaiassistant-app
sudo systemctl restart grafana-server
```

### From the zip file

For a server without internet access, or to check first where the zip was built:

```bash
gh attestation verify tooark-arkaiassistant-app-0.1.0.zip --repo Tooark/grafana-ark-ai-assistant
```

Copy the zip to the server. `--pluginUrl` also takes the path of a file, or you extract the zip into the plugins directory of Grafana, for example `/var/lib/grafana/plugins/`. The result is the folder `tooark-arkaiassistant-app`. Then restart Grafana.

Continue with [Getting started](../README.md#getting-started).

## Update it

Change the version and the address, and do the same again: the new version takes the place of the old one. If you extract the zip yourself, delete the folder first. The settings and what people saved are in Grafana's database and stay.

## Remove it

Ask people to delete their conversations and personal providers first, because removing the plugin deletes nothing of what they stored. [Data of one user](03-security.md#data-of-one-user) describes what to do when that is no longer possible.

In a container, remove `GF_PLUGINS_PREINSTALL_SYNC` before you delete the folder of the plugin, or Grafana installs it again.

To build the plugin yourself, see [Set up](../CONTRIBUTING.md#set-up) in the contributing guide.
