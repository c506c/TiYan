import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ImagePlus, Layers, Plus, Save, Trash2, X } from 'lucide-react';
import { QuestionTypeValues, type QuestionDto, type QuestionOption, type QuestionType } from '@tiyan/shared';
import { ImageLightbox } from '../components/ImageLightbox';
import { RichText } from '../components/RichText';
import { api } from '../lib/api';

const TYPE_NAME: Record<QuestionType, string> = {
  SINGLE: '单选',
  MULTIPLE: '多选',
  JUDGE: '判断',
  FILL: '填空',
  SHORT_ANSWER: '简答',
  TERM: '名词解释',
};

export function EditorPage() {
  const { id } = useParams();
  const bankId = Number(id);
  const navigate = useNavigate();

  const [bankName, setBankName] = useState('');
  const [questions, setQuestions] = useState<QuestionDto[]>([]);
  const [editing, setEditing] = useState<Partial<QuestionDto> | null>(null);
  const [syncCaseGroup, setSyncCaseGroup] = useState(true);

  // Batch chapter assigner
  const [batchChapter, setBatchChapter] = useState('');
  const [batchBy, setBatchBy] = useState<'order' | 'page'>('order');
  const [batchFrom, setBatchFrom] = useState('1');
  const [batchTo, setBatchTo] = useState('20');
  const [toast, setToast] = useState<string | null>(null);

  const reload = async () => {
    const [detail, qs] = await Promise.all([api.getBankDetail(bankId), api.listQuestions(bankId)]);
    setBankName(detail.bank.name);
    setQuestions(qs);
  };

  useEffect(() => {
    void reload();
  }, [bankId]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2600);
  };

  const handleBatchAssign = async () => {
    if (!batchChapter.trim()) return;
    const res = await api.batchChapter(bankId, {
      chapter: batchChapter.trim(),
      by: batchBy,
      from: Number(batchFrom),
      to: Number(batchTo),
    });
    showToast(`已将 ${res.updated} 道题归入「${batchChapter.trim()}」`);
    await reload();
  };

  const handleSaveQuestion = async () => {
    if (!editing || !editing.stem?.trim()) return;
    if (editing.id) {
      await api.updateQuestion(editing.id, { ...editing, syncCaseGroup });
      showToast('已保存题目修改');
    } else {
      await api.createQuestion(bankId, editing);
      showToast('已新增题目');
    }
    setEditing(null);
    await reload();
  };

  const handleUploadImage = async (file: File) => {
    const res = await api.uploadImage(file);
    setEditing((prev) =>
      prev ? { ...prev, images: [...(prev.images ?? []), res.filename] } : prev,
    );
  };

  const allBankImages = [...new Set(questions.flatMap((q) => q.images))];

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-8 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <button
            type="button"
            onClick={() => navigate(`/banks/${bankId}`)}
            className="inline-flex items-center gap-1.5 text-sm text-[var(--text-soft)] hover:text-[var(--text-ink)] mb-1"
          >
            <ArrowLeft className="h-4 w-4" /> 返回「{bankName}」
          </button>
          <h1 className="tiyan-heading text-2xl font-bold">题库编辑与批量分章</h1>
        </div>
        <button
          type="button"
          onClick={() =>
            setEditing({
              type: 'SINGLE',
              chapter: '',
              stem: '',
              options: [
                { key: 'A', text: '' },
                { key: 'B', text: '' },
                { key: 'C', text: '' },
                { key: 'D', text: '' },
              ],
              answer: 'A',
              analysis: '',
              images: [],
            })
          }
          className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm"
        >
          <Plus className="h-4 w-4" /> 手动新增题目
        </button>
      </div>

      {toast && (
        <div className="px-4 py-2.5 rounded-lg bg-[var(--ok-soft)] text-[var(--ok)] text-sm font-medium">
          {toast}
        </div>
      )}

      {/* Batch Chapter Tool */}
      <div className="tiyan-card p-4 flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[180px]">
          <label className="block text-xs text-[var(--text-faint)] mb-1">批量分章名称</label>
          <input
            value={batchChapter}
            onChange={(e) => setBatchChapter(e.target.value)}
            placeholder="如：第一章 细胞生物学"
            className="tiyan-input w-full text-sm"
          />
        </div>
        <div>
          <label className="block text-xs text-[var(--text-faint)] mb-1">划分依据</label>
          <select
            value={batchBy}
            onChange={(e) => setBatchBy(e.target.value as 'order' | 'page')}
            className="tiyan-input text-sm"
          >
            <option value="order">按题号范围</option>
            <option value="page">按原文页码</option>
          </select>
        </div>
        <div className="w-24">
          <label className="block text-xs text-[var(--text-faint)] mb-1">起</label>
          <input
            type="number"
            value={batchFrom}
            onChange={(e) => setBatchFrom(e.target.value)}
            className="tiyan-input w-full text-sm"
          />
        </div>
        <div className="w-24">
          <label className="block text-xs text-[var(--text-faint)] mb-1">止</label>
          <input
            type="number"
            value={batchTo}
            onChange={(e) => setBatchTo(e.target.value)}
            className="tiyan-input w-full text-sm"
          />
        </div>
        <button
          type="button"
          onClick={handleBatchAssign}
          className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm"
        >
          <Layers className="h-4 w-4" /> 批量归章
        </button>
      </div>

      {/* Questions List */}
      <div className="space-y-2.5">
        {questions.map((q) => (
          <div
            key={q.id}
            className="tiyan-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-faint)]">
                <span className="font-mono font-semibold text-[var(--accent-deep)]">
                  #{q.orderInBank}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-sunken)]">
                  {TYPE_NAME[q.type]}
                  {q.subtype ? ` · ${q.subtype}` : ''}
                </span>
                {q.chapter && <span>{q.chapter}</span>}
                {q.sourcePage != null && <span>P.{q.sourcePage}</span>}
                <span className={q.answer ? 'text-[var(--ok)]' : 'text-[var(--warn)]'}>
                  答案：{q.answer ?? '（缺失）'}
                </span>
                {q.images.length > 0 && <span>配图 {q.images.length} 张</span>}
              </div>
              <div className="text-sm line-clamp-2">
                <RichText content={q.stem} allowDisplay={false} />
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setEditing({ ...q })}
                className="tiyan-btn tiyan-btn-ghost px-3 py-1.5 text-xs"
              >
                编辑
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (!confirm(`确定删除第 #${q.orderInBank} 题吗？`)) return;
                  await api.deleteQuestion(q.id);
                  await reload();
                }}
                className="p-1.5 rounded-lg text-[var(--text-faint)] hover:text-[var(--err)] hover:bg-[var(--err-soft)]"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Question Edit / Create Modal */}
      {editing && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setEditing(null)}
        >
          <div
            className="tiyan-card w-full max-w-2xl max-h-[88vh] overflow-y-auto p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="tiyan-heading text-lg font-bold">
                {editing.id ? `编辑题目 #${editing.orderInBank}` : '新增题目'}
              </h3>
              <button type="button" onClick={() => setEditing(null)}>
                <X className="h-4 w-4 text-[var(--text-faint)]" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs text-[var(--text-faint)] mb-1">题型</label>
                <select
                  value={editing.type ?? 'SINGLE'}
                  onChange={(e) => setEditing({ ...editing, type: e.target.value as QuestionType })}
                  className="tiyan-input w-full text-sm"
                >
                  {QuestionTypeValues.map((t) => (
                    <option key={t} value={t}>
                      {TYPE_NAME[t]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[var(--text-faint)] mb-1">医学子型</label>
                <input
                  value={editing.subtype ?? ''}
                  onChange={(e) => setEditing({ ...editing, subtype: e.target.value || null })}
                  placeholder="A1/A2/A3/B"
                  className="tiyan-input w-full text-sm"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs text-[var(--text-faint)] mb-1">所属章节</label>
                <input
                  value={editing.chapter ?? ''}
                  onChange={(e) => setEditing({ ...editing, chapter: e.target.value || null })}
                  className="tiyan-input w-full text-sm"
                />
              </div>
            </div>

            {(editing.sharedStem || editing.subtype === 'A3') && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-[var(--text-faint)]">A3 共用题干材料</label>
                  {editing.caseGroupId && (
                    <label className="text-xs inline-flex items-center gap-1.5 text-[var(--accent-deep)]">
                      <input
                        type="checkbox"
                        checked={syncCaseGroup}
                        onChange={(e) => setSyncCaseGroup(e.target.checked)}
                      />
                      同步更新同组子题
                    </label>
                  )}
                </div>
                <textarea
                  rows={2}
                  value={editing.sharedStem ?? ''}
                  onChange={(e) => setEditing({ ...editing, sharedStem: e.target.value || null })}
                  className="tiyan-input w-full text-sm"
                />
              </div>
            )}

            <div>
              <label className="block text-xs text-[var(--text-faint)] mb-1">题干（支持 Markdown 与 $LaTeX$）</label>
              <textarea
                rows={3}
                value={editing.stem ?? ''}
                onChange={(e) => setEditing({ ...editing, stem: e.target.value })}
                className="tiyan-input w-full text-sm"
              />
            </div>

            {/* Options Editor */}
            {['SINGLE', 'MULTIPLE', 'JUDGE'].includes(editing.type ?? 'SINGLE') && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-[var(--text-faint)]">选项列表</label>
                  <button
                    type="button"
                    onClick={() => {
                      const opts = [...(editing.options ?? [])];
                      const nextKey = String.fromCharCode(65 + opts.length);
                      opts.push({ key: nextKey, text: '' });
                      setEditing({ ...editing, options: opts });
                    }}
                    className="text-xs text-[var(--accent-deep)] hover:underline"
                  >
                    + 添加选项
                  </button>
                </div>
                {(editing.options ?? []).map((opt: QuestionOption, idx: number) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      value={opt.key}
                      onChange={(e) => {
                        const next = [...(editing.options ?? [])];
                        next[idx] = { ...opt, key: e.target.value.toUpperCase() };
                        setEditing({ ...editing, options: next });
                      }}
                      className="tiyan-input w-12 text-center text-sm font-mono"
                    />
                    <input
                      value={opt.text}
                      onChange={(e) => {
                        const next = [...(editing.options ?? [])];
                        next[idx] = { ...opt, text: e.target.value };
                        setEditing({ ...editing, options: next });
                      }}
                      className="tiyan-input flex-1 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const next = (editing.options ?? []).filter((_, i) => i !== idx);
                        setEditing({ ...editing, options: next });
                      }}
                      className="p-1.5 text-[var(--text-faint)] hover:text-[var(--err)]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[var(--text-faint)] mb-1">参考答案</label>
                <input
                  value={editing.answer ?? ''}
                  onChange={(e) => setEditing({ ...editing, answer: e.target.value || null })}
                  placeholder="如 A / AB / 文本"
                  className="tiyan-input w-full text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--text-faint)] mb-1">原文页码（可选）</label>
                <input
                  type="number"
                  value={editing.sourcePage ?? ''}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      sourcePage: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="tiyan-input w-full text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-[var(--text-faint)] mb-1">答案解析</label>
              <textarea
                rows={3}
                value={editing.analysis ?? ''}
                onChange={(e) => setEditing({ ...editing, analysis: e.target.value || null })}
                className="tiyan-input w-full text-sm"
              />
            </div>

            {/* Image Attachment & Cross-Question Reuse */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-[var(--text-faint)]">题目配图</span>
                <label className="tiyan-btn tiyan-btn-ghost px-3 py-1 text-xs cursor-pointer">
                  <ImagePlus className="h-3.5 w-3.5" /> 上传新配图
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadImage(f);
                    }}
                  />
                </label>
              </div>
              {(editing.images ?? []).length > 0 && (
                <div className="space-y-2">
                  <ImageLightbox images={editing.images ?? []} />
                  <div className="flex flex-wrap gap-1.5">
                    {(editing.images ?? []).map((img) => (
                      <button
                        key={img}
                        type="button"
                        onClick={() =>
                          setEditing({
                            ...editing,
                            images: (editing.images ?? []).filter((x) => x !== img),
                          })
                        }
                        className="text-xs px-2 py-0.5 rounded bg-[var(--err-soft)] text-[var(--err)]"
                      >
                        移除 {img.slice(0, 14)}… ×
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {allBankImages.length > 0 && (
                <div className="text-xs text-[var(--text-faint)]">
                  <span>复用本库已有配图：</span>
                  <div className="flex flex-wrap gap-1.5 mt-1">
                    {allBankImages.map((img) => (
                      <button
                        key={img}
                        type="button"
                        onClick={() => {
                          if ((editing.images ?? []).includes(img)) return;
                          setEditing({ ...editing, images: [...(editing.images ?? []), img] });
                        }}
                        className="px-2 py-0.5 rounded border border-[var(--line-strong)] hover:border-[var(--accent)]"
                      >
                        + {img.slice(0, 16)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--line)]">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-sm"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleSaveQuestion}
                className="tiyan-btn tiyan-btn-primary px-5 py-2 text-sm"
              >
                <Save className="h-4 w-4" /> 保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
