'use strict'

// The middleware and the router in an Express app, on a stand-in of the API (gzip, 4xx, 429, 5xx, a server that never
// answers), called over HTTP as a browser would.
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { after, before, test } = require('node:test')
const { gzipSync } = require('node:zlib')
const express = require('express')
const { datacircle, datacircleRouter, DatacircleClient, DatacircleError, BASE_URL, VERSION } = require('..')

const seen = []
let tooMany = 0
let slowClosed = 0
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  seen.push({ path: url.pathname, query: url.search, gzip: /gzip/.test(req.headers['accept-encoding'] ?? ''), agent: req.headers['user-agent'] })
  const json = (status, body, headers = {}) => {
    let data = Buffer.from(JSON.stringify(body))
    if (/gzip/.test(req.headers['accept-encoding'] ?? '')) {
      data = gzipSync(data)
      headers['Content-Encoding'] = 'gzip'
    }
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
    res.end(data)
  }
  if (url.pathname === '/v1/apis') return json(200, [{ api: 'Employee email', slug: 'email-finder', plans: 3, providers: 2, sheetPage: null, bestPage: null, best: null }])
  if (url.pathname === '/v1/apis/nope/best') return json(404, { error: 'no API has the slug nope', slugs: ['email-finder'] })
  if (url.pathname === '/v1/apis/email-finder/best') return json(200, { api: 'Employee email', slug: 'email-finder', total: 3, plans: [{ provider: 'A', plan: 'B', rank: 1 }], q: url.search })
  if (url.pathname === '/v1/plans' && url.searchParams.get('limit') === '99') return json(400, { error: 'limit must be 1 or more and 50 or less' })
  if (url.pathname === '/v1/plans') return json(200, { total: 0, offset: 0, plans: [], q: url.search })
  if (url.pathname === '/v1/providers/once') {
    if (tooMany++ === 0) return json(429, { error: 'More than 60 calls in a minute' }, { 'Retry-After': '1' })
    return json(200, { provider: 'Once', slug: 'once', apis: [] })
  }
  if (url.pathname === '/v1/providers/always') return json(429, { error: 'More than 60 calls in a minute' }, { 'Retry-After': '1' })
  if (url.pathname === '/v1/providers/boom') return json(500, { error: 'internal' })
  if (url.pathname === '/v1/providers/html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>') }
  if (url.pathname === '/v1/providers/never') return // never answers
  if (url.pathname === '/v1/providers/slow') return req.on('close', () => slowClosed++) // never answers, counts the calls stopped
  if (url.pathname.startsWith('/v1/providers/')) return json(200, { provider: 'X', slug: decodeURIComponent(url.pathname.split('/')[3]), apis: [], q: url.search })
  json(404, { error: 'not found' })
})
let base
before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}/v1`
})
after(() => server.closeAllConnections() || server.close())

/** An Express app as a user writes one: the middleware, a route of its own, the router, a JSON error handler. */
async function app (options, errors = true) {
  const app = express()
  app.use(datacircle(options))
  app.get('/best/:slug', async (req, res, next) => {
    try {
      res.json(await req.datacircle.bestPlans(req.params.slug, { limit: 3 }))
    } catch (error) {
      next(error)
    }
  })
  app.use('/datacircle', datacircleRouter(options))
  app.get('/datacircle/other', (req, res) => res.json({ other: true }))
  if (errors) {
    app.use((error, req, res, next) => {
      if (error.headers) res.set(error.headers)
      res.status(error.status ?? 500).json({ error: error.message, code: error.code })
    })
  }
  const listening = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const at = `http://127.0.0.1:${listening.address().port}`
  const get = async (path, init) => {
    const res = await fetch(at + path, init)
    const text = await res.text()
    let body
    try { body = JSON.parse(text) } catch { body = text }
    return { status: res.status, headers: res.headers, body }
  }
  return { get, at, close: () => new Promise((resolve) => { listening.closeAllConnections(); listening.close(resolve) }) }
}

test('the package: its exports, CommonJS and ES modules alike', async () => {
  assert.equal(BASE_URL, 'https://api.datacircle.dev/v1')
  assert.equal(VERSION, require('../package.json').version)
  const esm = await import('@datacircle/express')
  for (const name of ['datacircle', 'datacircleRouter', 'DatacircleClient', 'DatacircleError', 'BASE_URL', 'VERSION']) {
    assert.equal(esm[name], require('..')[name], name)
  }
})

