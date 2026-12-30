import { defineCollection, z } from 'astro:content';
import { glob, type Loader } from 'astro/loaders';
import { readdir } from 'node:fs/promises';

/**
 * Artworks — one markdown file per piece in src/content/artworks/.
 * The filename becomes the URL slug (/work/<filename>).
 * Images are referenced relative to the content file and flow through
 * Astro's image pipeline (sharp → AVIF/WebP, responsive sizes).
 */
const artworks = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/artworks' }),
  schema: ({ image }) =>
    z.object({
      title: z.string().trim(),
      image: image(),
      year: z.number().optional(),
      medium: z.string().optional(),
      dimensions: z.string().optional(),
      series: z.string().optional(),
      featured: z.boolean().default(false),
      sortOrder: z.number().default(0),
      available: z.boolean().optional(),
    }),
});

/**
 * Videos — one markdown file per video link in src/content/videos/.
 * The URL is parsed at build time into the right embed (YouTube, Instagram,
 * TikTok, Twitch); the optional body is a note shown under the player.
 */
const videos = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/videos' }),
  schema: z.object({
    title: z.string(),
    url: z.string().url(),
    sortOrder: z.number().default(0),
  }),
});

/**
 * Site singleton — a single markdown file (src/content/site/index.md).
 * Frontmatter holds the structured fields; the markdown body is the
 * artist bio / statement, rendered on the About page.
 */
const site = defineCollection({
  loader: glob({ pattern: 'index.md', base: './src/content/site' }),
  schema: ({ image }) =>
    z.object({
      siteTitle: z.string(),
      artistName: z.string(),
      tagline: z.string().optional(),
      portrait: image().optional(),
      portraitCaption: z.string().optional(),
      email: z.string().optional(),
      aboutHeading: z.string().optional(),
      contactHeading: z.string().optional(),
      contactIntro: z.string().optional(),
      footerNote: z.string().optional(),
      socialLinks: z
        .array(z.object({ label: z.string(), url: z.string().url() }))
        .default([]),
    }),
});

/** The CMS may save an emptied optional field as '' or null; treat as unset. */
const blankToUndefined = (value: unknown) =>
  value === '' || value === null ? undefined : value;

/**
 * glob() leaves its cached entries in place when the folder has no files, so
 * deleting the last sketchbook would keep it around and fail the build on its
 * missing images. Clear the cache in that case.
 */
const sketchbookDir = './src/content/sketchbooks';
const sketchbookFiles = glob({ pattern: '**/*.md', base: sketchbookDir });
const sketchbookLoader: Loader = {
  ...sketchbookFiles,
  load: async (context) => {
    const files = await readdir(new URL(sketchbookDir, context.config.root)).catch(() => []);
    if (!files.some((file) => file.endsWith('.md'))) context.store.clear();
    await sketchbookFiles.load(context);
  },
};

/**
 * Sketchbooks — one markdown file per book in src/content/sketchbooks/.
 * `pages` is the ordered list of photos/scans; the optional body is a short
 * note shown inside the front cover. Books with no pages stay hidden.
 */
const sketchbooks = defineCollection({
  loader: sketchbookLoader,
  schema: ({ image }) =>
    z.object({
      title: z.string().trim(),
      dates: z.preprocess(blankToUndefined, z.coerce.string().optional()),
      cover: z.preprocess(blankToUndefined, image().optional()),
      coverColor: z.preprocess(
        blankToUndefined,
        z.enum(['pink', 'yellow', 'green', 'blue', 'orange']).optional(),
      ),
      showCoverLabel: z.boolean().default(true),
      sortOrder: z.preprocess(blankToUndefined, z.number().default(0)),
      pages: z.preprocess(
        (value) => value || [],
        z.array(
          z.object({
            image: image(),
            // auto: clearly landscape images are treated as two-page spreads.
            layout: z.preprocess(
              blankToUndefined,
              z.enum(['auto', 'single', 'spread']).default('auto'),
            ),
            caption: z.preprocess(blankToUndefined, z.coerce.string().optional()),
          }),
        ),
      ),
    }),
});

export const collections = { artworks, videos, sketchbooks, site };
