import React, { useEffect, useMemo, useState } from "react";
import { formatBillingWorkDate } from "./billingActivity.js";
import {
  buildProformaFromRecords,
  type ActivityMetricKey,
  type PricingConcept,
  type PricingConfig,
  type PricingMode,
  type PricingPeriodType,
  type ProformaOverrides,
  type ProformaSupplement,
} from "./billingPricing";
import {
  loadPricingConfig,
  loadProformaOverrides,
  savePricingConfig,
  saveProformaOverrides,
} from "./billingPricingStorage";
import type { BillingRecord } from "./billingSupabaseService";

interface Props {
  userId?: string;
  records: readonly BillingRecord[];
}

const METRIC_OPTIONS: ReadonlyArray<{ value: ActivityMetricKey; label: string }> = [
  { value: "deliveriesCompleted", label: "Entregas realizadas" },
  { value: "deliveriesPlanned", label: "Entregas planificadas" },
  { value: "pickupsCompleted", label: "Recogidas realizadas" },
  { value: "pickupsPlanned", label: "Recogidas planificadas" },
  { value: "totalStops", label: "Paradas totales" },
  { value: "completedStops", label: "Paradas completadas" },
  { value: "kilometers", label: "Kilómetros recorridos" },
  { value: "deliveriesWeightKg", label: "Peso entregas realizadas (kg)" },
  { value: "pickupsWeightKg", label: "Peso recogidas realizadas (kg)" },
  { value: "totalWeightKg", label: "Peso total realizado (kg)" },
  { value: "manual_nota", label: "Nota (cantidad manual)" },
  { value: "manual_expedicion", label: "Expedición (cantidad manual)" },
  { value: "manual", label: "Otro concepto manual" },
];

const MODE_OPTIONS: ReadonlyArray<{
  value: Exclude<PricingMode, "weight_tiers">;
  label: string;
}> = [
  { value: "unit", label: "Por unidad" },
  { value: "bundle", label: "Precio conjunto" },
  { value: "total", label: "Importe total" },
];

