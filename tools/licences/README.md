# Licence texts supplied

A few packages state their licence in `package.json` but ship no licence file. `tools/notices.mjs` takes the text from here for such a package only, never in place of a file the package ships.

| File | Package | Taken from |
|---|---|---|
| `koa-compose.txt` | koa-compose 4.1.0 (MIT), part of the trial server through oidc-provider | https://github.com/koajs/compose/blob/master/LICENSE, read 2026-12-20; the 4.1.0 tag has no such file |
