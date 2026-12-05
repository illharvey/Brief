import { db } from '@/lib/db/client'
import { articles } from '@/lib/db/schema'
import type { RawArticle } from './types'
import { contentHash, normaliseUrl } from './dedup'
import { sql } from 'drizzle-orm'

/**
 * Batch-insert articles for a user. Uses onConflictDoNothing on (url, userId)
 * so re-running ingestion for the same user never inserts duplicates.
 *
 * Returns { inserted, skipped } where inserted + skipped === articles.length.
 * IMPORTANT: .returning() only returns rows actually inserted, not skipped rows.
 * skipped = total - inserted.length.
 */
export async function insertArticles(
  rawArticles: RawArticle[],
  userId: string
): Promise<{ inserted: number; skipped: number }> {
  if (rawArticles.length === 0) return { inserted: 0, skipped: 0 }

  const seen = new Set<string>()
  const rows = rawArticles.reduce<Array<{
    url: string; contentHash: string; title: string; sourceName: string;
    sourceUrl: string | null; publishedAt: Date | null; description: string | null; userId: string
  }>>((acc, a) => {
    const url = normaliseUrl(a.url)
    if (!seen.has(url)) {
      seen.add(url)
      acc.push({
        url,
        contentHash: contentHash(a.title, a.url),
        title: a.title,
        sourceName: a.sourceName,
        sourceUrl: a.sourceUrl ?? null,
        publishedAt: a.publishedAt ?? null,
        description: a.description ?? null,
        userId,
      })
    }
    return acc
  }, [])

  const CHUNK_SIZE = 100
  let insertedCount = 0
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE)
    const result = await db
      .insert(articles)
      .values(chunk)
      .onConflictDoUpdate({
        target: [articles.url, articles.userId],
        set: { description: sql`EXCLUDED.description`, fetchedAt: sql`now()` },
      })
      .returning({ id: articles.id })
    insertedCount += result.length
  }

  return {
    inserted: insertedCount,
    skipped: rows.length - insertedCount,
  }
}
