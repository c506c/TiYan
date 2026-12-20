import type { BankDto, ChapterSummary, QuestionType, StudyFilter } from '@tiyan/shared';

const TYPE_LABELS: Record<QuestionType, string> = {
  SINGLE: '单选题',
  MULTIPLE: '多选题',
  JUDGE: '判断题',
  FILL: '填空题',
  SHORT_ANSWER: '简答题',
  TERM: '名词解释',
};

const STATUS_ITEMS: Array<{ value: StudyFilter['status']; label: string }> = [
  { value: 'ALL', label: '全部未斩' },
  { value: 'UNDONE', label: '仅未做' },
  { value: 'WRONG', label: '未掌握错题' },
  { value: 'CONFLICT', label: '待复核冲突' },
  { value: 'FAVORITE', label: '收藏题' },
  { value: 'KILLED', label: '已斩题' },
];

interface FilterMatrixProps {
  childBanks?: BankDto[];
  chapters: ChapterSummary[];
  types: Record<string, number>;
  subtypes: Record<string, number>;
  value: StudyFilter;
  onChange: (next: StudyFilter) => void;
}

function toggleIn<T>(arr: T[], item: T): T[] {
  return arr.includes(item) ? arr.filter((x) => x !== item) : [...arr, item];
}

export function FilterMatrix({
  childBanks = [],
  chapters,
  types,
  subtypes,
  value,
  onChange,
}: FilterMatrixProps) {
  const typeKeys = Object.keys(types) as QuestionType[];
  const subtypeKeys = Object.keys(subtypes);

  const chip = (active: boolean) =>
    `px-2.5 py-1 text-xs rounded-[var(--radius-pill)] border transition cursor-pointer ${
      active
        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold'
        : 'border-[var(--line-strong)] bg-[var(--bg-surface)] text-[var(--text-soft)] hover:bg-[var(--bg-sunken)]'
    }`;

  return (
    <div className="space-y-3.5 text-sm">
      <div>
        <div className="text-xs font-medium text-[var(--text-faint)] mb-1.5">作答状态</div>
        <div className="flex flex-wrap gap-1.5">
          {STATUS_ITEMS.map((st) => (
            <button
              key={st.value}
              type="button"
              className={chip(value.status === st.value)}
              onClick={() => onChange({ ...value, status: st.value })}
            >
              {st.label}
            </button>
          ))}
        </div>
      </div>

      {childBanks.length > 0 && (
        <div>
          <div className="text-xs font-medium text-[var(--text-faint)] mb-1.5">
            子题库范围（空 = 全部）
          </div>
          <div className="flex flex-wrap gap-1.5">
            {childBanks.map((cb) => (
              <button
                key={cb.id}
                type="button"
                className={chip(value.bankIds.includes(cb.id))}
                onClick={() => onChange({ ...value, bankIds: toggleIn(value.bankIds, cb.id) })}
              >
                {cb.name} ({cb.questionCount})
              </button>
            ))}
          </div>
        </div>
      )}

      {chapters.length > 0 && (
        <div>
          <div className="text-xs font-medium text-[var(--text-faint)] mb-1.5">
            章节范围（空 = 全部）
          </div>
          <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto pr-1">
            {chapters.map((ch) => (
              <button
                key={ch.chapter}
                type="button"
                className={chip(value.chapters.includes(ch.chapter))}
                onClick={() =>
                  onChange({ ...value, chapters: toggleIn(value.chapters, ch.chapter) })
                }
              >
                {ch.chapter} ({ch.count})
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-5">
        {typeKeys.length > 0 && (
          <div>
            <div className="text-xs font-medium text-[var(--text-faint)] mb-1.5">题型</div>
            <div className="flex flex-wrap gap-1.5">
              {typeKeys.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={chip(value.types.includes(t))}
                  onClick={() => onChange({ ...value, types: toggleIn(value.types, t) })}
                >
                  {TYPE_LABELS[t] ?? t} ({types[t]})
                </button>
              ))}
            </div>
          </div>
        )}

        {subtypeKeys.length > 0 && (
          <div>
            <div className="text-xs font-medium text-[var(--text-faint)] mb-1.5">医学子题型</div>
            <div className="flex flex-wrap gap-1.5">
              {subtypeKeys.map((st) => (
                <button
                  key={st}
                  type="button"
                  className={chip(value.subtypes.includes(st))}
                  onClick={() => onChange({ ...value, subtypes: toggleIn(value.subtypes, st) })}
                >
                  {st}型 ({subtypes[st]})
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