test('req.datacircle: one client for each request, each call, gzip asked and unpacked, the parameters sent', async () => {
  const shared = new DatacircleClient({ baseURL: base + '/' })
  const seenClients = new Set()
  const a = express()
  a.use(datacircle({ client: shared }))
  a.get('/', (req, res) => { seenClients.add(req.datacircle); res.json({}) })
  const s = await new Promise((resolve) => { const l = a.listen(0, '127.0.0.1', () => resolve(l)) })
  await fetch(`http://127.0.0.1:${s.address().port}/`)
  await fetch(`http://127.0.0.1:${s.address().port}/`)
  s.close()
  assert.deepEqual([...seenClients], [shared])

  const client = new DatacircleClient({ baseURL: base + '/' })
  const apis = await client.listApis()
  assert.equal(apis[0].slug, 'email-finder')
  const last = seen.at(-1)
  assert.ok(last.gzip, 'asked for gzip')
  assert.equal(last.agent, `datacircle-express/${VERSION}`)
  assert.equal((await client.bestPlans('email-finder', { limit: 3 })).q, '?limit=3')
  assert.equal((await client.bestPlans('email-finder')).q, '')
  assert.equal((await client.searchPlans({ api: 'Employee email', query: 'bright data', sort: 'price', limit: 5, offset: 10 })).q,
    '?api=Employee+email&query=bright+data&sort=price&limit=5&offset=10')
  assert.equal((await client.searchPlans()).q, '')
  assert.equal((await client.provider('bright-data', { plans: 'best' })).q, '?plans=best')
  assert.equal((await client.provider('a/b')).slug, 'a/b', 'the slug is sent encoded')

  const { get, close } = await app({ baseURL: base })
  const best = await get('/best/email-finder')
  assert.equal(best.status, 200)
  assert.equal(best.body.q, '?limit=3')
  await close()
})

test('the router: each call from the app\'s own address, only the parameters the API takes passed on', async () => {
  const { get, close } = await app({ baseURL: base })
  let r = await get('/datacircle/apis')
  assert.equal(r.status, 200)
  assert.equal(r.body[0].slug, 'email-finder')
  assert.match(r.headers.get('content-type'), /application\/json/)
  r = await get('/datacircle/apis/email-finder/best?limit=2&extra=1')
  assert.equal(r.body.q, '?limit=2')
  r = await get('/datacircle/apis/email-finder/best/')
  assert.equal(r.body.q, '', 'a trailing slash, as Express\'s own routes take it')
  r = await get('/datacircle/plans?api=email-finder&query=bright%20data&sort=price&limit=5&offset=10&page=3')
  assert.equal(r.body.q, '?api=email-finder&query=bright+data&sort=price&limit=5&offset=10')
  r = await get('/datacircle/plans?query=a&query=b')
  assert.equal(r.body.q, '?query=a', 'the first of a repeated parameter')
  r = await get('/datacircle/providers/bright-data?plans=best')
  assert.deepEqual([r.body.slug, r.body.q], ['bright-data', '?plans=best'])
  r = await get('/datacircle/providers/a%2Fb')
  assert.equal(r.body.slug, 'a/b')
  // What the router doesn't answer goes on to the app's own routes, then to Express's 404.
  r = await get('/datacircle/other')
  assert.deepEqual(r.body, { other: true })
  r = await get('/datacircle/apis', { method: 'POST' })
  assert.equal(r.status, 404)
  r = await get('/datacircle/apis/x/y/best')
  assert.equal(r.status, 404)
  r = await get('/datacircle/apis', { method: 'HEAD' })
  assert.equal(r.status, 200)
  await close()
})

