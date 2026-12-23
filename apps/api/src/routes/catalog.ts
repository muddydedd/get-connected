import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import {
  ApiError,
  ERROR_CODES,
  catalogSearchQuerySchema,
  createUniversityRequestSchema,
  interestQuerySchema,
  notFound,
} from '@getconnected/contracts'
import { catalogRepository, type PrismaClient } from '@getconnected/db'

/**
 * Read-only catalog endpoints plus the missing-university request intake
 * (P03.03, P03.06, UI03). Every query/body is validated against the shared
 * Zod schemas; results are bounded to 1..50 (default 20) with cursor paging.
 *
 *   GET  /api/catalog/universities?q=&limit=&cursor=
 *   GET  /api/catalog/universities/:slug
 *   GET  /api/catalog/majors?q=&limit=&cursor=
 *   GET  /api/catalog/interests?q=&category=&limit=&cursor=
 *   GET  /api/catalog/hobbies?q=&limit=&cursor=
 *   POST /api/catalog/university-requests
 */

function parse<T>(schema: z.ZodType<T>, input: unknown, message: string): T {
  const result = schema.safeParse(input)
  if (!result.success) {
    throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, message, {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    })
  }
  return result.data
}

const slugParamSchema = z.object({
  slug: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Invalid university slug'),
})

export function createCatalogRouter(prisma: PrismaClient): Router {
  const router = Router()

  router.get('/universities', async (req: Request, res: Response) => {
    const query = parse(catalogSearchQuerySchema, req.query, 'Invalid catalog search query')
    const page = await catalogRepository.searchUniversities(prisma, query)
    res.json(page)
  })

  router.get('/universities/:slug', async (req: Request, res: Response) => {
    const { slug } = parse(slugParamSchema, req.params, 'Invalid university slug')
    const university = await catalogRepository.getUniversityBySlug(prisma, slug)
    if (!university) throw notFound('University not found')
    res.json(university)
  })

  router.get('/majors', async (req: Request, res: Response) => {
    const query = parse(catalogSearchQuerySchema, req.query, 'Invalid catalog search query')
    const page = await catalogRepository.searchMajors(prisma, query)
    res.json(page)
  })

  router.get('/interests', async (req: Request, res: Response) => {
    const query = parse(interestQuerySchema, req.query, 'Invalid catalog search query')
    const page = await catalogRepository.searchInterests(prisma, query)
    res.json(page)
  })

  router.get('/hobbies', async (req: Request, res: Response) => {
    const query = parse(catalogSearchQuerySchema, req.query, 'Invalid catalog search query')
    const page = await catalogRepository.searchHobbies(prisma, query)
    res.json(page)
  })

  router.post('/university-requests', async (req: Request, res: Response) => {
    const input = parse(createUniversityRequestSchema, req.body, 'Invalid university request')
    const receipt = await catalogRepository.createUniversityRequest(prisma, input)
    res.status(201).json(receipt)
  })

  return router
}
