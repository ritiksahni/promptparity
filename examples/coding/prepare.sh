#!/bin/sh
# Run from the PromptParity checkout. All downloaded files stay in the ignored directory.
set -eu
root="$PWD/.promptparity/coding"
base=16fe802a3f96c4c8fa3cd382f1a7577fda0c5321
reference=7c7ec36354f49d1a092cb077fa4881ea4d70ba01
image=python@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76
mkdir -p "$root"
cd "$root"
if [ ! -d click/.git ]; then
  git clone --no-checkout https://github.com/pallets/click.git click
fi
docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
mkdir -p deps
docker run --rm --user "$(id -u):$(id -g)" -v "$root/deps:/deps" "$image" \
  python -m pip install --disable-pip-version-check --no-cache-dir --target /deps \
  pytest==8.4.0 pluggy==1.6.0 packaging==25.0 iniconfig==2.1.0 pygments==2.19.1
for name in base reference; do
  rev="$base"
  if [ "$name" = reference ]; then rev="$reference"; fi
  mkdir -p "$name"
  git -C click archive "$rev" src tests pyproject.toml docs/conf.py > "$name.tar"
  tar xf "$name.tar" -C "$name"
  rm "$name.tar"
done
