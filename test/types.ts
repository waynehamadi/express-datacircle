// The types as an app's TypeScript sees them: tsc -p test/tsconfig.json fails on any line that doesn't hold.
import express, { type NextFunction, type Request, type Response } from 'express'
import { datacircle, datacircleRouter, DatacircleClient, DatacircleError } from '@datacircle/express'
import type { Api, BestPlans, PlanSearch, Provider, DatacircleOptions } from '@datacircle/express'

const app = express()
app.use(datacircle())
app.use(datacircle({ timeout: 10_000, baseURL: 'https://api.datacircle.dev/v1', fetch: globalThis.fetch }))
app.use('/datacircle', datacircleRouter({ client: new DatacircleClient({ timeout: 10_000 }) }))
// @ts-expect-error: no such option
datacircle({ key: 'x' })
// @ts-expect-error: a timeout is a number
const wrong: DatacircleOptions = { timeout: '10' }

app.get('/best/:slug', async (req: Request<{ slug: string }>, res: Response, next: NextFunction) => {
  try {
    const best: BestPlans = await req.datacircle.bestPlans(req.params.slug, { limit: 3 })
    const score: number | null = best.plans[0].score
    res.json({ best, score })
  } catch (error) {
    next(error)
  }
})
app.get('/apis', async (req, res) => {
  const apis: Api[] = await req.datacircle.listApis()
  res.json(apis.map((api) => api.best?.provider ?? null))
})
async function rest (req: Request) {
  const found: PlanSearch = await req.datacircle.searchPlans({ query: 'bright data', sort: 'price', limit: 5 })
  // @ts-expect-error: no such sort
  await req.datacircle.searchPlans({ sort: 'cheapest' })
  const provider: Provider = await req.datacircle.provider('hunter', { plans: 'best' })
  // @ts-expect-error: no such plans
  await req.datacircle.provider('hunter', { plans: 'some' })
  try {
    await req.datacircle.bestPlans('nope')
  } catch (error) {
    if (error instanceof DatacircleError) {
      const status: number = error.status
      const code: string = error.code
      return { status, code, body: error.body, apiStatus: error.apiStatus, found, provider }
    }
  }
}
app.use((error: DatacircleError, req: Request, res: Response, next: NextFunction) => {
  res.status(error.status).json({ error: error.message })
})
void rest
void wrong
