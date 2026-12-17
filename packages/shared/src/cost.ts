export interface TokenUsage {
  cacheHit: number;
  cacheMiss: number;
  output: number;
}

interface PeakPrice {
  hit: number;
  miss: number;
  out: number;
}

const DEEPSEEK_FLASH_PEAK: PeakPrice = { hit: 0.04, miss: 2.0, out: 8.0 };
const DEEPSEEK_PRO_PEAK: PeakPrice = { hit: 0.3, miss: 9.0, out: 27.0 };

// Statutory China public holiday dates (YYYY-MM-DD) for 2026-2027 off-peak estimation
const CN_HOLIDAYS = new Set<string>([
  '2026-01-01',
  '2026-01-02',
  '2026-01-03',
  '2026-02-15',
  '2026-02-16',
  '2026-02-17',
  '2026-02-18',
  '2026-02-19',
  '2026-02-20',
  '2026-02-21',
  '2026-02-22',
  '2026-02-23',
  '2026-04-04',
  '2026-04-05',
  '2026-04-06',
  '2026-05-01',
  '2026-05-02',
  '2026-05-03',
  '2026-05-04',
  '2026-05-05',
  '2026-06-19',
  '2026-06-20',
  '2026-06-21',
  '2026-09-25',
  '2026-09-26',
  '2026-09-27',
  '2026-10-01',
  '2026-10-02',
  '2026-10-03',
  '2026-10-04',
  '2026-10-05',
  '2026-10-06',
  '2026-10-07',
  '2027-01-01',
  '2027-01-02',
  '2027-01-03',
]);

export function isBeijingPeakTime(atMs: number): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date(atMs));

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = get('weekday');
  if (weekday === 'Sat' || weekday === 'Sun') return false;

  const dateKey = `${get('year')}-${get('month')}-${get('day')}`;
  if (CN_HOLIDAYS.has(dateKey)) return false;

  const hour = Number(get('hour')) % 24;
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
}

export function estimateDeepSeekCostCny(
  model: string,
  usage: TokenUsage,
  atMs: number = Date.now(),
): { cny: number; isPeak: boolean } {
  const lower = model.toLowerCase();
  const peakPrice =
    lower.includes('pro') || lower.includes('reasoner') || lower.includes('r1')
      ? DEEPSEEK_PRO_PEAK
      : DEEPSEEK_FLASH_PEAK;

  const isPeak = isBeijingPeakTime(atMs);
  const mult = isPeak ? 1 : 0.5;
  const cny =
    ((usage.cacheHit * peakPrice.hit +
      usage.cacheMiss * peakPrice.miss +
      usage.output * peakPrice.out) /
      1_000_000) *
    mult;

  return { cny, isPeak };
}
