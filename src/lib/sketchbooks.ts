import { getCollection, type CollectionEntry } from 'astro:content';

const COVER_COLORS = ['pink', 'blue', 'yellow', 'orange', 'green'] as const;

type SketchPage = CollectionEntry<'sketchbooks'>['data']['pages'][number];

/** One side of a leaf of paper (or of the cover). */
export type Face =
  | { kind: 'cover' | 'inside-front' | 'blank' | 'inside-back' | 'back' }
  | {
      kind: 'sketch';
      page: SketchPage;
      /** 1-based position among the book's sketches. */
      number: number;
      /** Which part of the image this face shows. */
      part: 'whole' | 'left' | 'right';
    };

export interface Sketchbook {
  entry: CollectionEntry<'sketchbooks'>;
  color: (typeof COVER_COLORS)[number];
  /** Width / height of one page. */
  ratio: number;
}

const isSpread = ({ image, layout }: SketchPage) =>
  layout === 'spread' || (layout === 'auto' && image.width > image.height * 1.15);

/** Median page shape of the book's images, kept within sensible bounds. */
function pageRatio(pages: SketchPage[]): number {
  const ratios = pages
    .map((page) => page.image.width / page.image.height / (isSpread(page) ? 2 : 1))
    .sort((a, b) => a - b);
  return Math.min(1.4, Math.max(0.6, ratios[Math.floor(ratios.length / 2)]!));
}

/** Books that have pages, in display order. */
export async function getSketchbooks(): Promise<Sketchbook[]> {
  const entries = await getCollection('sketchbooks', ({ data }) => data.pages.length > 0);
  return entries
    .sort((a, b) => a.data.sortOrder - b.data.sortOrder || a.data.title.localeCompare(b.data.title))
    .map((entry, i) => ({
      entry,
      color: entry.data.coverColor ?? COVER_COLORS[i % COVER_COLORS.length]!,
      ratio: pageRatio(entry.data.pages),
    }));
}

/**
 * Lays the book out as leaves of [front, back]. Fronts sit on the right of
 * the open book and backs on the left, so a two-page spread has to start on
 * a back; a blank page is slipped in before it when it otherwise wouldn't.
 */
export function buildLeaves(pages: SketchPage[]): [Face, Face][] {
  const faces: Face[] = [{ kind: 'cover' }, { kind: 'inside-front' }];
  pages.forEach((page, i) => {
    const number = i + 1;
    if (isSpread(page)) {
      if (faces.length % 2 === 0) faces.push({ kind: 'blank' });
      faces.push({ kind: 'sketch', page, number, part: 'left' });
      faces.push({ kind: 'sketch', page, number, part: 'right' });
    } else {
      faces.push({ kind: 'sketch', page, number, part: 'whole' });
    }
  });
  if (faces.length % 2 === 1) faces.push({ kind: 'blank' });
  faces.push({ kind: 'inside-back' }, { kind: 'back' });

  const leaves: [Face, Face][] = [];
  for (let i = 0; i < faces.length; i += 2) leaves.push([faces[i]!, faces[i + 1]!]);
  return leaves;
}
