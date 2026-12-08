import React, { useEffect, useMemo, useRef, useState } from "react";
import { formatBillingWorkDate } from "./billingActivity.js";
import { buildProformaDocumentModel } from "./billingProformaDocument";
import { downloadProformaPdf } from "./billingProformaPdf";
import {
  buildProformaFromRecords,
  DAILY_FIXED_QUANTITY_KEY,
  getPeriodBounds,
  type ActivityMetricKey,
  type PricingConcept,
  type PricingConfig,
  type PricingMode,
  type PricingPeriodType,
  type ProformaSupplement,
} from "./billingPricing";
import {
  loadExcludedRecordIds,
  loadPeriodSupplements,
  loadPricingConfig,
  loadRecordQuantities,
  saveExcludedRecordIds,
  savePeriodSupplements,
  savePricingConfig,
  saveRecordQuantities,
} from "./billingPricingStorage";
import type { BillingRecord } from "./billingSupabaseService";
import {
  createDebouncedSaver,
  shouldApplyRemoteResponse,
  type BillingPricingRemote,
  type PeriodDraft,
} from "./billingPricingSupabaseService";
import {
  getLocalSyncUpdatedAt,
  hasSavedPeriodDraft,
  hasSavedPricingConfig,
  markLocalSyncUpdatedAt,
} from "./billingPricingStorage";

interface Props {
  userId?: string;
  records: readonly BillingRecord[];
  remote?: BillingPricingRemote;
}

const METRIC_OPTIONS: ReadonlyArray<{ value: ActivityMetricKey; label: string }> = [
  { value: "deliveriesCompleted", label: "Entregas realizadas" },
  { value: "pickupsCompleted", label: "Recogidas realizadas" },
  { value: "completedStops", label: "Paradas completadas" },
  { value: "kilometers", label: "Kilómetros recorridos" },
  { value: "deliveriesWeightKg", label: "Peso entregas realizadas (kg)" },
  { value: "pickupsWeightKg", label: "Peso recogidas realizadas (kg)" },
  { value: "totalWeightKg", label: "Peso total realizado (kg)" },
  { value: "manual_nota", label: "Nota (cantidad manual)" },
  { value: "manual_expedicion", label: "Expedición (cantidad manual)" },
  { value: "manual", label: "Otro concepto manual" },
];

const migrateLegacyMetric = (metric: ActivityMetricKey): ActivityMetricKey => {
  if (metric === "deliveriesPlanned") return "deliveriesCompleted";
  if (metric === "pickupsPlanned") return "pickupsCompleted";
  if (metric === "totalStops") return "completedStops";
  return metric;
};

const migratePricingConfig = (config: PricingConfig): PricingConfig => ({
  ...config,
  concepts: config.concepts.map((concept) => {
    const metric = migrateLegacyMetric(concept.metric);
    return metric === concept.metric ? concept : { ...concept, metric };
  }),
});

const MODE_OPTIONS: ReadonlyArray<{
  value: Exclude<PricingMode, "weight_tiers">;
  label: string;
}> = [
  { value: "unit", label: "Por unidad" },
  { value: "bundle", label: "Precio conjunto" },
  { value: "total", label: "Importe total" },
  { value: "percent", label: "Porcentaje" },
];

const euroFormatter = new Intl.NumberFormat("es-ES", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const unitRateFormatter = new Intl.NumberFormat("es-ES", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 5,
});

const formatEuro = (value: number): string => euroFormatter.format(value);

const formatUnitEuro = (value: number): string =>
  `${unitRateFormatter.format(value)} €`;

const formatPercentValue = (value: number): string =>
  `${unitRateFormatter.format(value)} %`;

const madridToday = (): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((part) => part.type === "year")?.value ?? "2026";
  const m = parts.find((part) => part.type === "month")?.value ?? "01";
  const d = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
};

const parseNonNegativeInput = (raw: string): number => {
  const normalized = raw.replace(",", ".").trim();
  if (!normalized) return 0;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
};

const makeId = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

