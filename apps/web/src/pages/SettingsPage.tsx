import { useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  Coins,
  Cpu,
  Download,
  Eye,
  Moon,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Sun,
  Trash2,
  Upload,
  Wifi,
} from 'lucide-react';
import type { ReasoningEffort, WireApi } from '@tiyan/shared';
import { useTheme } from '../hooks/useTheme';
import { api, type MaskedProviderDto, type SettingsDto } from '../lib/api';
import { UI_THEMES } from '../theme/themes';

export function SettingsPage() {
  const { uiStyle, darkMode, effectiveMode, reducedMotion, setTheme, setDarkMode, setReducedMotion } =
    useTheme();

  const [providers, setProviders] = useState<MaskedProviderDto[]>([]);
  const [settings, setSettings] = useState<SettingsDto | null>(null);
  const [usageDays, setUsageDays] = useState<7 | 30>(7);
  const [usage, setUsage] = useState<Awaited<ReturnType<typeof api.getAiUsage>> | null>(null);
  const [testResults, setTestResults] = useState<Record<number, string>>({});
  const [balances, setBalances] = useState<Record<number, string>>({});
  const [toast, setToast] = useState<string | null>(null);

  // Add Provider form
  const [showAdd, setShowAdd] = useState(false);
  const [pWireApi, setPWireApi] = useState<WireApi>('chat_completions');
  const [pName, setPName] = useState('DeepSeek 主部');
  const [pUrl, setPUrl] = useState('https://api.deepseek.com');
  const [pKey, setPKey] = useState('');
  const [pModel, setPModel] = useState('deepseek-flash');
  const [pVision, setPVision] = useState(false);
  const [pParams, setPParams] = useState('');
  const [addModels, setAddModels] = useState<string[]>([]);
  const [loadingAddModels, setLoadingAddModels] = useState(false);

  // Inline Edit Provider form
  const [editingId, setEditingId] = useState<number | null>(null);
  const [eWireApi, setEWireApi] = useState<WireApi>('chat_completions');
  const [eName, setEName] = useState('');
  const [eUrl, setEUrl] = useState('');
  const [eKey, setEKey] = useState('');
  const [eModel, setEModel] = useState('');
  const [eVision, setEVision] = useState(false);
  const [eParams, setEParams] = useState('');
  const [ePriceHit, setEPriceHit] = useState('');
  const [ePriceMiss, setEPriceMiss] = useState('');
  const [ePriceOut, setEPriceOut] = useState('');
  const [editModels, setEditModels] = useState<string[]>([]);
  const [loadingEditModels, setLoadingEditModels] = useState(false);

  // Custom Prompt Editor
  const [promptKey, setPromptKey] = useState('PARSE');
  const [promptDraft, setPromptDraft] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2800);
  };

  const reload = async () => {
    const [p, s, u] = await Promise.all([
      api.listProviders(),
      api.getSettings(),
      api.getAiUsage(usageDays),
    ]);
    setProviders(p);
    setSettings(s);
    setUsage(u);
    setPromptDraft(s.customPrompts?.[promptKey] || s.defaultPrompts?.[promptKey] || '');
  };

  useEffect(() => {
    void reload();
  }, [usageDays]);

  useEffect(() => {
    if (!settings) return;
    setPromptDraft(settings.customPrompts?.[promptKey] || settings.defaultPrompts?.[promptKey] || '');
  }, [promptKey, settings]);

  const handleWireApiSelect = (next: WireApi) => {
    setPWireApi(next);
    if (next === 'responses' && pUrl === 'https://api.deepseek.com' && pModel === 'deepseek-flash') {
      setPName('Codex 主部');
      setPUrl('https://api.openai.com/v1');
      setPModel('gpt-5.3-codex');
    } else if (
      next === 'chat_completions' &&
      pUrl === 'https://api.openai.com/v1' &&
      pModel === 'gpt-5.3-codex'
    ) {
      setPName('DeepSeek 主部');
      setPUrl('https://api.deepseek.com');
      setPModel('deepseek-flash');
    }
  };

  const handleAddProvider = async () => {
    if (!pName.trim() || !pUrl.trim() || !pKey.trim() || !pModel.trim()) {
      showToast('请完整填写名称、Base URL、API Key 与模型名');
      return;
    }
    try {
      await api.createProvider({
        name: pName.trim(),
        baseUrl: pUrl.trim(),
        apiKey: pKey.trim(),
        model: pModel.trim(),
        wireApi: pWireApi,
        isPrimary: providers.length === 0,
        supportsVision: pVision,
        requestParamsJson: pParams.trim() || null,
      });
      setPKey('');
      setPParams('');
      setAddModels([]);
      setShowAdd(false);
      showToast('模型配置已保存（密钥仅存服务端）');
      await reload();
    } catch (err) {
      showToast(`保存失败：${(err as Error).message}`);
    }
  };

  const startEditProvider = (p: MaskedProviderDto) => {
    setEditingId(p.id);
    setEWireApi(p.wireApi ?? 'chat_completions');
    setEName(p.name);
    setEUrl(p.baseUrl);
    setEKey('');
    setEModel(p.model);
    setEVision(p.supportsVision);
    setEParams(p.requestParamsJson ?? '');
    setEPriceHit(p.priceHitPerM != null ? String(p.priceHitPerM) : '');
    setEPriceMiss(p.priceMissPerM != null ? String(p.priceMissPerM) : '');
    setEPriceOut(p.priceOutPerM != null ? String(p.priceOutPerM) : '');
    setEditModels([]);
  };

  const handleSaveEditProvider = async () => {
    if (editingId === null) return;
    if (!eName.trim() || !eUrl.trim() || !eModel.trim()) {
      showToast('请完整填写名称、Base URL 与模型名');
      return;
    }
    try {
      await api.updateProvider(editingId, {
        name: eName.trim(),
        baseUrl: eUrl.trim(),
        ...(eKey.trim() ? { apiKey: eKey.trim() } : {}),
        model: eModel.trim(),
        wireApi: eWireApi,
        supportsVision: eVision,
        requestParamsJson: eParams.trim() || null,
        ...(ePriceHit.trim() && ePriceMiss.trim() && ePriceOut.trim()
          ? {
              priceHitPerM: Number(ePriceHit),
              priceMissPerM: Number(ePriceMiss),
              priceOutPerM: Number(ePriceOut),
            }
          : { priceHitPerM: null, priceMissPerM: null, priceOutPerM: null }),
      });
      setEditingId(null);
      setEditModels([]);
      showToast('模型配置已更新');
      await reload();
    } catch (err) {
      showToast(`更新失败：${(err as Error).message}`);
    }
  };

  const handleFetchAddModels = async () => {
    if (!pUrl.trim() || !pKey.trim()) {
      showToast('请先填写 Base URL 和 API Key 再拉取可用模型');
      return;
    }
    setLoadingAddModels(true);
    try {
      const r = await api.fetchModelsPreview(pUrl.trim(), pKey.trim());
      if (r.ok && r.models && r.models.length > 0) {
        setAddModels(r.models);
        showToast(`已拉取 ${r.models.length} 个可用模型，点击下方标签即可填入`);
      } else {
        showToast(r.error || '未返回可用模型列表');
      }
    } catch (err) {
      showToast(`拉取失败：${(err as Error).message}`);
    } finally {
      setLoadingAddModels(false);
    }
  };

  const handleFetchEditModels = async (id: number) => {
    setLoadingEditModels(true);
    try {
      const r = eKey.trim()
        ? await api.fetchModelsPreview(eUrl.trim(), eKey.trim())
        : await api.listProviderModels(id);
      if (r.ok && r.models && r.models.length > 0) {
        setEditModels(r.models);
        showToast(`已拉取 ${r.models.length} 个可用模型，点击下方标签即可选择`);
      } else {
        showToast(r.error || '该分组未返回可用模型列表');
      }
    } catch (err) {
      showToast(`拉取失败：${(err as Error).message}`);
    } finally {
      setLoadingEditModels(false);
    }
  };

  const handleRestoreBackup = async (file: File) => {
    if (
      !confirm(
        '确认导入全量备份吗？这将在事务内原子替换当前所有题库、错题与刷题记录（你的本机 AI 模型与 API Key 不会受影响）。',
      )
    ) {
      return;
    }
    try {
      const res = await api.restoreBackup(file);
      showToast(
        `已成功恢复 ${res.summary.banks} 个题库、${res.summary.questions} 道题、${res.summary.images} 张配图`,
      );
    } catch (err) {
      alert((err as Error).message);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-8 py-6 space-y-7">
      <div>
        <p className="text-xs uppercase tracking-[0.2em] text-[var(--text-faint)] mb-1">
          Atelier Configuration · 书案陈设
        </p>
        <h1 className="tiyan-heading text-3xl font-bold">书案设置与模型管理</h1>
      </div>

      {toast && (
        <div className="px-4 py-2.5 rounded-xl bg-[var(--ok-soft)] text-[var(--ok)] text-sm font-medium">
          {toast}
        </div>
      )}

      {/* 分段锚点导航 */}
      <nav className="sticky top-2 z-10 flex flex-wrap gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--bg-glass)] backdrop-blur-md p-1.5 text-xs">
        {[
          { id: 'sec-theme', label: '主题' },
          { id: 'sec-models', label: '模型' },
          { id: 'sec-prefs', label: '偏好与提示词' },
          { id: 'sec-usage', label: '用量账本' },
          { id: 'sec-backup', label: '备份迁移' },
        ].map((s) => (
          <a
            key={s.id}
            href={`#${s.id}`}
            className="px-3 py-1.5 rounded-lg text-[var(--text-soft)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-deep)] transition"
          >
            {s.label}
          </a>
        ))}
      </nav>

      {/* 1. 6 Editorial Material Themes (2x3 Swatch Cards) */}
      <section id="sec-theme" className="tiyan-card p-6 space-y-4 scroll-mt-20">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Palette className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="tiyan-heading text-lg font-bold">书案 6 境 · 多材质日夜主题</h2>
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            {(
              [
                { id: 'light', label: '日间纸卷', icon: Sun },
                { id: 'dark', label: '夜间柔光', icon: Moon },
                { id: 'system', label: '跟随系统', icon: Palette },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setDarkMode(id)}
                className={`px-3 py-1.5 rounded-lg border inline-flex items-center gap-1 cursor-pointer ${
                  darkMode === id
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold'
                    : 'border-[var(--line-strong)] text-[var(--text-soft)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" /> {label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {UI_THEMES.map((t) => {
            const active = uiStyle === t.id;
            const sw = effectiveMode === 'dark' ? t.swatchesDark : t.swatchesLight;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTheme(t.id)}
                className={`p-4 rounded-xl border text-left transition cursor-pointer flex flex-col justify-between gap-3 ${
                  active
                    ? 'border-[var(--accent)] ring-2 ring-[var(--accent-soft)] bg-[var(--bg-sunken)]/60'
                    : 'border-[var(--line-strong)] hover:border-[var(--accent)]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-bold text-sm">{t.label}</div>
                    <div className="text-[11px] text-[var(--text-faint)]">{t.subtitle}</div>
                  </div>
                  {active && <Check className="h-4 w-4 text-[var(--accent)] shrink-0" />}
                </div>
                <div className="flex items-center gap-1.5">
                  {sw.map((hex, idx) => (
                    <span
                      key={idx}
                      className="h-5 flex-1 rounded-md border border-black/15"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </button>
            );
          })}
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-[var(--text-soft)] cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={reducedMotion}
            onChange={(e) => setReducedMotion(e.target.checked)}
          />
          减弱界面动效（关闭印章与斩题动画）
        </label>
      </section>

      {/* 2. Multi-Provider BYOK AI Configuration */}
      <section id="sec-models" className="tiyan-card p-6 space-y-4 scroll-mt-20">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="tiyan-heading text-lg font-bold">大模型配置（OpenAI 兼容 · 自带 API Key）</h2>
          </div>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="tiyan-btn tiyan-btn-primary px-3.5 py-1.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" /> 添加模型
          </button>
        </div>

        {showAdd && (
          <div className="rounded-xl bg-[var(--bg-sunken)] p-4 space-y-3">
            <div>
              <label className="block text-xs text-[var(--text-faint)] mb-1">
                接口协议（wire_api）
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleWireApiSelect('chat_completions')}
                  className={`px-3 py-2 rounded-lg border text-left text-xs transition cursor-pointer ${
                    pWireApi === 'chat_completions'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/70 text-[var(--accent-deep)] font-semibold'
                      : 'border-[var(--line-strong)] bg-[var(--bg-card)] text-[var(--text-soft)]'
                  }`}
                >
                  <div>Chat Completions（默认）</div>
                  <div className="text-[11px] font-mono opacity-80 mt-0.5">
                    /v1/chat/completions
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => handleWireApiSelect('responses')}
                  className={`px-3 py-2 rounded-lg border text-left text-xs transition cursor-pointer ${
                    pWireApi === 'responses'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/70 text-[var(--accent-deep)] font-semibold'
                      : 'border-[var(--line-strong)] bg-[var(--bg-card)] text-[var(--text-soft)]'
                  }`}
                >
                  <div>Codex Responses（全程流式 SSE）</div>
                  <div className="text-[11px] font-mono opacity-80 mt-0.5">
                    wire_api = "responses" · /v1/responses
                  </div>
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div>
                <label className="block text-xs text-[var(--text-faint)] mb-1">名称</label>
                <input
                  value={pName}
                  onChange={(e) => setPName(e.target.value)}
                  className="tiyan-input w-full text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--text-faint)] mb-1">Base URL</label>
                <input
                  value={pUrl}
                  onChange={(e) => setPUrl(e.target.value)}
                  placeholder={
                    pWireApi === 'responses'
                      ? 'https://api.openai.com/v1 或代理地址（自动拼接 /responses）'
                      : 'https://api.deepseek.com'
                  }
                  className="tiyan-input w-full text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--text-faint)] mb-1">API Key（仅存本机后端）</label>
                <input
                  type="password"
                  value={pKey}
                  onChange={(e) => setPKey(e.target.value)}
                  placeholder="sk-..."
                  className="tiyan-input w-full text-sm"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs text-[var(--text-faint)]">模型名</label>
                  <button
                    type="button"
                    disabled={loadingAddModels}
                    onClick={handleFetchAddModels}
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-deep)] hover:underline cursor-pointer"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingAddModels ? 'animate-spin' : ''}`} />
                    {loadingAddModels ? '拉取中…' : '拉取可用模型'}
                  </button>
                </div>
                <input
                  value={pModel}
                  onChange={(e) => setPModel(e.target.value)}
                  placeholder={pWireApi === 'responses' ? 'gpt-5.3-codex' : 'deepseek-flash'}
                  className="tiyan-input w-full text-sm"
                />
              </div>
            </div>
            {addModels.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] text-[var(--text-faint)]">
                  当前 Key 可用模型（点击选择）：
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                  {addModels.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setPModel(m)}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-mono border cursor-pointer ${
                        pModel === m
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold'
                          : 'border-[var(--line-strong)] bg-[var(--bg-card)] text-[var(--text-soft)] hover:border-[var(--accent)]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div>
              <label className="block text-xs text-[var(--text-faint)] mb-1">
                自定义请求参数 JSON（可选；值设为 null 可剔除上游不兼容字段，如 {`{"temperature": null}`} 或 {`{"reasoning": {"effort": "xhigh"}}`}）
              </label>
              <input
                value={pParams}
                onChange={(e) => setPParams(e.target.value)}
                placeholder={pWireApi === 'responses' ? '{"reasoning": {"effort": "medium"}}' : '{"temperature": null}'}
                className="tiyan-input w-full text-xs font-mono"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={pVision}
                  onChange={(e) => setPVision(e.target.checked)}
                />
                支持视觉识图（用于扫描 PDF / 图片导入）
              </label>
              <button
                type="button"
                onClick={handleAddProvider}
                className="tiyan-btn tiyan-btn-primary px-4 py-1.5 text-xs"
              >
                保存模型
              </button>
            </div>
          </div>
        )}

        {providers.length === 0 ? (
          <p className="text-xs text-[var(--text-faint)]">
            尚未配置模型。不配置也可纯离线刷题和正则导入；配置任意 OpenAI 兼容模型（如 DeepSeek）即可解锁 AI 解析、三省六部和流式问 AI。
          </p>
        ) : (
          <div className="space-y-2.5">
            {providers.map((p) => (
              <div
                key={p.id}
                className="p-4 rounded-xl border border-[var(--line-strong)] space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-sm">{p.name}</span>
                      {p.isPrimary && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold">
                          主部
                        </span>
                      )}
                      {p.wireApi === 'responses' ? (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-sunken)] border border-[var(--accent)]/40 text-[var(--accent-deep)] font-mono">
                          Responses · 流式
                        </span>
                      ) : (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-sunken)] text-[var(--text-faint)] font-mono">
                          Chat
                        </span>
                      )}
                      {p.supportsVision && (
                        <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-[var(--ok-soft)] text-[var(--ok)]">
                          <Eye className="h-3 w-3" /> 视觉
                        </span>
                      )}
                      <span className="text-xs font-mono text-[var(--text-faint)]">{p.model}</span>
                    </div>
                    <div className="text-xs text-[var(--text-faint)] truncate">
                      {p.baseUrl} · Key: {p.apiKeyMasked}
                    </div>
                    {testResults[p.id] && (
                      <div className="text-xs text-[var(--accent-deep)] break-all">{testResults[p.id]}</div>
                    )}
                    {balances[p.id] && (
                      <div className="text-xs text-[var(--ok)]">{balances[p.id]}</div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {!p.isPrimary && (
                      <button
                        type="button"
                        onClick={async () => {
                          await api.updateProvider(p.id, { isPrimary: true });
                          await reload();
                        }}
                        className="tiyan-btn tiyan-btn-ghost px-2.5 py-1 text-xs"
                      >
                        设为主部
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        editingId === p.id ? setEditingId(null) : startEditProvider(p)
                      }
                      className="tiyan-btn tiyan-btn-ghost px-2.5 py-1 text-xs"
                    >
                      <Pencil className="h-3 w-3" /> {editingId === p.id ? '收起' : '编辑'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const nextApi: WireApi =
                          p.wireApi === 'responses' ? 'chat_completions' : 'responses';
                        await api.updateProvider(p.id, { wireApi: nextApi });
                        showToast(
                          nextApi === 'responses'
                            ? `已切换为 Responses 流式协议`
                            : `已切换为 Chat Completions 协议`,
                        );
                        await reload();
                      }}
                      className="tiyan-btn tiyan-btn-ghost px-2.5 py-1 text-xs"
                    >
                      {p.wireApi === 'responses' ? '切 Chat' : '切 Responses'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.updateProvider(p.id, { enabled: !p.enabled });
                        await reload();
                      }}
                      className={`tiyan-btn tiyan-btn-ghost px-2.5 py-1 text-xs ${
                        p.enabled ? 'text-[var(--ok)]' : 'text-[var(--text-faint)]'
                      }`}
                    >
                      {p.enabled ? '已启用' : '已停用'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setTestResults((m) => ({ ...m, [p.id]: '测试连通中…' }));
                        try {
                          const r = await api.testProvider(p.id);
                          setTestResults((m) => ({
                            ...m,
                            [p.id]: r.ok ? `连通成功 (${r.latencyMs}ms)` : `失败：${r.error}`,
                          }));
                        } catch (err) {
                          setTestResults((m) => ({ ...m, [p.id]: `失败：${(err as Error).message}` }));
                        }
                      }}
                      className="tiyan-btn tiyan-btn-ghost px-2.5 py-1 text-xs"
                    >
                      <Wifi className="h-3 w-3" /> 测试
                    </button>
                    {p.baseUrl.includes('deepseek.com') && (
                      <button
                        type="button"
                        onClick={async () => {
                          const b = await api.getProviderBalance(p.id);
                          setBalances((m) => ({
                            ...m,
                            [p.id]: b.available
                              ? `账户余额：${b.totalBalance} ${b.currency}`
                              : b.message ?? '不可用',
                          }));
                        }}
                        className="tiyan-btn tiyan-btn-ghost px-2.5 py-1 text-xs"
                      >
                        查余额
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteProvider(p.id);
                        await reload();
                      }}
                      className="p-1.5 rounded-lg text-[var(--text-faint)] hover:text-[var(--err)]"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {editingId === p.id && (
                  <div className="rounded-xl bg-[var(--bg-sunken)] p-3.5 space-y-3 border-t border-[var(--line)]">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                      <div>
                        <label className="block text-xs text-[var(--text-faint)] mb-1">名称</label>
                        <input
                          value={eName}
                          onChange={(e) => setEName(e.target.value)}
                          className="tiyan-input w-full text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--text-faint)] mb-1">接口协议（wire_api）</label>
                        <select
                          value={eWireApi}
                          onChange={(e) => setEWireApi(e.target.value as WireApi)}
                          className="tiyan-input w-full text-sm"
                        >
                          <option value="chat_completions">Chat Completions (/v1/chat/completions)</option>
                          <option value="responses">Codex Responses (/v1/responses · 全程流式)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--text-faint)] mb-1">Base URL</label>
                        <input
                          value={eUrl}
                          onChange={(e) => setEUrl(e.target.value)}
                          className="tiyan-input w-full text-sm"
                        />
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-xs text-[var(--text-faint)]">模型名</label>
                          <button
                            type="button"
                            disabled={loadingEditModels}
                            onClick={() => handleFetchEditModels(p.id)}
                            className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-deep)] hover:underline cursor-pointer"
                          >
                            <RefreshCw className={`h-3 w-3 ${loadingEditModels ? 'animate-spin' : ''}`} />
                            {loadingEditModels ? '拉取中…' : '拉取可用模型'}
                          </button>
                        </div>
                        <input
                          value={eModel}
                          onChange={(e) => setEModel(e.target.value)}
                          className="tiyan-input w-full text-sm font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--text-faint)] mb-1">
                          新 API Key（留空则沿用已保存密钥）
                        </label>
                        <input
                          type="password"
                          value={eKey}
                          onChange={(e) => setEKey(e.target.value)}
                          placeholder="留空保持不变"
                          className="tiyan-input w-full text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--text-faint)] mb-1">
                          自定义请求参数 JSON（可选）
                        </label>
                        <input
                          value={eParams}
                          onChange={(e) => setEParams(e.target.value)}
                          placeholder='{"temperature": null}'
                          className="tiyan-input w-full text-xs font-mono"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs text-[var(--text-faint)] mb-1">
                          自定义单价（每百万 Token / ¥，三项都填才生效；留空则不估算成本）
                        </label>
                        <div className="grid grid-cols-3 gap-2">
                          <input
                            type="number" min="0" step="0.01"
                            value={ePriceHit}
                            onChange={(e) => setEPriceHit(e.target.value)}
                            placeholder="缓存命中"
                            className="tiyan-input w-full text-xs"
                            aria-label="缓存命中单价"
                          />
                          <input
                            type="number" min="0" step="0.01"
                            value={ePriceMiss}
                            onChange={(e) => setEPriceMiss(e.target.value)}
                            placeholder="输入未命中"
                            className="tiyan-input w-full text-xs"
                            aria-label="输入未命中单价"
                          />
                          <input
                            type="number" min="0" step="0.01"
                            value={ePriceOut}
                            onChange={(e) => setEPriceOut(e.target.value)}
                            placeholder="输出"
                            className="tiyan-input w-full text-xs"
                            aria-label="输出单价"
                          />
                        </div>
                      </div>
                    </div>

                    {editModels.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] text-[var(--text-faint)]">
                          该 Key 分组可用模型（共 {editModels.length} 个，点击即可填入）：
                        </div>
                        <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                          {editModels.map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => setEModel(m)}
                              className={`px-2 py-0.5 rounded-md text-[11px] font-mono border cursor-pointer ${
                                eModel === m
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold'
                                  : 'border-[var(--line-strong)] bg-[var(--bg-card)] text-[var(--text-soft)] hover:border-[var(--accent)]'
                              }`}
                            >
                              {m}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={eVision}
                          onChange={(e) => setEVision(e.target.checked)}
                        />
                        支持视觉识图
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="tiyan-btn tiyan-btn-ghost px-3 py-1.5 text-xs"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={handleSaveEditProvider}
                          className="tiyan-btn tiyan-btn-primary px-4 py-1.5 text-xs"
                        >
                          <Save className="h-3.5 w-3.5" /> 保存修改
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 3. Study & AI Preferences + Custom System Prompts */}
      {settings && (
        <section id="sec-prefs" className="tiyan-card p-6 space-y-5 scroll-mt-20">
          <h2 className="tiyan-heading text-lg font-bold">刷题与 AI 默认偏好</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
            <div>
              <label className="block text-xs text-[var(--text-faint)] mb-1">
                速刷自动切题秒数（1–10s）
              </label>
              <input
                type="number"
                min={1}
                max={10}
                value={settings.speedSeconds}
                onChange={(e) =>
                  setSettings({ ...settings, speedSeconds: Math.min(10, Math.max(1, Number(e.target.value))) })
                }
                className="tiyan-input w-full text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[var(--text-faint)] mb-1">默认思考强度</label>
              <select
                value={settings.defaultReasoningEffort}
                onChange={(e) =>
                  setSettings({ ...settings, defaultReasoningEffort: e.target.value as ReasoningEffort })
                }
                className="tiyan-input w-full text-sm"
              >
                <option value="off">Off</option>
                <option value="low">Low（推荐）</option>
                <option value="high">High</option>
                <option value="max">Max</option>
              </select>
            </div>
            <div className="flex items-end pb-1.5">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.useThreeMinistries}
                  onChange={(e) =>
                    setSettings({ ...settings, useThreeMinistries: e.target.checked })
                  }
                />
                深度解题默认启用三省六部
              </label>
            </div>
          </div>

          <div className="pt-3 border-t border-[var(--line)] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-soft)]">
                系统提示词自定义（固定前缀有利于缓存命中）
              </span>
              <select
                value={promptKey}
                onChange={(e) => setPromptKey(e.target.value)}
                className="tiyan-input py-1 text-xs"
              >
                <option value="PARSE">题目结构化解析 (PARSE)</option>
                <option value="ANSWER">批量生成解析 (ANSWER)</option>
                <option value="MINIMAL">极简解析 (MINIMAL)</option>
                <option value="DEEP_SOLVE">单题深度解题 (DEEP_SOLVE)</option>
                <option value="ASK">随题问 AI (ASK)</option>
                <option value="VISION_OCR">扫描件视觉识图 (VISION_OCR)</option>
              </select>
            </div>
            <textarea
              rows={5}
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
              className="tiyan-input w-full text-xs font-mono"
            />
            <button
              type="button"
              onClick={async () => {
                await api.updateSettings({
                  speedSeconds: settings.speedSeconds,
                  defaultReasoningEffort: settings.defaultReasoningEffort,
                  useThreeMinistries: settings.useThreeMinistries,
                  customPrompts: { ...settings.customPrompts, [promptKey]: promptDraft },
                });
                showToast('偏好与提示词已保存');
                await reload();
              }}
              className="tiyan-btn tiyan-btn-primary px-4 py-2 text-xs"
            >
              <Save className="h-3.5 w-3.5" /> 保存偏好与提示词
            </button>
            <button
              type="button"
              onClick={async () => {
                await api.updateSettings({ onboardingDismissed: false }).catch(() => {});
                window.location.assign('/');
              }}
              className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-xs"
            >
              <BookOpen className="h-3.5 w-3.5" /> 重新查看入门引导
            </button>
          </div>
        </section>
      )}

      {/* 4. AI Token & Cost Usage Ledger */}
      {usage && (
        <section id="sec-usage" className="tiyan-card p-6 space-y-4 scroll-mt-20">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Coins className="h-4 w-4 text-[var(--warn)]" />
              <h2 className="tiyan-heading text-lg font-bold">AI 用量账本与参考成本</h2>
            </div>
            <div className="flex gap-1.5 text-xs">
              {([7, 30] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setUsageDays(d)}
                  className={`px-3 py-1 rounded-lg border cursor-pointer ${
                    usageDays === d
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold'
                      : 'border-[var(--line-strong)]'
                  }`}
                >
                  近 {d} 天
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
            <div className="rounded-xl bg-[var(--bg-sunken)] p-3">
              <div className="text-xs text-[var(--text-faint)]">参考成本（估算，非账单）</div>
              <div className="font-mono text-lg font-bold">
                {usage.estimatedCny !== null ? `¥${usage.estimatedCny.toFixed(4)}` : '—'}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--bg-sunken)] p-3">
              <div className="text-xs text-[var(--text-faint)]">前缀缓存命中率</div>
              <div className="font-mono text-lg font-bold text-[var(--ok)]">
                {usage.cacheHitRate}%
              </div>
            </div>
            <div className="rounded-xl bg-[var(--bg-sunken)] p-3">
              <div className="text-xs text-[var(--text-faint)]">输入命中 / 未命中</div>
              <div className="font-mono text-sm font-semibold">
                {usage.totalCacheHit.toLocaleString()} / {usage.totalCacheMiss.toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--bg-sunken)] p-3">
              <div className="text-xs text-[var(--text-faint)]">输出 Token / 调用数</div>
              <div className="font-mono text-sm font-semibold">
                {usage.totalOutput.toLocaleString()} ({usage.calls} 次)
              </div>
            </div>
          </div>
          <p className="text-[11px] text-[var(--text-faint)] leading-relaxed">
            {usage.estimatedCny === null
              ? `当前 ${usage.unpricedModels.join('、') || '部分模型'} 未配置单价，无法估算成本，仅展示 Token 用量。可在上方模型配置中填写自定义单价；第三方服务商定价随时变动，此处不猜测价格。`
              : usage.costBasis === 'deepseek_estimate'
                ? '按 DeepSeek 官方峰谷价估算，含法定节假日与北京时间时段系数。'
                : '按你配置的自定义单价估算。'}
            {' '}金额仅为参考，以服务商实际账单为准。
          </p>
        </section>
      )}

      {/* 5. Full-Site Atomic Backup & Restore */}
      <section id="sec-backup" className="tiyan-card p-6 space-y-3 scroll-mt-20">
        <h2 className="tiyan-heading text-lg font-bold">全量数据备份与迁移</h2>
        <p className="text-xs text-[var(--text-soft)]">
          一键打包全部题库、配图、学习进度、错题本、收藏、斩题、笔记、问 AI 历史与刷题时长（带 SHA-256 校验，不含明文 API Key）。恢复时采用事务原子替换，本机模型与偏好设置不受影响。
        </p>
        <div className="flex flex-wrap gap-3 pt-1">
          <a href="/api/backup/export" download className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm">
            <Download className="h-4 w-4" /> 导出全量备份 (.zip)
          </a>
          <label className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-sm cursor-pointer">
            <Upload className="h-4 w-4" /> 从备份包恢复
            <input
              type="file"
              accept=".zip"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleRestoreBackup(f);
                e.target.value = '';
              }}
            />
          </label>
        </div>
      </section>
    </div>
  );
}