test('the API\'s 4xx: next(err) with its status and words, to the app\'s error handler and to Express\'s own', async () => {
  const client = new DatacircleClient({ baseURL: base })
  await assert.rejects(client.bestPlans('nope'), (e) => {
    assert.ok(e instanceof DatacircleError)
    assert.equal(e.status, 404)
    assert.equal(e.statusCode, 404)
    assert.equal(e.apiStatus, 404)
    assert.equal(e.expose, true)
    assert.equal(e.code, 'DATACIRCLE_404')
    assert.equal(e.message, 'no API has the slug nope')
    assert.deepEqual(e.body.slugs, ['email-finder'])
    return true
  })
  const { get, close } = await app({ baseURL: base })
  let r = await get('/datacircle/apis/nope/best')
  assert.deepEqual([r.status, r.body], [404, { error: 'no API has the slug nope', code: 'DATACIRCLE_404' }])
  r = await get('/best/nope')
  assert.deepEqual([r.status, r.body], [404, { error: 'no API has the slug nope', code: 'DATACIRCLE_404' }])
  r = await get('/datacircle/plans?limit=99')
  assert.deepEqual([r.status, r.body.error], [400, 'limit must be 1 or more and 50 or less'])
  r = await get('/datacircle/providers/%E0%A4%A')
  assert.equal(r.status, 400, 'a slug that is no valid address')
  await close()

  // Express's own error handler: the status, and the words in development.
  const plain = await app({ baseURL: base }, false)
  r = await plain.get('/datacircle/apis/nope/best')
  assert.equal(r.status, 404)
  assert.match(r.body, /DatacircleError: no API has the slug nope/)
  await plain.close()
})

test('a 429 is waited for once, then given with its Retry-After', async () => {
  const { get, close } = await app({ baseURL: base })
  const t0 = Date.now()
  let r = await get('/datacircle/providers/once')
  assert.equal(r.body.provider, 'Once')
  assert.ok(Date.now() - t0 >= 900, 'waited for Retry-After')
  r = await get('/datacircle/providers/always')
  assert.equal(r.status, 429)
  assert.equal(r.body.error, 'More than 60 calls in a minute')
  assert.equal(r.headers.get('retry-after'), '1')
  await close()
})

test('a failed or missing answer: 502; a slow one past the timeout: 504; the caller\'s signal: its own reason', async () => {
  const client = new DatacircleClient({ baseURL: base, timeout: 500 })
  await assert.rejects(client.provider('boom'), (e) => e instanceof DatacircleError && e.status === 502 && e.apiStatus === 500 && e.expose === false)
  await assert.rejects(client.provider('html'), (e) => e instanceof DatacircleError && e.status === 502 && e.apiStatus === 200)
  await assert.rejects(client.provider('never'), (e) => e instanceof DatacircleError && e.status === 504 && /500 ms/.test(e.message))
  // The timeout cuts a 429's wait too.
  await assert.rejects(client.provider('always'), (e) => e instanceof DatacircleError && e.status === 504)
  const controller = new AbortController()
  setTimeout(() => controller.abort(new Error('mine')), 100)
  await assert.rejects(client.provider('never', { signal: controller.signal }), { message: 'mine' })
  const down = new DatacircleClient({ baseURL: 'http://127.0.0.1:9/v1' })
  await assert.rejects(down.listApis(), (e) => e instanceof DatacircleError && e.status === 502 && e.apiStatus === undefined && e.cause !== undefined)

  const { get, close } = await app({ baseURL: base, timeout: 500 })
  let r = await get('/datacircle/providers/boom')
  assert.deepEqual([r.status, r.body.code], [502, 'DATACIRCLE_502'])
  r = await get('/datacircle/providers/never')
  assert.deepEqual([r.status, r.body.code], [504, 'DATACIRCLE_504'])
  await close()
})

test('a visitor gone before the answer stops the router\'s call', async () => {
  const { at, close } = await app({ baseURL: base })
  const controller = new AbortController()
  const call = fetch(at + '/datacircle/providers/slow', { signal: controller.signal }).catch(() => 'gone')
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(slowClosed, 0)
  controller.abort()
  assert.equal(await call, 'gone')
  for (let i = 0; i < 50 && slowClosed === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(slowClosed, 1, 'the call to the API was stopped')
  await close()
})

test('the app\'s fetch', async () => {
  const called = []
  const fetchOf = (input, init) => { called.push(String(input)); return globalThis.fetch(input, init) }
  const { get, close } = await app({ baseURL: base, fetch: fetchOf })
  await get('/datacircle/apis')
  assert.deepEqual(called, [base + '/apis'])
  await close()
})