const BillingPricingSection: React.FC<Props> = ({ userId, records, remote }) => {
  const [periodType, setPeriodType] = useState<PricingPeriodType>("day");
  const [periodAnchor, setPeriodAnchor] = useState<string>(
    () => records[0]?.work_date ?? madridToday(),
  );
  const [hasManualAnchor, setHasManualAnchor] = useState(false);

  const [isTariffOpen, setIsTariffOpen] = useState(false);
  const [isDailyFixedOpen, setIsDailyFixedOpen] = useState(false);
  const [isMinimumOpen, setIsMinimumOpen] = useState(false);
  const [isConceptsOpen, setIsConceptsOpen] = useState(false);
  const [openDayRecords, setOpenDayRecords] = useState<Record<string, boolean>>({});
  const [syncWarning, setSyncWarning] = useState(false);
  const [remoteReadyScope, setRemoteReadyScope] = useState<{
    remote: BillingPricingRemote;
    userId: string;
    periodType: PricingPeriodType;
    periodAnchor: string;
  } | null>(null);
  const localEditRevision = useRef(0);
  const configDirty = useRef(false);
  const draftDirty = useRef(false);
  const [pdfError, setPdfError] = useState("");

  const [config, setConfig] = useState<PricingConfig>(() =>
    migratePricingConfig(loadPricingConfig(userId)),
  );
  const [recordQuantities, setRecordQuantities] = useState<
    Record<string, number>
  >(() => loadRecordQuantities(userId));
  const [excludedRecordIds, setExcludedRecordIds] = useState<string[]>(() =>
    loadExcludedRecordIds(userId),
  );
  const [supplements, setSupplements] = useState<ProformaSupplement[]>(() =>
    loadPeriodSupplements(
      userId,
      "day",
      records[0]?.work_date ?? madridToday(),
    ),
  );

  const syncScope = periodType === "month"
    ? periodAnchor.slice(0, 7)
    : periodType === "week"
      ? getPeriodBounds("week", periodAnchor).start
      : periodAnchor;
  const remoteReady = !remote || !userId || (
    remoteReadyScope?.remote === remote &&
    remoteReadyScope.userId === userId &&
    remoteReadyScope.periodType === periodType &&
    remoteReadyScope.periodAnchor === periodAnchor
  );
  const configSaver = useMemo(() => remote && userId
    ? createDebouncedSaver(async (value: PricingConfig) => {
        try {
          const row = await remote.saveConfig(userId, value);
          markLocalSyncUpdatedAt(userId, "config", row.updatedAt);
          setSyncWarning(false);
        } catch {
          setSyncWarning(true);
        }
      })
    : null, [remote, userId]);
  const draftSaver = useMemo(() => remote && userId
    ? createDebouncedSaver(async (value: PeriodDraft) => {
        try {
          const row = await remote.saveDraft(userId, periodType, syncScope, value);
          markLocalSyncUpdatedAt(userId, `draft:${periodType}:${syncScope}`, row.updatedAt);
          setSyncWarning(false);
        } catch {
          setSyncWarning(true);
        }
      })
    : null, [remote, userId, periodType, syncScope]);

  useEffect(() => () => {
    if (configSaver) void configSaver.flush().catch(() => undefined);
  }, [configSaver]);

  useEffect(() => () => {
    if (draftSaver) void draftSaver.flush().catch(() => undefined);
  }, [draftSaver]);

  useEffect(() => {
    const loadedConfig = migratePricingConfig(loadPricingConfig(userId));
    setConfig(loadedConfig);
    setRecordQuantities(loadRecordQuantities(userId));
    setExcludedRecordIds(loadExcludedRecordIds(userId));
  }, [userId]);

  useEffect(() => {
    if (!hasManualAnchor && records.length > 0) {
      const latestDate = records[0].work_date;
      if (latestDate) {
        setPeriodAnchor(
          periodType === "month" ? latestDate.slice(0, 7) : latestDate,
        );
      }
    }
  }, [records, hasManualAnchor, periodType]);

  useEffect(() => {
    setSupplements(loadPeriodSupplements(userId, periodType, periodAnchor));
  }, [userId, periodType, periodAnchor]);

  const updateConfig = (updater: (prev: PricingConfig) => PricingConfig) => {
    localEditRevision.current += 1;
    configDirty.current = true;
    setConfig((prev) => {
      const next = updater(prev);
      savePricingConfig(userId, next);
      return next;
    });
  };

  const updateRecordQuantities = (
    updater: (prev: Record<string, number>) => Record<string, number>,
  ) => {
    localEditRevision.current += 1;
    draftDirty.current = true;
    if (userId) markLocalSyncUpdatedAt(userId, `draft:${periodType}:${syncScope}`);
    setRecordQuantities((prev) => {
      const next = updater(prev);
      saveRecordQuantities(userId, next);
      return next;
    });
  };

  const updateExcludedRecordIds = (
    updater: (prev: string[]) => string[],
  ) => {
    localEditRevision.current += 1;
    draftDirty.current = true;
    if (userId) markLocalSyncUpdatedAt(userId, `draft:${periodType}:${syncScope}`);
    setExcludedRecordIds((prev) => {
      const next = updater(prev);
      saveExcludedRecordIds(userId, next);
      return next;
    });
  };

  const updateSupplements = (
    updater: (prev: ProformaSupplement[]) => ProformaSupplement[],
  ) => {
    localEditRevision.current += 1;
    draftDirty.current = true;
    if (userId) markLocalSyncUpdatedAt(userId, `draft:${periodType}:${syncScope}`);
    setSupplements((prev) => {
      const next = updater(prev);
      savePeriodSupplements(userId, periodType, periodAnchor, next);
      return next;
    });
  };

  const handlePeriodTypeChange = (nextType: PricingPeriodType) => {
    setHasManualAnchor(true);
    setPeriodType(nextType);
    setPeriodAnchor((prev) => {
      if (nextType === "month") return prev.slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(prev)) {
        const matchingDay = records.find((record) =>
          record.work_date.startsWith(`${prev}-`),
        )?.work_date;
        return matchingDay ?? `${prev}-01`;
      }
      return prev;
    });
  };

  const handleAddConcept = () => {
    updateConfig((prev) => ({
      ...prev,
      concepts: [
        ...prev.concepts,
        {
          id: makeId("concept"),
          label: "Nuevo concepto",
          mode: "unit",
          metric: "manual",
          unitPrice: 0,
          enabled: true,
        },
      ],
    }));
  };

  const handleUpdateConcept = (
    conceptId: string,
    patch: Partial<PricingConcept>,
  ) => {
    updateConfig((prev) => ({
      ...prev,
      concepts: prev.concepts.map((concept) => {
        if (concept.id !== conceptId) return concept;
        const updated: PricingConcept = { ...concept, ...patch };
        if (updated.mode !== "bundle") {
          delete updated.includedConceptIds;
        } else if (!updated.includedConceptIds) {
          updated.includedConceptIds = [];
        }
        if (updated.mode === "percent" && updated.percent === undefined) {
          updated.percent = 0;
        }
        return updated;
      }),
    }));
  };

  const handleToggleBundleInclusion = (
    bundleId: string,
    includedId: string,
  ) => {
    updateConfig((prev) => ({
      ...prev,
      concepts: prev.concepts.map((concept) => {
        if (concept.id !== bundleId) return concept;
        const current = concept.includedConceptIds ?? [];
        const exists = current.includes(includedId);
        return {
          ...concept,
          includedConceptIds: exists
            ? current.filter((id) => id !== includedId)
            : [...current, includedId],
        };
      }),
    }));
  };

  const handleDeleteConcept = (concept: PricingConcept) => {
    const label = concept.label.trim() || "este concepto";
    if (!window.confirm(`¿Eliminar el concepto «${label}» de la tarifa?`)) {
      return;
    }
    updateConfig((prev) => ({
      ...prev,
      concepts: prev.concepts
        .filter((item) => item.id !== concept.id)
        .map((item) =>
          item.includedConceptIds
            ? {
                ...item,
                includedConceptIds: item.includedConceptIds.filter(
                  (id) => id !== concept.id,
                ),
              }
            : item,
        ),
    }));
  };

  const handleDayQuantityChange = (
    recordId: string,
    conceptId: string,
    rawValue: string,
  ) => {
    const qty = parseNonNegativeInput(rawValue);
    updateRecordQuantities((prev) => ({
      ...prev,
      [`${recordId}::${conceptId}`]: qty,
    }));
  };

  const handleResetDay = (recordId: string) => {
    const prefix = `${recordId}::`;
    updateRecordQuantities((prev) => {
      const next: Record<string, number> = {};
      for (const [key, value] of Object.entries(prev)) {
        if (!key.startsWith(prefix)) {
          next[key] = value;
        }
      }
      return next;
    });
  };

  const handleToggleExcludeDay = (recordId: string) => {
    updateExcludedRecordIds((prev) =>
      prev.includes(recordId)
        ? prev.filter((id) => id !== recordId)
        : [...prev, recordId],
    );
  };

  const handleAddSupplement = () => {
    const nextSupplement: ProformaSupplement = {
      id: makeId("sup"),
      description: "",
      quantity: 1,
      unitPrice: 0,
    };
    updateSupplements((prev) => [...prev, nextSupplement]);
  };

  const handleUpdateSupplement = (
    supplementId: string,
    patch: Partial<ProformaSupplement>,
  ) => {
    updateSupplements((prev) =>
      prev.map((item) =>
        item.id === supplementId ? { ...item, ...patch } : item,
      ),
    );
  };

  const handleDeleteSupplement = (supplementId: string) => {
    updateSupplements((prev) =>
      prev.filter((item) => item.id !== supplementId),
    );
  };

  const proforma = useMemo(
    () =>
      buildProformaFromRecords(records, config, {
        periodType,
        periodAnchor,
        overrides: {
          conceptQuantities: recordQuantities,
          excludedRecordIds,
          supplements,
        },
      }),
    [
      records,
      config,
      periodType,
      periodAnchor,
      recordQuantities,
      excludedRecordIds,
      supplements,
    ],
  );

  useEffect(() => {
    if (!remote || !userId) return;
    let cancelled = false;
    const revisionAtRequest = localEditRevision.current;
    const periodKey = periodType === "month" ? periodAnchor.slice(0, 7) : proforma.periodStart;
    const recordIds = new Set(proforma.days.map((day) => day.recordId));
    const localQuantities = Object.fromEntries(Object.entries(recordQuantities).filter(([key]) =>
      [...recordIds].some((id) => key.startsWith(`${id}::`))));
    const localExcluded = excludedRecordIds.filter((id) => recordIds.has(id));
    const localDraft: PeriodDraft = { recordQuantities: localQuantities, excludedRecordIds: localExcluded, supplements };

    void Promise.allSettled([
      remote.loadConfig(userId),
      remote.loadDraft(userId, periodType, periodKey),
    ]).then(async ([configResult, draftResult]) => {
      if (cancelled) return;
      let failed = false;
      if (configResult.status === "rejected") failed = true;
      else if (configResult.value) {
        const remoteRow = configResult.value;
        const localAt = getLocalSyncUpdatedAt(userId, "config");
        const hasLocalConfig = hasSavedPricingConfig(userId);
        const localEditedDuringLoad = revisionAtRequest !== localEditRevision.current;
        if (!localEditedDuringLoad && (
          !hasLocalConfig ||
          shouldApplyRemoteResponse(revisionAtRequest, localEditRevision.current, localAt, remoteRow.updatedAt)
        )) {
          const value = migratePricingConfig(remoteRow.value as PricingConfig);
          setConfig(value);
          savePricingConfig(userId, value);
          markLocalSyncUpdatedAt(userId, "config", remoteRow.updatedAt);
          configDirty.current = false;
        } else if (localEditedDuringLoad || (hasLocalConfig && localAt && Date.parse(localAt) > Date.parse(remoteRow.updatedAt))) {
          configDirty.current = true;
        }
      } else if (hasSavedPricingConfig(userId) && revisionAtRequest === localEditRevision.current) {
        try {
          const row = await remote.saveConfig(userId, config);
          markLocalSyncUpdatedAt(userId, "config", row.updatedAt);
        } catch { failed = true; }
      } else if (hasSavedPricingConfig(userId)) {
        configDirty.current = true;
      }

      if (cancelled) return;
      if (draftResult.status === "rejected") failed = true;
      else if (draftResult.value) {
        const remoteRow = draftResult.value;
        const draftTimestamps = [getLocalSyncUpdatedAt(userId, `draft:${periodType}:${periodAnchor}`), getLocalSyncUpdatedAt(userId, `draft:${periodType}:${periodKey}`)].filter((value): value is string => Boolean(value));
        const localAt = draftTimestamps.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
        if (shouldApplyRemoteResponse(revisionAtRequest, localEditRevision.current, localAt, remoteRow.updatedAt)) {
          const value = remoteRow.value;
          setRecordQuantities((prev) => ({
            ...Object.fromEntries(
              Object.entries(prev).filter(([key]) =>
                ![...recordIds].some((id) => key.startsWith(`${id}::`)),
              ),
            ),
            ...value.recordQuantities,
          }));
          setExcludedRecordIds((prev) => [...prev.filter((id) => !recordIds.has(id)), ...value.excludedRecordIds]);
          setSupplements(value.supplements as ProformaSupplement[]);
          saveRecordQuantities(userId, { ...recordQuantities, ...value.recordQuantities });
          saveExcludedRecordIds(userId, [...excludedRecordIds.filter((id) => !recordIds.has(id)), ...value.excludedRecordIds]);
          savePeriodSupplements(userId, periodType, periodAnchor, value.supplements as ProformaSupplement[]);
          markLocalSyncUpdatedAt(userId, `draft:${periodType}:${periodKey}`, remoteRow.updatedAt);
          draftDirty.current = false;
        } else if (revisionAtRequest !== localEditRevision.current || (localAt && Date.parse(localAt) > Date.parse(remoteRow.updatedAt))) {
          draftDirty.current = true;
        }
      } else if (hasSavedPeriodDraft(userId, periodType, periodAnchor, [...recordIds]) &&
        (Object.keys(localQuantities).length > 0 || localExcluded.length > 0 || supplements.length > 0)) {
        if (revisionAtRequest !== localEditRevision.current) {
          draftDirty.current = true;
        } else {
          try {
            const row = await remote.saveDraft(userId, periodType, periodKey, localDraft);
            markLocalSyncUpdatedAt(userId, `draft:${periodType}:${periodKey}`, row.updatedAt);
          } catch { failed = true; }
        }
      }
      if (cancelled) return;
      setSyncWarning(failed);
      setRemoteReadyScope({ remote, userId, periodType, periodAnchor });
    });
    return () => { cancelled = true; };
  }, [remote, userId, periodType, periodAnchor]);

  useEffect(() => {
    if (!remoteReady) return;
    if (configDirty.current && configSaver) {
      configSaver.schedule(config);
      configDirty.current = false;
    }
  }, [remoteReady, config, configSaver]);

  useEffect(() => {
    if (!remoteReady || !draftDirty.current || !draftSaver) return;
    const recordIds = new Set(proforma.days.map((day) => day.recordId));
    const scopedQuantities = Object.fromEntries(Object.entries(recordQuantities).filter(([key]) =>
      [...recordIds].some((id) => key.startsWith(`${id}::`))));
    draftSaver.schedule({
      recordQuantities: scopedQuantities,
      excludedRecordIds: excludedRecordIds.filter((id) => recordIds.has(id)),
      supplements,
    });
    draftDirty.current = false;
  }, [remoteReady, draftSaver, recordQuantities, excludedRecordIds, supplements, proforma.days]);

  const handleDownloadProformaPdf = (recordId?: string) => {
    setPdfError("");
    try {
      const generatedAt = madridToday();
      const model = buildProformaDocumentModel(
        proforma,
        config.dailyFixedRate,
        generatedAt,
        recordId,
      );
      downloadProformaPdf(
        model,
        periodType,
        proforma.periodStart,
        periodAnchor,
        recordId ? proforma.days.find((day) => day.recordId === recordId)?.workDate : undefined,
      );
    } catch (error) {
      setPdfError(error instanceof Error ? error.message : "No se pudo generar el PDF.");
    }
  };

  const handleClearPeriodDraft = () => {
    if (
      !window.confirm(
        "¿Borrar las cantidades editadas, exclusiones y suplementos de este periodo?",
      )
    ) {
      return;
    }
    const periodRecordIds = new Set(proforma.days.map((day) => day.recordId));
    updateRecordQuantities((prev) => {
      const next: Record<string, number> = {};
      for (const [key, value] of Object.entries(prev)) {
        const sepIndex = key.indexOf("::");
        const recId = sepIndex >= 0 ? key.slice(0, sepIndex) : "";
        if (!periodRecordIds.has(recId)) {
          next[key] = value;
        }
      }
      return next;
    });
    updateExcludedRecordIds((prev) =>
      prev.filter((id) => !periodRecordIds.has(id)),
    );
    updateSupplements(() => []);
  };

  const conceptNameById = useMemo(
    () => new Map(config.concepts.map((c) => [c.id, c.label])),
    [config.concepts],
  );

  const setAllDaysOpen = (open: boolean) => {
    setOpenDayRecords(Object.fromEntries(proforma.days.map((day) => [day.recordId, open])));
  };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-slate-900">
            Facturación económica
          </h1>
          <p className="mt-1 max-w-3xl text-sm leading-5 text-slate-600">
            Calcula una proforma interna a partir de los resúmenes de Actividad.
            Las cantidades editadas no modifican los resúmenes originales.
          </p>
        </div>

        <button
          type="button"
          disabled
          aria-disabled="true"
          title="Subir tarifa CSV estará disponible próximamente"
          className="inline-flex cursor-not-allowed items-center gap-2 rounded-2xl bg-gradient-to-r from-amber-400 via-orange-500 to-red-500 px-3.5 py-2 text-xs font-black uppercase text-white opacity-60 shadow-lg"
        >
          <span>Subir tarifa CSV</span>
          <span className="rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-bold tracking-wide">
            Próximamente
          </span>
        </button>
      </header>

      <section
        aria-label="Selector de periodo de proforma"
        className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-bold text-slate-700">Periodo</span>
          <div
            role="group"
            aria-label="Tipo de periodo"
            className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5"
          >
            {(
              [
                ["day", "Día"],
                ["week", "Semana"],
                ["month", "Mes"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={periodType === value}
                onClick={() => handlePeriodTypeChange(value)}
                className={`rounded-md px-3 py-1.5 text-xs font-bold transition ${
                  periodType === value
                    ? "bg-blue-700 text-white shadow-sm"
                    : "text-slate-700 hover:bg-white"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {periodType === "month" ? (
            <label className="text-sm font-bold text-slate-700">
              Mes
              <input
                type="month"
                value={periodAnchor.slice(0, 7)}
                onChange={(event) => {
                  setHasManualAnchor(true);
                  setPeriodAnchor(event.target.value);
                }}
                className="ml-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-normal text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              />
            </label>
          ) : (
            <label className="text-sm font-bold text-slate-700">
              {periodType === "week" ? "Fecha de la semana" : "Fecha"}
              <input
                type="date"
                value={periodAnchor}
                onChange={(event) => {
                  setHasManualAnchor(true);
                  setPeriodAnchor(event.target.value);
                }}
                className="ml-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-normal text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              />
            </label>
          )}
          <span className="text-xs text-slate-500">
            {proforma.periodStart && proforma.periodEnd
              ? `${proforma.periodStart} a ${proforma.periodEnd} · ${proforma.activeRecordCount} de ${proforma.recordCount} ${proforma.recordCount === 1 ? "jornada" : "jornadas"}`
              : "Selecciona un periodo"}
          </span>
        </div>
      </section>

      {syncWarning && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">No se pudo sincronizar con Supabase. Se conservan los datos locales.</p>}

      <section
        aria-label="Cálculo de proforma"
        className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900">
            Cálculo de proforma interna
          </h2>
          {(proforma.days.length > 0 || supplements.length > 0) && (
            <button
              type="button"
              onClick={handleClearPeriodDraft}
              className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50"
            >
              Borrar borrador del periodo
            </button>
          )}
          <button type="button" disabled={proforma.activeRecordCount === 0} onClick={() => handleDownloadProformaPdf()} className="rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-bold text-blue-800 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50">Descargar PDF del periodo</button>
        </div>

        {pdfError && <p role="alert" className="mt-2 text-sm text-red-700">{pdfError}</p>}

        {proforma.days.length === 0 ? (
          <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
            No hay jornadas enviadas a Facturación en este periodo.
          </p>
        ) : (
          <div className="mt-3 space-y-4">
            {proforma.days.length > 1 && <div className="flex justify-end gap-2"><button type="button" onClick={() => setAllDaysOpen(true)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100">Expandir todo</button><button type="button" onClick={() => setAllDaysOpen(false)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100">Contraer todo</button></div>}
            {proforma.days.map((day, index) => {
              const isOpen = Object.prototype.hasOwnProperty.call(openDayRecords, day.recordId) ? openDayRecords[day.recordId] : proforma.days.length === 1;
              return (
              <article
                key={day.recordId}
                className={`rounded-xl border p-3 ${
                  day.excluded
                    ? "border-amber-300 bg-amber-50/50 opacity-80"
                    : index % 2 === 0 ? "border-blue-200 bg-blue-50" : "border-slate-200 bg-white"
                }`}
              >
                <button type="button" aria-expanded={isOpen} onClick={() => setOpenDayRecords((prev) => ({ ...prev, [day.recordId]: !isOpen }))} className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2 text-left">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900">
                      Jornada del {formatBillingWorkDate(day.workDate)}
                    </h3>
                    {day.excluded && (
                      <span className="rounded-full bg-amber-200 px-2 py-0.5 text-xs font-bold text-amber-950">
                        Eliminada de la proforma
                      </span>
                    )}
                  </div>
                  <div><span className="text-sm font-bold text-slate-900">Total día: {formatEuro(day.dayTotal)}</span></div>
                </button>

                {isOpen && (
                  <>
                    {!day.excluded && (
                      <>
                    {day.lines.length === 0 && day.percentLines.length === 0 ? (
                      <p className="mt-2 text-xs text-slate-600">
                        No hay conceptos activos en la tarifa.
                      </p>
                    ) : (
                      <div className="mt-2 space-y-2">
                        {day.lines.map((line) => {
                          const bundleLabel = line.includedByBundleId
                            ? (conceptNameById.get(line.includedByBundleId) ??
                              "precio conjunto")
                            : null;
                          return (
                            <div
                              key={line.conceptId}
                              className="grid gap-2 rounded-lg border border-slate-200 bg-white p-2.5 sm:grid-cols-[minmax(0,1.5fr)_130px_120px_110px] sm:items-center"
                            >
                              <div>
                                <p className="text-sm font-semibold text-slate-900">
                                  {line.label}
                                </p>
                                <p className="text-xs text-slate-500">
                                  Actividad: {line.sourceQuantity}
                                  {bundleLabel
                                    ? ` · Incluido en «${bundleLabel}»`
                                    : ""}
                                </p>
                              </div>

                              <label className="block text-xs font-semibold text-slate-700">
                                Cantidad
                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  aria-label={`Cantidad para ${line.label} (${day.workDate})`}
                                  value={line.effectiveQuantity}
                                  onChange={(event) =>
                                    handleDayQuantityChange(
                                      day.recordId,
                                      line.conceptId,
                                      event.target.value,
                                    )
                                  }
                                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm font-normal text-slate-900"
                                />
                              </label>

                              <div className="text-xs text-slate-600">
                                <span className="block font-semibold">
                                  Tarifa
                                </span>
                                <span>
                                  {line.mode === "total"
                                    ? `${formatUnitEuro(line.unitPrice)} (total)`
                                    : formatUnitEuro(line.unitPrice)}
                                </span>
                              </div>

                              <div className="text-right text-sm font-bold text-slate-900">
                                {bundleLabel
                                  ? "Incluido"
                                  : formatEuro(line.subtotal)}
                              </div>
                            </div>
                          );
                        })}

                        {day.percentLines.map((pLine) => (
                          <div
                            key={pLine.conceptId}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5 text-sm"
                          >
                            <div>
                              <span className="font-semibold text-slate-900">
                                {pLine.label} {formatPercentValue(pLine.percent)}
                              </span>
                              <span className="ml-2 text-xs text-slate-500">
                                (sobre base {formatEuro(pLine.baseAmount)})
                              </span>
                            </div>
                            <span className="font-bold text-slate-900">
                              {formatEuro(pLine.subtotal)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    <dl className="mt-3 grid gap-2 border-t border-slate-200 pt-2 text-xs text-slate-700 sm:grid-cols-3">
                      <div>
                        <dt className="font-semibold">Subtotal conceptos</dt>
                        <dd className="font-bold text-slate-900">
                          {formatEuro(day.conceptsSubtotal)}
                        </dd>
                      </div>
                      <div>
                        <dt className="font-semibold">Ajuste mínimo diario</dt>
                        <dd className="font-bold text-slate-900">
                          {formatEuro(day.minimumAdjustment)}
                        </dd>
                      </div>
                      <div>
                        <dt className="font-semibold">Fijo diario</dt>
                        <dd className="font-bold text-slate-900">
                          {formatEuro(day.dailyFixedSubtotal)}
                        </dd>
                        <label className="block text-xs font-semibold text-slate-700">Fijo diario (días)
                          <input type="number" min="0" step="0.01" aria-label={`Fijo diario (días) (${day.workDate})`} value={recordQuantities[`${day.recordId}::${DAILY_FIXED_QUANTITY_KEY}`] ?? 1} disabled={config.dailyFixedRate === 0} onChange={(event) => updateRecordQuantities((prev) => ({ ...prev, [`${day.recordId}::${DAILY_FIXED_QUANTITY_KEY}`]: parseNonNegativeInput(event.target.value) }))} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm font-normal text-slate-900 disabled:bg-slate-100" />
                        </label>
                        {config.dailyFixedRate === 0 ? <p className="text-xs text-slate-500">No hay fijo diario configurado en la tarifa</p> : <p className="text-xs text-slate-500">Multiplica el fijo diario de la tarifa (1 = día completo, 0,5 = medio día, 0 = no se cobra)</p>}
                      </div>
                    </dl>
                      </>
                    )}
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {!day.excluded && <button type="button" onClick={() => handleDownloadProformaPdf(day.recordId)} className="rounded-lg border border-blue-300 bg-white px-2.5 py-1 text-xs font-bold text-blue-800 hover:bg-blue-50">PDF de la jornada</button>}
                      <button type="button" onClick={() => handleResetDay(day.recordId)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100">Restablecer día</button>
                      <button type="button" onClick={() => handleToggleExcludeDay(day.recordId)} className={`rounded-lg border px-2.5 py-1 text-xs font-bold ${day.excluded ? "border-blue-300 bg-white text-blue-800 hover:bg-blue-50" : "border-amber-300 bg-white text-amber-900 hover:bg-amber-50"}`}>{day.excluded ? "Volver a incluir" : "Eliminar de la proforma"}</button>
                    </div>
                  </>
                )}
              </article>
              );
            })}
          </div>
        )}

        <div className="mt-4 border-t border-slate-200 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">
              Suplementos manuales
            </h3>
            <button
              type="button"
              onClick={handleAddSupplement}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              + Añadir suplemento
            </button>
          </div>

          {supplements.length === 0 ? (
            <p className="mt-2 text-xs text-slate-500">
              Sin suplementos manuales añadidos.
            </p>
          ) : (
            <div className="mt-2 space-y-2">
              {supplements.map((supplement) => (
                <div
                  key={supplement.id}
                  className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 sm:grid-cols-[minmax(0,1.6fr)_100px_110px_auto] sm:items-end"
                >
                  <label className="block text-xs font-bold text-slate-700">
                    Descripción
                    <input
                      type="text"
                      value={supplement.description}
                      onChange={(event) =>
                        handleUpdateSupplement(supplement.id, {
                          description: event.target.value,
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900"
                    />
                  </label>
                  <label className="block text-xs font-bold text-slate-700">
                    Cantidad
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={supplement.quantity}
                      onChange={(event) =>
                        handleUpdateSupplement(supplement.id, {
                          quantity: parseNonNegativeInput(event.target.value),
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900"
                    />
                  </label>
                  <label className="block text-xs font-bold text-slate-700">
                    Precio (€)
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={supplement.unitPrice}
                      onChange={(event) =>
                        handleUpdateSupplement(supplement.id, {
                          unitPrice: parseNonNegativeInput(event.target.value),
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => handleDeleteSupplement(supplement.id)}
                    className="rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50"
                  >
                    Eliminar
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <dl className="mt-4 grid gap-3 rounded-xl border border-blue-200 bg-blue-50/70 p-4 sm:grid-cols-2 lg:grid-cols-6">
          <div>
            <dt className="text-xs font-semibold text-slate-600">Subtotal</dt>
            <dd className="mt-0.5 text-base font-bold text-slate-900">
              {formatEuro(proforma.conceptsSubtotal)}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-semibold text-slate-600">
              Ajuste por mínimo
            </dt>
            <dd className="mt-0.5 text-base font-bold text-slate-900">
              {formatEuro(proforma.minimumAdjustmentTotal)}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-semibold text-slate-600">Fijo diario</dt>
            <dd className="mt-0.5 text-base font-bold text-slate-900">
              {formatEuro(proforma.dailyFixedTotal)}
            </dd>
          </div>
          {proforma.aggregatedPercentLines.map((pLine) => (
            <div key={pLine.conceptId}>
              <dt className="text-xs font-semibold text-slate-600">
                {pLine.label} {formatPercentValue(pLine.percent)}
              </dt>
              <dd className="mt-0.5 text-base font-bold text-slate-900">
                {formatEuro(pLine.subtotal)}
              </dd>
            </div>
          ))}
          <div>
            <dt className="text-xs font-semibold text-slate-600">Suplementos</dt>
            <dd className="mt-0.5 text-base font-bold text-slate-900">
              {formatEuro(proforma.supplementsTotal)}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-bold uppercase tracking-wide text-blue-900">
              Total proforma
            </dt>
            <dd className="mt-0.5 text-xl font-black text-blue-900">
              {formatEuro(proforma.total)}
            </dd>
          </div>
        </dl>
      </section>

      <section
        aria-label="Configuración de tarifa"
        className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <button
          type="button"
          aria-expanded={isTariffOpen}
          onClick={() => setIsTariffOpen((prev) => !prev)}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <span className="text-base font-bold text-slate-900">
            Tarifa y conceptos
          </span>
          <span className="text-xs font-bold text-blue-700">
            {isTariffOpen ? "Ocultar" : "Configurar"}
          </span>
        </button>

        {isTariffOpen && (
          <div className="mt-4 space-y-3 border-t border-slate-200 pt-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <button
                type="button"
                aria-expanded={isDailyFixedOpen}
                onClick={() => setIsDailyFixedOpen((prev) => !prev)}
                className="flex w-full items-center justify-between text-left text-sm font-bold text-slate-900"
              >
                <span>Fijo diario</span>
                <span className="text-xs text-slate-600">
                  {formatEuro(config.dailyFixedRate)} ·{" "}
                  {isDailyFixedOpen ? "Ocultar" : "Editar"}
                </span>
              </button>
              {isDailyFixedOpen && (
                <div className="mt-3">
                  <label className="block text-xs font-bold text-slate-700">
                    Fijo diario (€)
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={config.dailyFixedRate}
                      onChange={(event) =>
                        updateConfig((prev) => ({
                          ...prev,
                          dailyFixedRate: parseNonNegativeInput(
                            event.target.value,
                          ),
                        }))
                      }
                      className="mt-1 w-full max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                    />
                  </label>
                </div>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <button
                type="button"
                aria-expanded={isMinimumOpen}
                onClick={() => setIsMinimumOpen((prev) => !prev)}
                className="flex w-full items-center justify-between text-left text-sm font-bold text-slate-900"
              >
                <span>Mínimo por servicio</span>
                <span className="text-xs text-slate-600">
                  {formatEuro(config.minimumPerService)} ·{" "}
                  {isMinimumOpen ? "Ocultar" : "Editar"}
                </span>
              </button>
              {isMinimumOpen && (
                <div className="mt-3">
                  <label className="block text-xs font-bold text-slate-700">
                    Mínimo por servicio (por día) (€)
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={config.minimumPerService}
                      onChange={(event) =>
                        updateConfig((prev) => ({
                          ...prev,
                          minimumPerService: parseNonNegativeInput(
                            event.target.value,
                          ),
                        }))
                      }
                      className="mt-1 w-full max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                    />
                  </label>
                </div>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  aria-expanded={isConceptsOpen}
                  onClick={() => setIsConceptsOpen((prev) => !prev)}
                  className="flex flex-1 items-center justify-between text-left text-sm font-bold text-slate-900"
                >
                  <span>Conceptos ({config.concepts.length})</span>
                  <span className="text-xs text-slate-600">
                    {isConceptsOpen ? "Ocultar" : "Editar"}
                  </span>
                </button>
                {isConceptsOpen && (
                  <button
                    type="button"
                    onClick={handleAddConcept}
                    className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-800 hover:bg-blue-100"
                  >
                    + Añadir concepto
                  </button>
                )}
              </div>

              {isConceptsOpen && (
                <div className="mt-3 space-y-2.5">
                  {config.concepts.map((concept) => {
                    const otherConcepts = config.concepts.filter(
                      (other) =>
                        other.id !== concept.id && other.mode !== "percent",
                    );
                    const displayMode =
                      concept.mode === "weight_tiers" ? "unit" : concept.mode;

                    return (
                      <div
                        key={concept.id}
                        className="rounded-lg border border-slate-200 bg-white p-3"
                      >
                        <div className="grid gap-2 md:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)_120px_auto] md:items-end">
                          <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 md:pb-2">
                            <input
                              type="checkbox"
                              checked={concept.enabled}
                              onChange={(event) =>
                                handleUpdateConcept(concept.id, {
                                  enabled: event.target.checked,
                                })
                              }
                              aria-label={`Activar concepto ${concept.label}`}
                            />
                            Activo
                          </label>

                          <label className="block text-xs font-bold text-slate-700">
                            Concepto
                            <input
                              type="text"
                              value={concept.label}
                              onChange={(event) =>
                                handleUpdateConcept(concept.id, {
                                  label: event.target.value,
                                })
                              }
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900"
                            />
                          </label>

                          <label className="block text-xs font-bold text-slate-700">
                            Modo
                            <select
                              value={displayMode}
                              onChange={(event) =>
                                handleUpdateConcept(concept.id, {
                                  mode: event.target.value as Exclude<
                                    PricingMode,
                                    "weight_tiers"
                                  >,
                                })
                              }
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900"
                            >
                              {MODE_OPTIONS.map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                          </label>

                          {displayMode === "percent" ? (
                            <label className="block text-xs font-bold text-slate-700">
                              Porcentaje (%)
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={concept.percent ?? 0}
                                onChange={(event) =>
                                  handleUpdateConcept(concept.id, {
                                    percent: parseNonNegativeInput(
                                      event.target.value,
                                    ),
                                  })
                                }
                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900"
                              />
                            </label>
                          ) : (
                            <>
                              <label className="block text-xs font-bold text-slate-700">
                                Origen de cantidad
                                <select
                                  value={concept.metric}
                                  onChange={(event) =>
                                    handleUpdateConcept(concept.id, {
                                      metric: event.target
                                        .value as ActivityMetricKey,
                                    })
                                  }
                                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900"
                                >
                                  {METRIC_OPTIONS.map((option) => (
                                    <option
                                      key={option.value}
                                      value={option.value}
                                    >
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                              </label>

                              <label className="block text-xs font-bold text-slate-700">
                                Precio (€)
                                <input
                                  type="number"
                                  min="0"
                                  step="0.00001"
                                  value={concept.unitPrice}
                                  onChange={(event) =>
                                    handleUpdateConcept(concept.id, {
                                      unitPrice: parseNonNegativeInput(
                                        event.target.value,
                                      ),
                                    })
                                  }
                                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900"
                                />
                              </label>
                            </>
                          )}

                          <button
                            type="button"
                            onClick={() => handleDeleteConcept(concept)}
                            className="rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50"
                          >
                            Eliminar
                          </button>
                        </div>

                        {displayMode === "bundle" && (
                          <fieldset className="mt-2.5 rounded-md border border-slate-200 bg-slate-50 p-2.5">
                            <legend className="px-1 text-xs font-bold text-slate-700">
                              Conceptos incluidos en este precio conjunto
                            </legend>
                            {otherConcepts.length === 0 ? (
                              <p className="text-xs text-slate-500">
                                Añade otros conceptos para poder incluirlos
                                aquí.
                              </p>
                            ) : (
                              <div className="flex flex-wrap gap-3">
                                {otherConcepts.map((other) => {
                                  const checked = (
                                    concept.includedConceptIds ?? []
                                  ).includes(other.id);
                                  return (
                                    <label
                                      key={other.id}
                                      className="inline-flex items-center gap-1.5 text-xs text-slate-700"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() =>
                                          handleToggleBundleInclusion(
                                            concept.id,
                                            other.id,
                                          )
                                        }
                                      />
                                      {other.label || "Sin nombre"}
                                    </label>
                                  );
                                })}
                              </div>
                            )}
                          </fieldset>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};

export default BillingPricingSection;