const euroFormatter = new Intl.NumberFormat("es-ES", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const formatEuro = (value: number): string => euroFormatter.format(value);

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

const BillingPricingSection: React.FC<Props> = ({ userId, records }) => {
  const [periodType, setPeriodType] = useState<PricingPeriodType>("day");
  const [periodAnchor, setPeriodAnchor] = useState<string>(
    () => records[0]?.work_date ?? madridToday(),
  );
  const [hasManualAnchor, setHasManualAnchor] = useState(false);

  const [config, setConfig] = useState<PricingConfig>(() =>
    loadPricingConfig(userId),
  );
  const [overrides, setOverrides] = useState<ProformaOverrides>(() =>
    loadProformaOverrides(userId, "day", records[0]?.work_date ?? madridToday()),
  );

  useEffect(() => {
    setConfig(loadPricingConfig(userId));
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
    setOverrides(loadProformaOverrides(userId, periodType, periodAnchor));
  }, [userId, periodType, periodAnchor]);

  const updateConfig = (updater: (prev: PricingConfig) => PricingConfig) => {
    setConfig((prev) => {
      const next = updater(prev);
      savePricingConfig(userId, next);
      return next;
    });
  };

  const updateOverrides = (
    updater: (prev: ProformaOverrides) => ProformaOverrides,
  ) => {
    setOverrides((prev) => {
      const next = updater(prev);
      saveProformaOverrides(userId, periodType, periodAnchor, next);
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

  const handleDeleteConcept = (conceptId: string) => {
    updateConfig((prev) => ({
      ...prev,
      concepts: prev.concepts
        .filter((concept) => concept.id !== conceptId)
        .map((concept) =>
          concept.includedConceptIds
            ? {
                ...concept,
                includedConceptIds: concept.includedConceptIds.filter(
                  (id) => id !== conceptId,
                ),
              }
            : concept,
        ),
    }));
  };

  const handleDayQuantityChange = (
    recordId: string,
    conceptId: string,
    rawValue: string,
  ) => {
    const qty = parseNonNegativeInput(rawValue);
    updateOverrides((prev) => ({
      ...prev,
      conceptQuantities: {
        ...(prev.conceptQuantities ?? {}),
        [`${recordId}::${conceptId}`]: qty,
      },
    }));
  };

  const handleResetFromActivity = () => {
    updateOverrides((prev) => ({
      ...prev,
      conceptQuantities: {},
      dailyFixedQuantity: undefined,
    }));
  };

  const handleAddSupplement = () => {
    const nextSupplement: ProformaSupplement = {
      id: makeId("sup"),
      description: "",
      quantity: 1,
      unitPrice: 0,
    };
    updateOverrides((prev) => ({
      ...prev,
      supplements: [...(prev.supplements ?? []), nextSupplement],
    }));
  };

  const handleUpdateSupplement = (
    supplementId: string,
    patch: Partial<ProformaSupplement>,
  ) => {
    updateOverrides((prev) => ({
      ...prev,
      supplements: (prev.supplements ?? []).map((item) =>
        item.id === supplementId ? { ...item, ...patch } : item,
      ),
    }));
  };

  const handleDeleteSupplement = (supplementId: string) => {
    updateOverrides((prev) => ({
      ...prev,
      supplements: (prev.supplements ?? []).filter(
        (item) => item.id !== supplementId,
      ),
    }));
  };

  const proforma = useMemo(
    () =>
      buildProformaFromRecords(records, config, {
        periodType,
        periodAnchor,
        overrides,
      }),
    [records, config, periodType, periodAnchor, overrides],
  );

  const conceptNameById = useMemo(
    () => new Map(config.concepts.map((c) => [c.id, c.label])),
    [config.concepts],
  );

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
              ? `${proforma.periodStart} a ${proforma.periodEnd} · ${proforma.recordCount} ${proforma.recordCount === 1 ? "jornada" : "jornadas"}`
              : "Selecciona un periodo"}
          </span>
        </div>
      </section>

      <section
        aria-label="Configuración de tarifa"
        className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900">
            Tarifa y conceptos
          </h2>
          <button
            type="button"
            onClick={handleAddConcept}
            className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-800 hover:bg-blue-100"
          >
            + Añadir concepto
          </button>
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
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
                  dailyFixedRate: parseNonNegativeInput(event.target.value),
                }))
              }
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            />
          </label>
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
                  minimumPerService: parseNonNegativeInput(event.target.value),
                }))
              }
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            />
          </label>
        </div>

        <div className="mt-4 space-y-2.5">
          {config.concepts.map((concept) => {
            const otherConcepts = config.concepts.filter(
              (other) => other.id !== concept.id,
            );
            const displayMode =
              concept.mode === "weight_tiers" ? "unit" : concept.mode;

            return (
              <div
                key={concept.id}
                className="rounded-lg border border-slate-200 bg-slate-50 p-3"
              >
                <div className="grid gap-2 md:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)_110px_auto] md:items-end">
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

                  <label className="block text-xs font-bold text-slate-700">
                    Origen de cantidad
                    <select
                      value={concept.metric}
                      onChange={(event) =>
                        handleUpdateConcept(concept.id, {
                          metric: event.target.value as ActivityMetricKey,
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900"
                    >
                      {METRIC_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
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
                      step="0.01"
                      value={concept.unitPrice}
                      onChange={(event) =>
                        handleUpdateConcept(concept.id, {
                          unitPrice: parseNonNegativeInput(event.target.value),
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-900"
                    />
                  </label>

                  <button
                    type="button"
                    onClick={() => handleDeleteConcept(concept.id)}
                    className="rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50"
                  >
                    Eliminar
                  </button>
                </div>

                {displayMode === "bundle" && (
                  <fieldset className="mt-2.5 rounded-md border border-slate-200 bg-white p-2.5">
                    <legend className="px-1 text-xs font-bold text-slate-700">
                      Conceptos incluidos en este precio conjunto
                    </legend>
                    {otherConcepts.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Añade otros conceptos para poder incluirlos aquí.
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
      </section>

      <section
        aria-label="Cálculo de proforma"
        className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900">
            Cálculo de proforma interna
          </h2>
          {proforma.days.length > 0 && (
            <button
              type="button"
              onClick={handleResetFromActivity}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              Restablecer desde Actividad
            </button>
          )}
        </div>

        {proforma.days.length === 0 ? (
          <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
            No hay jornadas enviadas a Facturación en este periodo.
          </p>
        ) : (
          <div className="mt-3 space-y-4">
            {proforma.days.map((day) => (
              <article
                key={day.recordId}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
                  <h3 className="text-sm font-bold text-slate-900">
                    Jornada del {formatBillingWorkDate(day.workDate)}
                  </h3>
                  <span className="text-sm font-bold text-slate-900">
                    Total día: {formatEuro(day.dayTotal)}
                  </span>
                </div>

                {day.lines.length === 0 ? (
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
                          className="grid gap-2 rounded-lg border border-slate-200 bg-white p-2.5 sm:grid-cols-[minmax(0,1.5fr)_130px_110px_110px] sm:items-center"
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
                            <span className="block font-semibold">Tarifa</span>
                            <span>
                              {line.mode === "total"
                                ? `${formatEuro(line.unitPrice)} (total)`
                                : formatEuro(line.unitPrice)}
                            </span>
                          </div>

                          <div className="text-right text-sm font-bold text-slate-900">
                            {bundleLabel ? "Incluido" : formatEuro(line.subtotal)}
                          </div>
                        </div>
                      );
                    })}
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
                  </div>
                </dl>
              </article>
            ))}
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

          {(overrides.supplements ?? []).length === 0 ? (
            <p className="mt-2 text-xs text-slate-500">
              Sin suplementos manuales añadidos.
            </p>
          ) : (
            <div className="mt-2 space-y-2">
              {(overrides.supplements ?? []).map((supplement) => (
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

        <dl className="mt-4 grid gap-3 rounded-xl border border-blue-200 bg-blue-50/70 p-4 sm:grid-cols-2 lg:grid-cols-5">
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
    </div>
  );
};

export default BillingPricingSection;
