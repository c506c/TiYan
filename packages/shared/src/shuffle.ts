export interface CaseGroupable {
  id: number;
  bankId?: number | null;
  caseGroupId?: string | null;
}

/**
 * Groups items sharing the same non-empty `caseGroupId` into ordered blocks,
 * preserving each sibling's original relative order. When `bankId` is present,
 * grouping is scoped by `bankId:caseGroupId` so virtual groups never merge
 * colliding group IDs from distinct child banks.
 */
export function groupIntoCaseBlocks<T extends CaseGroupable>(items: T[]): T[][] {
  const blocks: T[][] = [];
  const groupBlockIndex = new Map<string, number>();

  for (const item of items) {
    const gid = item.caseGroupId?.trim();
    if (!gid) {
      blocks.push([item]);
      continue;
    }
    const scopedKey = item.bankId != null ? `${item.bankId}:${gid}` : gid;
    const existingIdx = groupBlockIndex.get(scopedKey);
    if (existingIdx !== undefined) {
      blocks[existingIdx].push(item);
    } else {
      groupBlockIndex.set(scopedKey, blocks.length);
      blocks.push([item]);
    }
  }

  return blocks;
}

/**
 * Fisher-Yates shuffle over atomic case blocks so A3/B sibling questions always stay contiguous
 * and retain their original relative order.
 */
export function shuffleCaseAtomic<T extends CaseGroupable>(
  items: T[],
  rng: () => number = Math.random,
): T[] {
  const blocks = groupIntoCaseBlocks(items);
  for (let i = blocks.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
  }
  return blocks.flat();
}

/**
 * Randomly samples up to `maxCount` items while keeping A3/B case blocks atomic
 * (never splitting a multi-question case mid-way).
 */
export function sampleCaseAtomic<T extends CaseGroupable>(
  items: T[],
  maxCount: number,
  rng: () => number = Math.random,
): T[] {
  if (maxCount <= 0 || items.length === 0) return [];
  const blocks = groupIntoCaseBlocks(items);
  for (let i = blocks.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
  }

  const chosen: T[] = [];
  for (const block of blocks) {
    if (chosen.length + block.length <= maxCount) {
      chosen.push(...block);
    }
    if (chosen.length === maxCount) break;
  }

  // If every block exceeded maxCount, fall back to the smallest block so exam is non-empty
  if (chosen.length === 0 && blocks.length > 0) {
    const smallest = [...blocks].sort((a, b) => a.length - b.length)[0];
    chosen.push(...smallest);
  }

  return chosen;
}
