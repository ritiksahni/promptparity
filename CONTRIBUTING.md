# Contributing

Bug reports and pull requests are welcome. For a large change, open an issue first so we can agree on the approach.

## Make a change

You need Node.js 22 or newer. There is nothing to install.

```sh
git clone https://github.com/ritiksahni/promptparity
cd promptparity
npm test
```

1. Fork the repository and create a branch.
2. Make the change and add a test that fails without it.
3. Run `npm test` and `npm run test:package`.
4. Open a pull request that says what changed and why.

Tests must not call a real model or need an API key. Use made-up data, and never commit recordings, keys or private prompts. Please avoid adding runtime dependencies.

Leave the version number alone. Maintainers change it when they release.

## Release a new version

Merging a pull request does not change what people get from npm. A release does. Only maintainers can do this.

1. Pick the next version. Use a patch such as 0.1.2 for fixes and docs. Use a minor version such as 0.2.0 for new features or changes that could break someone's setup.
2. On a branch, run `npm version 0.1.2 --no-git-tag-version`. Open a pull request with that change and merge it.
3. On GitHub, create a release from `main` with the tag `v0.1.2` and a short note on what changed.

The [release workflow](.github/workflows/release.yml) checks that the tag matches the version, runs the tests and publishes to npm. A published version can't be changed. If something is wrong, release a new one.
