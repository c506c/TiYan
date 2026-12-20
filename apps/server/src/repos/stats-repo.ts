import type { AppDb } from '../db/database.js';

function toLocalDayKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export class StatsRepo {
  constructor(private readonly db: AppDb) {}

  recordHeartbeat(ownerId: string, dayKey: string, deltaMs: number): void {
    const safeDelta = Math.min(300_000, Math.max(0, Math.round(deltaMs)));
    if (safeDelta === 0) return;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO study_daily_durations (owner_id, day_key, duration_ms, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (owner_id, day_key) DO UPDATE SET
           duration_ms = study_daily_durations.duration_ms + excluded.duration_ms,
           updated_at = excluded.updated_at`,
      )
      .run(ownerId, dayKey, safeDelta, now);
  }

  getDayWrongQuestionIds(ownerId: string, dayKey: string): number[] {
    const start = new Date(`${dayKey}T00:00:00`).getTime();
    const end = start + 24 * 3600 * 1000;
    const rows = this.db
      .prepare(
        `SELECT DISTINCT question_id FROM attempt_records
         WHERE owner_id = ? AND answered_at >= ? AND answered_at < ?
           AND correct_known = 1 AND correct = 0 AND assisted = 0
         ORDER BY answered_at DESC`,
      )
      .all(ownerId, start, end) as { question_id: number }[];
    return rows.map((r) => r.question_id);
  }

  getOverview(ownerId: string, weeks: 8 | 16 | 32 = 16) {
    const now = Date.now();
    const todayKey = toLocalDayKey(now);
    const todayStart = new Date(`${todayKey}T00:00:00`).getTime();

    const todayAttempts = (
      this.db
        .prepare('SELECT COUNT(*) AS c FROM attempt_records WHERE owner_id = ? AND answered_at >= ? AND assisted = 0')
        .get(ownerId, todayStart) as { c: number }
    ).c;

    const totalAttempts = (
      this.db
        .prepare('SELECT COUNT(*) AS c FROM attempt_records WHERE owner_id = ? AND assisted = 0')
        .get(ownerId) as { c: number }
    ).c;

    const todayDurationMs = (
      this.db
        .prepare('SELECT duration_ms FROM study_daily_durations WHERE owner_id = ? AND day_key = ?')
        .get(ownerId, todayKey) as { duration_ms: number } | undefined
    )?.duration_ms ?? 0;

    const totalDurationMs = (
      this.db
        .prepare('SELECT COALESCE(SUM(duration_ms), 0) AS s FROM study_daily_durations WHERE owner_id = ?')
        .get(ownerId) as { s: number }
    ).s;

    const accuracyRow = this.db
      .prepare(
        `SELECT COUNT(*) AS known_cnt, SUM(CASE WHEN correct = 1 THEN 1 ELSE 0 END) AS ok_cnt
         FROM attempt_records WHERE owner_id = ? AND correct_known = 1 AND assisted = 0`,
      )
      .get(ownerId) as { known_cnt: number; ok_cnt: number | null };

    // Build heatmap for exact `weeks * 7` days ending today
    const totalDays = weeks * 7;
    const startDate = new Date(`${todayKey}T00:00:00`);
    startDate.setDate(startDate.getDate() - (totalDays - 1));
    const rangeStartMs = startDate.getTime();

    const attemptRows = this.db
      .prepare(
        `SELECT answered_at, correct, correct_known FROM attempt_records
         WHERE owner_id = ? AND answered_at >= ? AND assisted = 0`,
      )
      .all(ownerId, rangeStartMs) as {
      answered_at: number;
      correct: number;
      correct_known: number;
    }[];

    const durationRows = this.db
      .prepare('SELECT day_key, duration_ms FROM study_daily_durations WHERE owner_id = ?')
      .all(ownerId) as { day_key: string; duration_ms: number }[];
    const durMap = new Map(durationRows.map((d) => [d.day_key, d.duration_ms]));

    const dayBuckets = new Map<
      string,
      { attempts: number; correct: number; wrong: number; known: number }
    >();
    for (const a of attemptRows) {
      const k = toLocalDayKey(a.answered_at);
      const b = dayBuckets.get(k) ?? { attempts: 0, correct: 0, wrong: 0, known: 0 };
      b.attempts++;
      if (a.correct_known) {
        b.known++;
        if (a.correct) b.correct++;
        else b.wrong++;
      }
      dayBuckets.set(k, b);
    }

    const heatmap: {
      dayKey: string;
      attempts: number;
      correct: number;
      wrong: number;
      accuracy: number;
      durationMs: number;
    }[] = [];

    for (let i = 0; i < totalDays; i++) {
      const d = new Date(startDate);
      d.setDate(startDate.getDate() + i);
      const key = toLocalDayKey(d.getTime());
      const b = dayBuckets.get(key) ?? { attempts: 0, correct: 0, wrong: 0, known: 0 };
      heatmap.push({
        dayKey: key,
        attempts: b.attempts,
        correct: b.correct,
        wrong: b.wrong,
        accuracy: b.known > 0 ? Math.round((b.correct / b.known) * 100) : 0,
        durationMs: durMap.get(key) ?? 0,
      });
    }

    // Per-bank stats
    const bankStatRows = this.db
      .prepare(
        `SELECT b.id AS bank_id, b.name AS bank_name, b.question_count,
                COUNT(ar.id) AS attempts,
                COUNT(DISTINCT ar.question_id) AS unique_done,
                SUM(CASE WHEN ar.correct_known = 1 THEN 1 ELSE 0 END) AS known_cnt,
                SUM(CASE WHEN ar.correct_known = 1 AND ar.correct = 1 THEN 1 ELSE 0 END) AS ok_cnt,
                AVG(CASE WHEN ar.duration_ms > 0 THEN ar.duration_ms END) AS avg_dur_ms
         FROM banks b
         LEFT JOIN attempt_records ar ON ar.owner_id = b.owner_id AND ar.bank_id = b.id AND ar.assisted = 0
         WHERE b.owner_id = ? AND b.is_group = 0 AND b.archived = 0
         GROUP BY b.id
         ORDER BY attempts DESC, b.updated_at DESC`,
      )
      .all(ownerId) as {
      bank_id: number;
      bank_name: string;
      question_count: number;
      attempts: number;
      unique_done: number;
      known_cnt: number | null;
      ok_cnt: number | null;
      avg_dur_ms: number | null;
    }[];

    const bankStats = bankStatRows.map((r) => {
      const known = r.known_cnt ?? 0;
      const ok = r.ok_cnt ?? 0;
      return {
        bankId: r.bank_id,
        bankName: r.bank_name,
        questionCount: r.question_count,
        attempts: r.attempts,
        uniqueDone: r.unique_done,
        accuracy: known > 0 ? Math.round((ok / known) * 100) : 0,
        avgDurationMs: Math.round(r.avg_dur_ms ?? 0),
      };
    });

    return {
      todayKey,
      todayAttempts,
      totalAttempts,
      todayDurationMs,
      totalDurationMs,
      overallAccuracy:
        accuracyRow.known_cnt > 0
          ? Math.round(((accuracyRow.ok_cnt ?? 0) / accuracyRow.known_cnt) * 100)
          : 0,
      heatmap,
      bankStats,
    };
  }
}
