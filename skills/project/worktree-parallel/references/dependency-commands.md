# worktree-parallel: 依存のセットアップのコマンド

本体（`SKILL.md`）の Step 4「依存セットアップの原則」に従い、その worktree で最初に install・ビルドが必要になったときに読む。

## Node.js（install が必要になった時点で実行）

```bash
if [ -f pnpm-lock.yaml ]; then
  pnpm install --prefer-offline    # 共有 store からハードリンクされ高速
elif [ -f yarn.lock ]; then
  yarn install --prefer-offline
elif [ -f package-lock.json ]; then
  npm ci --prefer-offline
elif [ -f package.json ]; then
  npm install --prefer-offline
fi
```

本体の `node_modules` を借りると pnpm のワークスペースリンクや `pnpm exec` が本体の版を指す。製品の検証には対象の Linux 環境で install した依存か、製品の Linux 向け CI を使う。異なる OS で作った `node_modules` は共用しない。

## Gradle（worktree 作成時にはビルドしない）

Gradle のキャッシュ（`~/.gradle`）は worktree 間で共有されるため、事前のフルビルドは不要。テスト実行などでビルドが必要になった時点で実行する。

```bash
# ビルドが必要になった時点でのみ（例: テスト実行前）
./gradlew build -x test --build-cache
```

## Python（install が必要になった時点で実行）

```bash
if [ -f requirements.txt ]; then pip install -r requirements.txt; fi
if [ -f poetry.lock ] || grep -q '^\[tool\.poetry\]' pyproject.toml 2>/dev/null; then poetry install; fi
```
