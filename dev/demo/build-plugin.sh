#!/bin/sh
# Compila o plugin em dist/ dentro de um container, para que um clone novo só precise do Docker. Não faz nada quando
# dist/ já tem o plugin: o do seu `pnpm build`, o do CI ou o conteúdo do zip publicado.
#
# Uso (docker-compose.yaml): a raiz do repositório montada em /repo, em uma imagem node:*-alpine.
set -eu

case "$(uname -m)" in
  x86_64) arch=amd64 target=build:linux ;;
  aarch64) arch=arm64 target=build:linuxARM64 ;;
  *) echo "no build target for $(uname -m)" >&2 && exit 1 ;;
esac

if [ -f /repo/dist/plugin.json ] && [ -f "/repo/dist/gpx_arkaiassistant_linux_$arch" ]; then
  echo "dist/ already has the plugin for linux/$arch: nothing to build"
  exit 0
fi

echo "dist/ has no plugin for linux/$arch: building it (needs internet, takes some minutes)"
# O container roda como root, mas dist/ é do dono do repositório.
owner=$(stat -c %u:%g /repo/package.json)
mkdir -p /repo/dist
chown "$owner" /repo/dist
apk add --no-cache go git >/dev/null

# Uma cópia, para não misturar o node_modules desta imagem com o do seu computador.
mkdir -p /build
tar -C /repo --exclude=./node_modules --exclude=./dist --exclude=./.git -cf - . | tar -C /build -xf -
cd /build

# O pnpm na versão do projeto, pelo npm: o Corepack não vem mais com o Node a partir da versão 25.
npm install -g --allow-scripts=pnpm "$(node -p 'require("./package.json").packageManager.split("+")[0]')"
pnpm install --frozen-lockfile
pnpm run build
# "auto": quando o go.mod pede um Go mais novo que o do Alpine, ele é baixado. O padrão do Alpine é parar com um erro.
GOTOOLCHAIN=auto go run github.com/magefile/mage@v1.15.0 "$target"

cp -R dist/. /repo/dist/
chown -R "$owner" /repo/dist
echo "dist/ is ready"
