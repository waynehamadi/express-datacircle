# @datacircle/express

Find the best GTM APIs. We benchmark all the GTM APIs and we put the results on our website. GTM means go-to-market. GTM APIs are the APIs sales and marketing teams use.

Our website: https://datacircle.dev

This package is Express middleware. The middleware adds a `req.datacircle` object to each request. `req.datacircle` calls Datacircle's open API at https://api.datacircle.dev/v1. You need no key and no account.

| Method | What the method gives | Call |
| --- | --- | --- |
| `listApis()` | Every GTM API on Datacircle, with the API's slug, number of plans, number of providers and best plan | `GET /apis` |
| `bestPlans(slug, { limit })` | One API's plans, best score out of 100 first. Each plan comes with a rank and a price per 1,000 calls | `GET /apis/{slug}/best` |
| `searchPlans({ api, query, sort, limit, offset })` | Plans that match a provider or plan name, on all APIs or on one API. You can sort them by score, provider or price | `GET /plans` |
| `provider(slug, { plans })` | The APIs a provider sells, and the provider's rank on each API | `GET /providers/{slug}` |

The package has a router. The router answers `GET /apis`, `GET /apis/{slug}/best`, `GET /plans` and `GET /providers/{slug}` from your app's own address. The package works on Express 4 and 5, with Node 20 or later.

## Install

```bash
npm install @datacircle/express
```

## Add the middleware

```js
const express = require('express')
const { datacircle } = require('@datacircle/express')

const app = express()
app.use(datacircle())

app.get('/best/:slug', async (req, res, next) => {
  try {
    res.json(await req.datacircle.bestPlans(req.params.slug, { limit: 3 }))
  } catch (err) {
    next(err)
  }
})

app.listen(3000)
```

`GET /best/email-finder` answers with the three best plans to find a person's work email. Each plan has a rank, a provider, a score, a price per 1,000 emails and a page on datacircle.dev.

## Mount the router

```js
const { datacircleRouter } = require('@datacircle/express')

app.use('/datacircle', datacircleRouter())
```

| Path on your app | Datacircle API call |
| --- | --- |
| `GET /datacircle/apis` | `GET /apis` |
| `GET /datacircle/apis/:slug/best?limit=3` | `GET /apis/{slug}/best` |
| `GET /datacircle/plans?api=&query=&sort=&limit=&offset=` | `GET /plans` |
| `GET /datacircle/providers/:slug?plans=best` | `GET /providers/{slug}` |

The router sends the Datacircle API only the Datacircle API's own query parameters. The router passes any other path or method to your app's next route.

With ES modules or TypeScript:

```ts
import express from 'express'
import { datacircle, datacircleRouter } from '@datacircle/express'

const app = express()
app.use(datacircle())
app.use('/datacircle', datacircleRouter())

app.get('/bright-data', async (req, res) => {
  const { plans } = await req.datacircle.searchPlans({ query: 'bright data', sort: 'price', limit: 5 })
  res.json(plans)
})
```

Express 5 passes the error of an async route to your error handler. On Express 4, catch the error inside the route and call `next(err)`. In TypeScript, import the package to get the types of `req.datacircle`.

## Errors

A call that fails throws a `DatacircleError`. The router passes the error to `next(err)`. A `DatacircleError` has a `status`, as Express's errors have. Express's error handler answers with the API's status. Your own error handler can send the API's message:

```js
app.use((err, req, res, next) => {
  res.status(err.status ?? 500).json({ error: err.message })
})
```

With this error handler, `GET /datacircle/apis/bright-data/best` answers with a 404 and `{ "error": "no API has the slug bright-data" }`.

| Case | Status |
| --- | --- |
| The API refuses the call, like an unknown slug or a limit over 50 | The API's own 400 or 404 |
| More than 60 calls in a minute from your server | 429, after one retry at the API's wait time |
| The API fails or can't be reached | 502 |
| No answer within `timeout` | 504 |

`err.apiStatus` is the API's status. `err.body` is the API's answer. On an unknown slug, `err.body` holds the list of every API slug. On a 429, `err.headers` holds the API's `Retry-After`.

## Options

```js
app.use(datacircle({
  timeout: 10_000, // milliseconds per call, the wait on a 429 too
  fetch: myFetch, // your own fetch, for a proxy or a test
  baseURL: 'https://api.datacircle.dev/v1'
}))
```

`datacircleRouter()` takes the same options. To share one client, pass the client to `datacircle()` and to `datacircleRouter()`:

```js
const { DatacircleClient, datacircle, datacircleRouter } = require('@datacircle/express')

const client = new DatacircleClient({ timeout: 10_000 })
app.use(datacircle({ client }))
app.use('/datacircle', datacircleRouter({ client }))
```

Each method takes `{ signal }`, an `AbortSignal`, to stop the call. The router stops a call when the visitor leaves before the answer.

To call the API outside Express, use the client alone:

```js
import { DatacircleClient } from '@datacircle/express'

const datacircle = new DatacircleClient({ timeout: 10_000 })
const apis = await datacircle.listApis()
```

## Ask for less

`provider(slug)` gives every plan of the provider on each API. For a big provider, the answer is many megabytes. Pass `{ plans: 'best' }` to get the provider's best plan on each API. Pass `{ plans: 'none' }` to get the ranks alone. On the router, add `?plans=best` or `?plans=none` to the URL.

## Links

- Datacircle: https://datacircle.dev
- The API's spec: https://api.datacircle.dev/v1/openapi.json
- The meaning of each key in a plan: https://datacircle.dev/fields

## License

MIT
