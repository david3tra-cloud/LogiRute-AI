import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useCallback,
} from "react";
import type { AppModal, DeCASubView } from "./navigationHistory";
import DeCAListCard from "./DeCAListCard";
import QRCode from "qrcode";
import { supabase } from "./lib/supabase";
import {
  deleteUserEmpresaHabitual,
  getEmpresaRowByIdForUser,
  insertUserEmpresaHabitual,
  listUserEmpresasHabituales,
  loadUserEmpresaHabitualForDeCA,
  mapSupabaseEmpresaHabitualToLocal,
  payloadMatchesEmpresaRow,
  updateUserEmpresaHabitual,
} from "./empresasHabitualesSupabaseService";
import {
  ArrowLeft,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";
import {
  AddDeCAToRoutesResult,
  DeCA,
  EmpresaHabitual,
  MatriculaHabitual,
  TransportistaHabitual,
} from "./types";
import DestinatariosManager from "./DestinatariosManager";
import TransportistasManager from "./TransportistasManager";
import {
  loadUserTransportistasWithTombstones,
  mapSupabaseTransportistaHabitualToLocal,
  migrateUserTransportistasHabituales,
  syncUserTransportistasHabituales,
} from "./transportistasHabitualesSupabaseService";
import {
  createRecipientId,
  empresaPayloadsEqual,
  empresaPayloadFrom,
  isUuid,
  loadEmpresaIdMap,
  loadEmpresaPendingOpsForUser,
  loadEmpresas,
  loadEmpresaSyncedIds,
  mergeEmpresaState,
  nextEmpresaSyncedIds,
  normalizeRecipientText,
  recipientDuplicateKey,
  saveEmpresas,
  saveEmpresaIdMap,
  saveEmpresaPendingOpsForUser,
  saveEmpresaSyncedIds,
  type EmpresaPendingDeleteOp,
  type EmpresaPendingOp,
  type EmpresaPendingWriteOp,
  type EmpresaPayload,
  userStorageKey,
} from "./destinatariosService";
import {
  decaTemplateCsv,
  previewDecasCsv,
  type DecaCsvPreview,
} from "./decaCsvService";
import {
  resolveDeCACsvIdentityGroups,
  resolveDeCACsvRows,
} from "./decaCsvIdentity";
import {
  editTransportistaIdentityFields,
  findTransportistaProfileForFields,
  selectTransportistaFields,
  transportistaFieldsFromDeCA,
  transportistaUpdateFields,
} from "./decaTransportistaIdentity";
import { mergeTransportistaCatalog } from "./decaTransportistaCatalog";
import {
  getImageDimensions,
  recognizeDachserRegions,
  type DachserRegionTexts,
  type DachserTemplateSignals,
  DACHSER_SIGNAL_LABELS,
  detectDachserTemplateSignals,
} from "./decaOcr";
import { generateDeCAPdf, generateOfficialDeCAPdf } from "./decaPdfService";
import {
  DriveServiceError,
  isGoogleDriveConfigured,
  loadGoogleIdentityServices,
  requestDriveAccessToken,
  uploadDeCAPdf,
} from "./googleDriveService";
import {
  getCurrentUserId,
  calculateBlobSha256,
  deleteUserDeca,
  finalizeUserDecaEmission,
  getOfficialDeCAPdfLocation,
  getUserDecaById,
  insertUserDeca,
  listUserDecas,
  mapSupabaseDecaToLocal,
  recordUserDecaEmissionFailure,
  reserveUserDecaEmission,
  uploadOfficialDeCAPdf,
  updateUserDeca,
  type DecaRow,
  type DecaUpdate,
} from "./decaSupabaseService";
import {
  retryPendingDecaDeletes,
  deleteDecaDocument,
  processCompletedInFlightInsert,
  type DecaDeletionDeps,
} from "./decaDeletionService";
import {
  EmissionReservationGate,
  prepareAndReserveDeCA,
} from "./decaEmissionPreparation";
import { validateDeCAForEmission } from "./decaEmissionValidation";
import {
  DeCAEmissionBatchGate,
  runDeCAEmissionBatch,
  selectDeCADrafts,
  type DeCAEmissionOutcome,
} from "./decaEmissionBatch";
import {
  DeCABulkRouteAddGate,
  getDeCAIdsToRetry,
  runDeCABulkAddToRoutes,
  selectEligibleDeCAsForRoutes,
  type DeCABulkRouteAddItemResult,
  type DeCABulkRouteAddSummary,
} from "./decaBulkAddToRoutes";
import { emitDeCA } from "./decaEmissionWorkflow";

const STORAGE_KEY = "transport_app_decas";

const isValidHttpsPdfUrl = (
  value: string | null | undefined,
): value is string => {
  if (!value) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

const OfficialPdfQr = ({ url }: { url: string }) => {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [generationFailed, setGenerationFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setQrDataUrl(null);
    setGenerationFailed(false);

    QRCode.toDataURL(url, {
      width: 200,
      margin: 2,
      errorCorrectionLevel: "M",
    }).then(
      (dataUrl) => {
        if (!cancelled) setQrDataUrl(dataUrl);
      },
      () => {
        if (!cancelled) setGenerationFailed(true);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [url]);

  return (
    <aside className="min-w-0 rounded-lg border border-slate-200 bg-white p-3 text-center shadow-sm">
      <p className="mb-2 text-xs font-bold text-slate-800">
        QR del PDF oficial
      </p>
      {qrDataUrl ? (
        <img
          src={qrDataUrl}
          alt="QR para abrir el PDF oficial del DeCA"
          className="mx-auto h-auto w-full max-w-[200px]"
        />
      ) : generationFailed ? (
        <p className="py-4 text-xs text-slate-500">No se pudo generar el QR.</p>
      ) : (
        <p className="py-4 text-xs text-slate-500">Generando QR…</p>
      )}
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="mt-2 inline-block text-sm font-semibold text-blue-700 underline hover:text-blue-900"
      >
        Abrir PDF oficial
      </a>
    </aside>
  );
};

type DocumentAction =
  | "idle"
  | "generating"
  | "connecting"
  | "uploading"
  | "success"
  | "error";
type EmissionAction =
  | "idle"
  | "reserving"
  | "finalizing"
  | "success"
  | "error";

type DeCAForm = Pick<
  DeCA,
  | "fecha"
  | "cargador"
  | "cargadorId"
  | "cargadorNif"
  | "destinatario"
  | "destinatarioNif"
  | "destinatarioCodigoPostal"
  | "destinatarioPais"
  | "destinatarioTelefono"
  | "tipoParada"
  | "direccionDestino"
  | "ciudadDestino"
  | "numeroBultos"
  | "pesoKg"
  | "mercancia"
  | "referenciaAlbaran"
  | "matriculaVehiculo"
  | "notas"
  | "transportista"
  | "transportistaId"
  | "transportistaNif"
  | "transportistaDireccion"
  | "transportistaCiudad"
  | "transportistaCodigoPostal"
  | "transportistaProvincia"
  | "transportistaPais"
  | "transportistaTelefono"
  | "transportistaEmail"
  | "transportistaNotas"
> &
  Pick<DeCA, "fotoAlbaran" | "nombreFotoAlbaran">;

type BulkDeCACommon = Pick<
  DeCA,
  | "fecha"
  | "cargador"
  | "cargadorId"
  | "cargadorNif"
  | "matriculaVehiculo"
  | "transportista"
  | "transportistaId"
  | "transportistaNif"
  | "transportistaDireccion"
  | "transportistaCiudad"
  | "transportistaCodigoPostal"
  | "transportistaProvincia"
  | "transportistaPais"
  | "transportistaTelefono"
  | "transportistaEmail"
  | "transportistaNotas"
>;
type TransportistaCatalogState = {
  ownerId: string | null;
  initialized: boolean;
  items: TransportistaHabitual[];
};
type BulkDeCALine = {
  id: string;
  destinatario: string;
  destinatarioNif: string;
  destinatarioCodigoPostal: string;
  destinatarioPais: string;
  destinatarioTelefono: string;
  tipoParada: string;
  direccionDestino: string;
  ciudadDestino: string;
  mercancia: string;
  numeroBultos: string;
  pesoKg: string;
};
type BulkDeCALineResult = {
  saved: boolean;
  error?: string;
};

type SectionView = "list" | "form" | "detail" | "companies" | "carriers";
type OCRWorker = {
  recognize: (image: string) => Promise<{ data: { text: string } }>;
  terminate: () => Promise<unknown>;
};

type SuggestibleField =
  | "fecha"
  | "destinatario"
  | "direccionDestino"
  | "ciudadDestino"
  | "numeroBultos"
  | "pesoKg"
  | "referenciaAlbaran";

type AppliedSuggestions = {
  previous: Partial<Record<SuggestibleField, string>>;
  applied: Partial<Record<SuggestibleField, string>>;
};
type SuggestionResult = {
  field: SuggestibleField;
  value: string;
  status: "applied" | "manual" | "existing" | "undone";
};

const SUGGESTIBLE_FIELD_LABELS: Record<SuggestibleField, string> = {
  fecha: "Fecha",
  destinatario: "Destinatario o empresa",
  direccionDestino: "Dirección de destino",
  ciudadDestino: "Ciudad de destino",
  numeroBultos: "Número de bultos",
  pesoKg: "Peso (kg)",
  referenciaAlbaran: "Referencia de albarán",
};

type OCRLine = { original: string; normalized: string; offsets: number[] };
type OCRLabel = { index: number; end: number };

const normalizeOCRLine = (original: string): OCRLine => {
  let normalized = "";
  const offsets: number[] = [];
  let pendingSpace = false;
  let spaceOffset = 0;

  for (let index = 0; index < original.length; index += 1) {
    const character = original[index];
    if (/\s/.test(character)) {
      if (normalized && !pendingSpace) {
        pendingSpace = true;
        spaceOffset = index;
      }
      continue;
    }

    if (pendingSpace) {
      normalized += " ";
      offsets.push(spaceOffset);
      pendingSpace = false;
    }
    const clean = character
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase();
    normalized += clean;
    for (let charIndex = 0; charIndex < clean.length; charIndex += 1) {
      offsets.push(index);
    }
  }
  return { original, normalized, offsets };
};

const cleanOCRLines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => normalizeOCRLine(line.trim()))
    .filter((line) => line.normalized.length >= 3);

const LABEL_ALIASES: Record<string, string[]> = {
  date: ["FECHA"],
  sender: ["REMITENTE", "EXPEDIDOR", "ORIGEN"],
  recipient: ["DESTINATARIO", "CONSIGNATARIO", "CLIENTE", "ENTREGA"],
  address: ["DIRECCION"],
  city: ["POBLACION", "CIUDAD"],
  weight: ["PESO", "PESC", "PFSO"],
  packages: ["BULTOS", "BULIOS", "PALETS", "PALET", "UNIDADES"],
  reference: ["ALBARAN", "REFERENCIA", "REF", "RFF", "REE", "PEDIDO"],
  goods: ["MERCANCIA", "DESCRIPCION", "CONCEPTO", "DETALLE", "ARTICULO"],
};

const levenshteinAtMostOne = (left: string, right: string) => {
  if (Math.abs(left.length - right.length) > 1) return false;
  let leftIndex = 0;
  let rightIndex = 0;
  let differences = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    if (left[leftIndex] === right[rightIndex]) {
      leftIndex += 1;
      rightIndex += 1;
      continue;
    }
    differences += 1;
    if (differences > 1) return false;
    if (left.length > right.length) leftIndex += 1;
    else if (right.length > left.length) rightIndex += 1;
    else {
      leftIndex += 1;
      rightIndex += 1;
    }
  }
  return (
    differences +
      Number(leftIndex < left.length || rightIndex < right.length) <=
    1
  );
};

const findLabel = (line: OCRLine, aliases: string[]): OCRLabel | undefined => {
  const tokens = [...line.normalized.matchAll(/[A-Z0-9]+/g)];
  for (const token of tokens) {
    const value = token[0];
    const alias = aliases.find(
      (candidate) =>
        value === candidate ||
        (candidate.length >= 5 && levenshteinAtMostOne(value, candidate)),
    );
    if (alias)
      return {
        index: token.index ?? 0,
        end: (token.index ?? 0) + value.length,
      };
  }
  return undefined;
};

const valueAfterLabel = (line: OCRLine, label: OCRLabel) => {
  const originalStart = line.offsets[label.end] ?? line.original.length;
  return line.original
    .slice(originalStart)
    .replace(/^[\s:;#№º°.-]+/, "")
    .trim();
};

const uniqueValue = (values: string[]) => {
  const distinct = [
    ...new Set(values.map((value) => value.trim()).filter(Boolean)),
  ];
  return distinct.length === 1 ? distinct[0] : undefined;
};

const isAdministrativeLine = (line: OCRLine) =>
  /\b(?:TOTAL FACTURA|RECIBIDO|FIRMA|IVA|PORTES|NIF|CIF|TELEFONO|TELEF|FAX)\b/.test(
    line.normalized,
  ) ||
  /^\d{5}$/.test(line.normalized) ||
  /^(?:ES)?[A-Z]?\d{7,8}[A-Z]?$/.test(line.normalized) ||
  /^(?:\+?\d[\d\s()./-]{7,})$/.test(line.normalized);

const normalizeCandidates = (values: string[]) => uniqueValue(values);

const isSenderMarker = (line: OCRLine) =>
  Boolean(findLabel(line, LABEL_ALIASES.sender)) ||
  (/\bPLAZA\b/.test(line.normalized) && /\bORIGEN\b/.test(line.normalized));

const isRecipientMarker = (line: OCRLine) =>
  Boolean(findLabel(line, LABEL_ALIASES.recipient));

const isGoodsMarker = (line: OCRLine) =>
  Boolean(findLabel(line, LABEL_ALIASES.goods));

const isRecipientBlockBoundary = (line: OCRLine) =>
  isSenderMarker(line) ||
  isRecipientMarker(line) ||
  isGoodsMarker(line) ||
  /\b(?:OBSERVACIONES|FIRMA|RECIBIDO|TOTAL|IVA|PORTES)\b/.test(
    line.normalized,
  ) ||
  Boolean(findLabel(line, LABEL_ALIASES.reference)) ||
  Boolean(findLabel(line, LABEL_ALIASES.weight)) ||
  Boolean(findLabel(line, LABEL_ALIASES.packages));

const isPostalOrContactLine = (line: OCRLine) =>
  /\b\d{5}\b/.test(line.normalized) ||
  isAdministrativeLine(line) ||
  /\b(?:NIF|CIF|TEL|TELEFONO|FAX)\b/.test(line.normalized);

const isAddressLine = (line: OCRLine) =>
  /(?:\bCALLE\b|\bC\/|\bAVENIDA\b|\bAVDA\b|\bAV\b|\bPLAZA\b|\bPOLIGONO\b|\bPOL\.|\bCAMINO\b|\bCARRETERA\b|\bKM\b)/.test(
    line.normalized,
  ) || /\b\d{5}\b/.test(line.normalized);

const isDisallowedGoodsLine = (line: OCRLine) =>
  isAdministrativeLine(line) ||
  isAddressLine(line) ||
  /\b(?:CP|CANTIDAD|UNIDADES|PORTES|IMPORTE|TOTAL|IVA|PRECIO|FIRMA|OBSERVACIONES|REMITENTE|DESTINATARIO)\b/.test(
    line.normalized,
  ) ||
  /^\d+(?:[.,]\d+)?\s*(?:€|EUR)?$/.test(line.normalized);

const extractSuggestions = (
  text: string,
): Partial<Record<SuggestibleField, string>> => {
  const originalLines = cleanOCRLines(text);
  const normalizedText = originalLines
    .map((line) => line.normalized)
    .join("\n");
  const suggestions: Partial<Record<SuggestibleField, string>> = {};
  const dateValues: string[] = [];
  for (const match of normalizedText.matchAll(
    /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/g,
  )) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    ) {
      dateValues.push(
        `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      );
    }
  }
  const fecha = uniqueValue(dateValues);
  if (fecha) suggestions.fecha = fecha;

  const referenceCandidates = originalLines.flatMap((line, index) => {
    const label = findLabel(line, LABEL_ALIASES.reference);
    if (!label) return [];
    const cleanReferencePrefix = (value: string) =>
      value
        .replace(/^\s*(?:N[º°O.]?|NUM(?:ERO)?)\s*/i, "")
        .replace(/^\s*(?:ENV[IÍ]O|ALBAR[AÁ]N)\b\s*/i, "");
    const tail = cleanReferencePrefix(valueAfterLabel(line, label));
    const next = originalLines[index + 1];
    const rawValue =
      tail ||
      (next && !isAdministrativeLine(next)
        ? cleanReferencePrefix(next.original)
        : "");
    if (!rawValue) return [];
    const candidates = [...rawValue.matchAll(/[A-Z0-9]+(?:[/-][A-Z0-9]+)*/gi)]
      .map((match) => match[0])
      .filter(
        (value) =>
          value.length >= 2 && value.length <= 24 && !/^\d{10,}$/.test(value),
      );
    if (candidates.length === 1) return candidates;
    const shortCandidates = candidates.filter((value) => value.length <= 12);
    return shortCandidates.length === 1 ? shortCandidates : [];
  });
  const reference = normalizeCandidates(referenceCandidates);
  if (reference) suggestions.referenciaAlbaran = reference;

  const flattenedText = originalLines.map((line) => line.normalized).join(" ");
  const weightValues = [
    ...flattenedText.matchAll(
      /(?:^|[^\d.])((?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?)\s*KGS?\b/g,
    ),
  ].map((match) => match[1].replace(/\s+/g, ""));
  const packageValues = [
    ...flattenedText.matchAll(/\b(\d+)\s*(BULTOS?|BULIOS|PALETS?|UNIDADES)\b/g),
  ].map((match) => match[1]);
  const weight = uniqueValue(weightValues);
  const packages = uniqueValue(packageValues);
  if (weight) suggestions.pesoKg = weight;
  if (packages) suggestions.numeroBultos = packages;

  const recipientIndices = originalLines
    .map((line, index) => (isRecipientMarker(line) ? index : -1))
    .filter((index) => index >= 0);
  const recipientCandidates: string[] = [];
  const addressCandidates: string[] = [];
  const cityCandidates: string[] = [];
  const addressPattern =
    /(?:\bCALLE\b|\bC\/|\bAV\b|\bAVDA\b|\bAVENIDA\b|\bPLAZA\b|\bPOLIGONO\b|\bPOL\.|\bCAMINO\b|\bCARRETERA\b|\bKM\b)/;
  const scoreRecipient = (value: string) => {
    const normalized = normalizeOCRLine(value).normalized;
    if (addressPattern.test(normalized) || /\d{5}/.test(normalized))
      return -100;
    const words = normalized.match(/[A-Z]{2,}/g) ?? [];
    if (!words.length) return -100;
    const companyTerms =
      /\b(?:SL|SA|SLL|SCA|CB|COOP|COOPERATIVA|SOCIEDAD|TRANSPORTES|DISTRIBUCIONES|COMERCIAL)\b/;
    const digits = (normalized.match(/\d/g) ?? []).length;
    return (
      Math.min(words.join(" ").length, 45) +
      (companyTerms.test(normalized) ? 25 : 0) -
      digits * 4
    );
  };

  for (const start of recipientIndices) {
    let end = start + 1;
    while (
      end < originalLines.length &&
      !isRecipientBlockBoundary(originalLines[end])
    ) {
      end += 1;
    }
    const block = originalLines.slice(start, end);
    const recipientLabel = findLabel(block[0], LABEL_ALIASES.recipient);
    if (!recipientLabel) continue;

    const nameCandidates: string[] = [];
    const inlineName = valueAfterLabel(block[0], recipientLabel);
    if (inlineName) nameCandidates.push(inlineName);
    let destinationDetailsStarted = false;

    for (let index = 1; index < block.length; index += 1) {
      const line = block[index];
      if (isRecipientBlockBoundary(line)) break;
      if (isPostalOrContactLine(line)) {
        destinationDetailsStarted = true;
        if (/\b\d{5}\b/.test(line.normalized)) {
          const cityInPostalLine = line.original
            .replace(/\b\d{5}\b/g, " ")
            .replace(/[,:;.-]+/g, " ")
            .trim();
          if (cityInPostalLine && /[A-ZÁÉÍÓÚÜÑ]{3}/i.test(cityInPostalLine)) {
            cityCandidates.push(cityInPostalLine);
          } else {
            const nextLine = block[index + 1];
            if (
              nextLine &&
              !isRecipientBlockBoundary(nextLine) &&
              !isPostalOrContactLine(nextLine) &&
              !isAddressLine(nextLine)
            ) {
              cityCandidates.push(nextLine.original);
            }
          }
        }
        continue;
      }

      const addressLabel = findLabel(line, LABEL_ALIASES.address);
      const addressValue = addressLabel
        ? valueAfterLabel(line, addressLabel)
        : "";
      if (addressValue && isAddressLine(normalizeOCRLine(addressValue))) {
        destinationDetailsStarted = true;
        addressCandidates.push(addressValue);
        continue;
      }
      if (addressPattern.test(line.normalized)) {
        destinationDetailsStarted = true;
        addressCandidates.push(line.original);
        continue;
      }

      const cityLabel = findLabel(line, LABEL_ALIASES.city);
      if (cityLabel) {
        destinationDetailsStarted = true;
        const cityValue = valueAfterLabel(line, cityLabel);
        const cityLine = cityValue || block[index + 1]?.original || "";
        if (cityLine && !isAddressLine(normalizeOCRLine(cityLine))) {
          cityCandidates.push(cityLine.replace(/\b\d{5}\b/g, " ").trim());
        }
        continue;
      }

      if (
        !destinationDetailsStarted &&
        !findLabel(line, Object.values(LABEL_ALIASES).flat()) &&
        !isAddressLine(line) &&
        /[A-ZÁÉÍÓÚÜÑ]{3}/i.test(line.original)
      ) {
        nameCandidates.push(line.original);
      }
    }

    const cleanNames = [
      ...new Set(nameCandidates.map((name) => name.trim())),
    ].filter((name) => {
      const line = normalizeOCRLine(name);
      return (
        !isPostalOrContactLine(line) &&
        !isAddressLine(line) &&
        !isAdministrativeLine(line) &&
        !findLabel(line, Object.values(LABEL_ALIASES).flat())
      );
    });
    const rankedNames = cleanNames
      .map((value) => ({ value, score: scoreRecipient(value) }))
      .filter((candidate) => candidate.score > 0)
      .sort((left, right) => right.score - left.score);
    if (
      rankedNames.length === 1 ||
      (rankedNames.length > 1 &&
        rankedNames[0].score > rankedNames[1].score + 8)
    ) {
      recipientCandidates.push(rankedNames[0].value);
    }
  }

  const uniqueRecipients = [
    ...new Set(
      recipientCandidates.map((value) => value.trim()).filter(Boolean),
    ),
  ];
  const rankedRecipients = uniqueRecipients
    .map((value) => ({ value, score: scoreRecipient(value) }))
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score);
  const destinatario =
    rankedRecipients.length === 1 ||
    (rankedRecipients.length > 1 &&
      rankedRecipients[0].score > rankedRecipients[1].score + 8)
      ? rankedRecipients[0].value
      : undefined;
  const direccionDestino = normalizeCandidates(addressCandidates);
  const ciudadDestino = normalizeCandidates(cityCandidates);
  if (destinatario) suggestions.destinatario = destinatario;
  if (direccionDestino) suggestions.direccionDestino = direccionDestino;
  if (ciudadDestino) suggestions.ciudadDestino = ciudadDestino;

  return suggestions;
};

const extractTemplateSuggestions = (
  text: string,
): Partial<Record<SuggestibleField, string>> => {
  const lines = cleanOCRLines(text);
  const suggestions: Partial<Record<SuggestibleField, string>> = {};
  const fieldBoundary =
    /\b(?:REMITENTE|CONSIGNATARIO|FECHA|BULTOS|PESO|KG\s+A\s+TASAR|TIPO\s+DE\s+PRODUCTO|CONCEPTO|OBSERVACIONES(?:\s+REPARTO)?|CONTACT|REF\.?\s*(?:EXPED|ADMON|CLI)\.?)\b/;

  const findExact = (line: OCRLine, pattern: RegExp): OCRLabel | undefined => {
    const match = pattern.exec(line.normalized);
    if (!match || match.index === undefined) return undefined;
    return { index: match.index, end: match.index + match[0].length };
  };

  const tailAfter = (line: OCRLine, label: OCRLabel) => {
    const nextBoundary = fieldBoundary.exec(line.normalized.slice(label.end));
    const end = nextBoundary
      ? label.end + nextBoundary.index
      : line.normalized.length;
    const originalStart = line.offsets[label.end] ?? line.original.length;
    const originalEnd = line.offsets[end] ?? line.original.length;
    return line.original
      .slice(originalStart, originalEnd)
      .replace(/^[\s:;#№º°.-]+/, "")
      .trim();
  };

  const valueNearLabel = (
    index: number,
    label: OCRLabel,
    matcher: RegExp,
    followingLines = 1,
  ) => {
    const valuesFor = (value: string) => {
      const globalMatcher = new RegExp(
        matcher.source,
        `${matcher.flags.replace(/g/g, "")}g`,
      );
      return [...value.matchAll(globalMatcher)].map(
        (match) => match[1] ?? match[0],
      );
    };
    const inline = tailAfter(lines[index], label);
    const inlineValues = valuesFor(inline);
    if (inlineValues.length === 1) return inlineValues;
    if (inlineValues.length > 1) return [];
    for (let offset = 1; offset <= followingLines; offset += 1) {
      const candidate = lines[index + offset];
      if (!candidate || fieldBoundary.test(candidate.normalized)) break;
      const nextValues = valuesFor(candidate.original);
      if (nextValues.length === 1) return nextValues;
      if (nextValues.length > 1) return [];
    }
    return [];
  };

  const readLabeledValues = (pattern: RegExp, matcher: RegExp) =>
    lines.flatMap((line, index) => {
      const label = findExact(line, pattern);
      return label ? valueNearLabel(index, label, matcher) : [];
    });

  const dateValues = readLabeledValues(
    /\bFECHA\b/,
    /\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})\b/,
  ).flatMap((value) => {
    const match = value.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/);
    if (!match) return [];
    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return [];
    }
    return [
      `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    ];
  });
  const fecha = uniqueValue(dateValues);
  if (fecha) suggestions.fecha = fecha;

  const packages = uniqueValue(
    readLabeledValues(/\bBULTOS\b/, /\b(\d{1,3})\b/),
  );
  if (packages) suggestions.numeroBultos = packages;

  const weights = uniqueValue(
    readLabeledValues(
      /\bPESO\b/,
      /\b((?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?)\s*(?:KGS?\b)?/,
    ),
  );
  if (weights) suggestions.pesoKg = weights.replace(/\s/g, "");

  const referenceSpecs: [RegExp, RegExp][] = [
    [/\bREF\.?\s*EXPED\.?\b/, /\b([A-Z0-9][A-Z0-9/-]{1,23})\b/i],
    [/\bREF\.?\s*ADMON\.?\b/, /\b([A-Z0-9][A-Z0-9/-]{1,23})\b/i],
    [/\bREF\.?\s*CLI\.?\b/, /\b([A-Z0-9][A-Z0-9/-]{1,23})\b/i],
  ];
  for (const [labelPattern, valuePattern] of referenceSpecs) {
    const reference = uniqueValue(
      readLabeledValues(labelPattern, valuePattern),
    );
    if (reference) {
      suggestions.referenciaAlbaran = reference;
      break;
    }
  }

  const recipientIndices = lines
    .map((line, index) => (findExact(line, /\bCONSIGNATARIO\b/) ? index : -1))
    .filter((index) => index >= 0);
  const recipientValues: string[] = [];
  const addressValues: string[] = [];
  const cityValues: string[] = [];
  const addressPattern =
    /\b(?:CALLE|C\/|AVENIDA|AVDA|AV|PLAZA|POLIGONO|POL\.|CAMINO|CARRETERA)\b/;
  const taxIdPattern =
    /^(?:[A-Z]\s*\d{7,8}[A-Z0-9]?|\d{8}[A-Z])\s*[-:|,;.]?\s*/i;
  const hasRecipientBoundary = (line: OCRLine) =>
    indexOfLabel(
      line,
      /\b(?:REMITENTE|CONSIGNATARIO|OBSERVACIONES\s+REPARTO)\b/,
    ) >= 0;

  for (const start of recipientIndices) {
    let end = start + 1;
    while (end < lines.length && !hasRecipientBoundary(lines[end])) end += 1;
    const block = lines.slice(start, end);
    let nifIndex = -1;
    let name = "";
    let nameIndex = -1;

    for (let index = 0; index < block.length; index += 1) {
      const nifLabel = findExact(block[index], /\bNIF\b/);
      if (!nifLabel) continue;
      nifIndex = index;
      const inlineAfterNif = tailAfter(block[index], nifLabel)
        .replace(taxIdPattern, "")
        .trim();
      if (
        inlineAfterNif &&
        !addressPattern.test(normalizeOCRLine(inlineAfterNif).normalized)
      ) {
        name = inlineAfterNif;
        nameIndex = index;
      }
      break;
    }

    if (nifIndex < 0) continue;
    if (!name) {
      for (let index = nifIndex + 1; index < block.length; index += 1) {
        const candidate = block[index];
        if (
          addressPattern.test(candidate.normalized) ||
          /\b\d{5}\b/.test(candidate.normalized) ||
          /\b(?:CONTACT|TELEFONO|TEL|NIF|CIF)\b/.test(candidate.normalized)
        ) {
          break;
        }
        const cleanCandidate = candidate.original
          .replace(taxIdPattern, "")
          .replace(/\b(?:CONTACT|TELEFONO|TEL)\b.*$/i, "")
          .trim();
        if (cleanCandidate && /[A-ZÁÉÍÓÚÜÑ]{2}/i.test(cleanCandidate)) {
          name = cleanCandidate;
          nameIndex = index;
          break;
        }
      }
    }

    if (
      !name ||
      nameIndex < 0 ||
      addressPattern.test(normalizeOCRLine(name).normalized)
    )
      continue;
    const nextLine = block[nameIndex + 1];
    if (!nextLine || !addressPattern.test(nextLine.normalized)) continue;
    const address = nextLine.original.trim();
    const postalCityLine = block[nameIndex + 2];
    const postalCity = postalCityLine?.original.match(
      /\b\d{5}\s+([A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑ .'-]+)\b/i,
    );
    if (!postalCity) continue;

    recipientValues.push(name);
    addressValues.push(address);
    cityValues.push(postalCity[1].trim().replace(/[.,;]+$/, ""));
  }

  const destinatario = uniqueValue(recipientValues);
  const direccionDestino = uniqueValue(addressValues);
  const ciudadDestino = uniqueValue(cityValues);
  if (destinatario) suggestions.destinatario = destinatario;
  if (direccionDestino) suggestions.direccionDestino = direccionDestino;
  if (ciudadDestino) suggestions.ciudadDestino = ciudadDestino;

  const isReadableText = (value: string) => {
    const normalized = normalizeOCRLine(value).normalized;
    const alphanumericCount = (normalized.match(/[A-Z0-9]/g) ?? []).length;
    const compactLength = normalized.replace(/\s/g, "").length;
    return (
      alphanumericCount >= 3 &&
      compactLength > 0 &&
      alphanumericCount / compactLength >= 0.55 &&
      !/[|]{1,}/.test(value) &&
      !/[~^_=<>*{}\[\]\\]/.test(value)
    );
  };
  const isValidSuggestion = (field: SuggestibleField, value: string) => {
    const normalized = normalizeOCRLine(value).normalized.trim();
    if (!value.trim()) return false;
    if (field === "numeroBultos") return /^\d{1,3}$/.test(value.trim());
    if (field === "pesoKg")
      return /^\d{1,7}(?:[.,]\d{1,3})?$/.test(value.trim());
    if (field === "fecha") return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
    if (!isReadableText(value)) return false;
    if (
      /\b\d{5}\b|\b(?:NIF|CIF|CONTACT|TELEFONO|TEL|PORTES|IMPORTE|TOTAL|EUR|IVA|PRECIO)\b/.test(
        normalized,
      ) ||
      /^(?:\+?\d[\d\s()./-]{7,})$/.test(value.trim()) ||
      /^(?:[A-Z]\d{7,8}[A-Z0-9]?|\d{8}[A-Z])$/i.test(value.trim()) ||
      /[|]{1,}/.test(value) ||
      /(?:PLAZA DE ORIGEN TIPO DE PRODUCTO|PLAZA DISTRIBUIDORA A PORTES)/.test(
        normalized,
      )
    )
      return false;
    if (
      /^(?:FECHA|BULTOS|PESO|PORTES|IMPORTE|TOTAL|EUR|ARTICULO|DESCRIPCION|CONCEPTO|OBSERVACIONES)$/.test(
        normalized,
      )
    )
      return false;
    if (field === "destinatario")
      return !isAddressLine(normalizeOCRLine(value));
    if (field === "direccionDestino")
      return isAddressLine(normalizeOCRLine(value));
    if (field === "ciudadDestino")
      return /^[A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑ .'-]+$/i.test(value.trim());
    if (field === "referenciaAlbaran") {
      return (
        value.length <= 24 && !/^\d{10,}$/.test(value) && !/[|]/.test(value)
      );
    }
    return true;
  };

  return Object.fromEntries(
    Object.entries(suggestions).filter(([field, value]) =>
      isValidSuggestion(field as SuggestibleField, value as string),
    ),
  ) as Partial<Record<SuggestibleField, string>>;
};

const indexOfLabel = (line: OCRLine, pattern: RegExp) =>
  pattern.exec(line.normalized)?.index ?? -1;

const extractRegionalSuggestions = (
  regions: DachserRegionTexts,
): Partial<Record<SuggestibleField, string>> => {
  const suggestions: Partial<Record<SuggestibleField, string>> = {};
  const uniqueMatches = (text: string, pattern: RegExp) => {
    const globalPattern = new RegExp(
      pattern.source,
      `${pattern.flags.replace(/g/g, "")}g`,
    );
    return uniqueValue(
      [...text.matchAll(globalPattern)].map((match) => match[1] ?? match[0]),
    );
  };

  const dates = [
    ...regions.fecha.matchAll(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/g),
  ]
    .map((match) => {
      const day = Number(match[1]);
      const month = Number(match[2]);
      const year = Number(match[3]);
      const date = new Date(Date.UTC(year, month - 1, day));
      if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
      )
        return "";
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    })
    .filter(Boolean);
  const fecha = uniqueValue(dates);
  if (fecha) suggestions.fecha = fecha;

  const referencia = uniqueMatches(
    regions.referenciaExpedicion,
    /\b(\d{3,9})\b/,
  );
  if (referencia) suggestions.referenciaAlbaran = referencia;

  const numeroBultos = uniqueMatches(regions.numeroBultos, /\b(\d{1,3})\b/);
  if (numeroBultos) suggestions.numeroBultos = numeroBultos;

  const pesoKg = uniqueMatches(regions.pesoKg, /\b(\d{1,5}(?:[.,]\d{1,3})?)\b/);
  if (pesoKg) suggestions.pesoKg = pesoKg.replace(/\s/g, "");

  const lines = regions.consignatario
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const normalize = (line: string) =>
    line
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase();
  const consignatarioIndex = lines.findIndex((line) =>
    /\bCONSIGNATARIO\b/.test(normalize(line)),
  );
  if (consignatarioIndex >= 0) {
    const block = lines.slice(consignatarioIndex + 1);
    const nifIndex = block.findIndex((line) =>
      /\bN\.?\s*I\.?\s*F\.?\b/.test(normalize(line)),
    );
    const addressPattern =
      /^\s*(?:CALLE|C\/|AVENIDA|AVDA|AV\b|PLAZA|POLIGONO|POL\.?|CAMINO|CARRETERA)\b/i;
    const addressIndex = block.findIndex(
      (line, index) =>
        index > Math.max(nifIndex, -1) && addressPattern.test(normalize(line)),
    );

    if (nifIndex >= 0 && addressIndex > nifIndex) {
      const nameCandidates = block
        .slice(nifIndex + 1, addressIndex)
        .map((line) =>
          line.replace(/\b(?:CONTACT|TELEFONO|TEL)\b.*$/i, "").trim(),
        )
        .filter((line) => {
          const value = normalize(line);
          return (
            /[A-Z]{3}/.test(value) &&
            !/\b(?:NIF|CIF|CONTACT|TELEFONO|TEL)\b/.test(value) &&
            !/\b\d{5}\b/.test(value) &&
            !/^\+?\d[\d\s()./-]{6,}$/.test(line) &&
            !/^\d+$/.test(line)
          );
        });
      const destinatario =
        nameCandidates.length === 1 ? nameCandidates[0] : undefined;
      const direccion = block[addressIndex];
      const postalCity = block
        .slice(addressIndex + 1, addressIndex + 3)
        .map((line) =>
          line.match(/\b\d{5}\s+([A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑ .'-]*)/i)?.[1]?.trim(),
        )
        .filter((value): value is string => Boolean(value));
      const ciudadDestino = uniqueValue(postalCity);

      if (destinatario) suggestions.destinatario = destinatario;
      if (direccion && addressPattern.test(normalize(direccion))) {
        suggestions.direccionDestino = direccion;
      }
      if (ciudadDestino) {
        suggestions.ciudadDestino = ciudadDestino.replace(/[.,;]+$/, "");
      }
    }
  }

  return suggestions;
};

const getToday = () => {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 10);
};

const MATRICULAS_STORAGE_KEY = "logiroute_matriculas_v1";
const TRANSPORTISTAS_STORAGE_KEY = "logiroute_transportistas_v1";
const DECA_PENDING_DELETES_STORAGE_KEY =
  "transport_app_decas_pending_deletes_v1";
const DECA_REMOTE_IDS_STORAGE_KEY = "transport_app_decas_remote_ids_v1";
const DECA_LIST_LIMIT = 1000;
const PURGED_DECA_MESSAGE = "Esta DeCA superó los 15 días y se eliminó";
const TRANSPORTISTAS_DELETES_STORAGE_KEY =
  "logiroute_transportistas_pending_deletes_v1";
const TRANSPORTISTAS_PENDING_SYNC_STORAGE_KEY =
  "logiroute_transportistas_pending_sync_v1";
const TRANSPORTISTAS_SYNC_ENABLED_STORAGE_KEY =
  "logiroute_transportistas_sync_enabled_v1";

type RemoteDecaReference = { id: string; userId: string };

const isRemoteDecaReference = (value: unknown): value is RemoteDecaReference =>
  typeof value === "object" &&
  value !== null &&
  "id" in value &&
  typeof value.id === "string" &&
  "userId" in value &&
  typeof value.userId === "string";

const readRemoteDecaReferences = (key: string): RemoteDecaReference[] => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isRemoteDecaReference) : [];
  } catch {
    return [];
  }
};

const writeRemoteDecaReferences = (
  key: string,
  references: RemoteDecaReference[],
): boolean => {
  try {
    localStorage.setItem(key, JSON.stringify(references));
    return true;
  } catch {
    return false;
  }
};

const addRemoteDecaReference = (
  key: string,
  reference: RemoteDecaReference,
): boolean => {
  const references = readRemoteDecaReferences(key);
  if (
    references.some(
      (item) => item.id === reference.id && item.userId === reference.userId,
    )
  ) {
    return true;
  }
  return writeRemoteDecaReferences(key, [...references, reference]);
};

const enqueuePendingDecaDelete = (reference: RemoteDecaReference): boolean =>
  addRemoteDecaReference(DECA_PENDING_DELETES_STORAGE_KEY, reference);

const removePendingDecaDelete = (
  reference: RemoteDecaReference,
): boolean => {
  const pending = readRemoteDecaReferences(
    DECA_PENDING_DELETES_STORAGE_KEY,
  );

  return writeRemoteDecaReferences(
    DECA_PENDING_DELETES_STORAGE_KEY,
    pending.filter(
      (item) =>
        item.id !== reference.id ||
        item.userId !== reference.userId,
    ),
  );
};


type PendingTransportistaDelete = { id: string; token: number };
type QueueResult<T> = { ok: true; value: T } | { ok: false; error: Error };

const isPendingTransportistaDelete = (
  value: unknown,
): value is PendingTransportistaDelete =>
  typeof value === "object" &&
  value !== null &&
  "id" in value &&
  typeof value.id === "string" &&
  "token" in value &&
  typeof value.token === "number";

const loadPendingTransportistaDeletes = (
  userId?: string,
): PendingTransportistaDelete[] => {
  if (!userId) return [];
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(
        userStorageKey(TRANSPORTISTAS_DELETES_STORAGE_KEY, userId),
      ) ?? "[]",
    );
    if (
      !Array.isArray(parsed) ||
      !parsed.every(
        (item) =>
          typeof item === "string" || isPendingTransportistaDelete(item),
      )
    ) {
      return [];
    }
    return parsed.map((item, index) =>
      typeof item === "string" ? { id: item, token: index + 1 } : item,
    );
  } catch {
    return [];
  }
};

const loadTransportistaPendingSync = (userId?: string): boolean => {
  if (!userId) return false;
  try {
    return (
      localStorage.getItem(
        userStorageKey(TRANSPORTISTAS_PENDING_SYNC_STORAGE_KEY, userId),
      ) === "true"
    );
  } catch {
    return false;
  }
};

const loadTransportistaSyncEnabled = (): boolean => {
  try {
    return (
      localStorage.getItem(TRANSPORTISTAS_SYNC_ENABLED_STORAGE_KEY) === "true"
    );
  } catch {
    return false;
  }
};

const normalizeTransportistaDefaults = (
  items: TransportistaHabitual[],
): TransportistaHabitual[] => {
  const defaultId = items.find((item) => item.esPredeterminado)?.id;
  return items.map((item) => ({
    ...item,
    esPredeterminado: item.id === defaultId,
  }));
};

const loadTransportistas = (userId?: string): {
  items: TransportistaHabitual[];
  invalid: boolean;
} => {
  if (!userId) return { items: [], invalid: false };
  try {
    const saved = localStorage.getItem(
      userStorageKey(TRANSPORTISTAS_STORAGE_KEY, userId),
    );
    if (saved === null) return { items: [], invalid: false };
    const parsed: unknown = JSON.parse(saved);
    if (
      !Array.isArray(parsed) ||
      !parsed.every((value: unknown) => {
        if (!value || typeof value !== "object") return false;
        const item = value as Record<string, unknown>;
        return (
          [
            "id",
            "nombre",
            "nif",
            "direccion",
            "ciudad",
            "codigoPostal",
            "provincia",
            "pais",
            "telefono",
            "email",
            "notas",
            "createdAt",
            "updatedAt",
          ].every((key) => typeof item[key] === "string") &&
          typeof item.esPredeterminado === "boolean"
        );
      })
    ) {
      return { items: [], invalid: true };
    }
    const items = parsed as TransportistaHabitual[];
    const defaultFound = items.findIndex((item) => item.esPredeterminado);
    return {
      items: items.map((item, index) => ({
        ...item,
        esPredeterminado: item.esPredeterminado && index === defaultFound,
      })),
      invalid: false,
    };
  } catch {
    return { items: [], invalid: true };
  }
};

const normalizePlate = (value: string) =>
  value.trim().replace(/\s+/g, " ").toLocaleUpperCase("es-ES");

const loadMatriculas = (
  userId?: string,
): { items: MatriculaHabitual[]; invalid: boolean } => {
  if (!userId) return { items: [], invalid: false };
  try {
    const saved = localStorage.getItem(
      userStorageKey(MATRICULAS_STORAGE_KEY, userId),
    );
    if (saved === null) return { items: [], invalid: false };
    const parsed: unknown = JSON.parse(saved);
    if (
      !Array.isArray(parsed) ||
      !parsed.every(
        (item: unknown) =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof (item as MatriculaHabitual).id === "string" &&
          typeof (item as MatriculaHabitual).valor === "string" &&
          typeof (item as MatriculaHabitual).createdAt === "string" &&
          typeof (item as MatriculaHabitual).updatedAt === "string",
      )
    ) {
      return { items: [], invalid: true };
    }
    return { items: parsed, invalid: false };
  } catch {
    return { items: [], invalid: true };
  }
};

const createEmptyForm = (defaultCarrier?: TransportistaHabitual): DeCAForm => ({
  fecha: getToday(),
  cargador: "",
  cargadorId: "",
  cargadorNif: "",
  destinatarioCodigoPostal: "",
  destinatarioPais: "",
  destinatarioTelefono: "",
  tipoParada: undefined,
  transportista: defaultCarrier?.nombre ?? "",
  transportistaId: defaultCarrier?.id ?? "",
  transportistaNif: defaultCarrier?.nif ?? "",
  transportistaDireccion: defaultCarrier?.direccion ?? "",
  transportistaCiudad: defaultCarrier?.ciudad ?? "",
  transportistaCodigoPostal: defaultCarrier?.codigoPostal ?? "",
  transportistaProvincia: defaultCarrier?.provincia ?? "",
  transportistaPais: defaultCarrier?.pais ?? "",
  transportistaTelefono: defaultCarrier?.telefono ?? "",
  transportistaEmail: defaultCarrier?.email ?? "",
  transportistaNotas: defaultCarrier?.notas ?? "",
  destinatario: "",
  destinatarioNif: "",
  direccionDestino: "",
  ciudadDestino: "",
  mercancia: "",
  numeroBultos: "",
  pesoKg: "",
  referenciaAlbaran: "",
  matriculaVehiculo: "",
  notas: "",
});

const EMPTY_TRANSPORTISTA_FIELDS = {
  transportista: "",
  transportistaId: "",
  transportistaNif: "",
  transportistaDireccion: "",
  transportistaCiudad: "",
  transportistaCodigoPostal: "",
  transportistaProvincia: "",
  transportistaPais: "",
  transportistaTelefono: "",
  transportistaEmail: "",
  transportistaNotas: "",
};

const clearTransportistaFields = <T extends object>(
  value: T,
): T & typeof EMPTY_TRANSPORTISTA_FIELDS => ({
  ...value,
  ...EMPTY_TRANSPORTISTA_FIELDS,
});

const isActiveLocalDeCA = (value: unknown): value is DeCA => {
  if (!value || typeof value !== "object") return false;
  return (
    !("deleted_at" in value) ||
    value.deleted_at === null ||
    value.deleted_at === undefined
  );
};

const loadDecas = (
  userId?: string | null,
  migrateLegacy = false,
): { items: DeCA[]; error: boolean } => {
  if (!userId) return { items: [], error: false };
  let items: unknown[] = [];
  const pendingIds = new Set(
    readRemoteDecaReferences(DECA_PENDING_DELETES_STORAGE_KEY)
      .filter((item) => item.userId === userId)
      .map((item) => item.id),
  );
  const visibleItems = () =>
    items.filter(
      (item): item is DeCA =>
        isActiveLocalDeCA(item) && !pendingIds.has(item.id),
    );
  try {
    const key = userStorageKey(STORAGE_KEY, userId);
    const saved = localStorage.getItem(key);
    const parsed: unknown = saved === null ? [] : JSON.parse(saved);
    if (!Array.isArray(parsed)) throw new Error("Datos locales de DeCAs inválidos.");
    items = parsed;

    const legacy = migrateLegacy ? localStorage.getItem(STORAGE_KEY) : null;
    if (legacy !== null) {
      const parsedLegacy: unknown = JSON.parse(legacy);
      if (!Array.isArray(parsedLegacy)) {
        throw new Error("Datos antiguos de DeCAs inválidos.");
      }

      const merged: unknown[] = [];
      const indexes = new Map<string, number>();
      for (const item of [...parsedLegacy, ...items]) {
        if (!item || typeof item !== "object" || !("id" in item) ||
            typeof item.id !== "string" || !item.id.trim()) {
          merged.push(item);
          continue;
        }
        const index = indexes.get(item.id);
        if (index === undefined) {
          indexes.set(item.id, merged.length);
          merged.push(item);
          continue;
        }
        const previous = merged[index];
        if (!previous || typeof previous !== "object") continue;
        const previousDate = "updatedAt" in previous && typeof previous.updatedAt === "string"
          ? Date.parse(previous.updatedAt) : NaN;
        const itemDate = "updatedAt" in item && typeof item.updatedAt === "string"
          ? Date.parse(item.updatedAt) : NaN;
        merged[index] = Number.isFinite(previousDate) &&
          (!Number.isFinite(itemDate) || previousDate > itemDate)
          ? { ...item, ...previous }
          : { ...previous, ...item };
      }
      items = merged;
      const serialized = JSON.stringify(items);
      localStorage.setItem(key, serialized);
      if (localStorage.getItem(key) !== serialized) {
        throw new Error("No se pudo verificar la migración de DeCAs.");
      }
      if (localStorage.getItem(STORAGE_KEY) !== legacy) {
        throw new Error("Los datos antiguos de DeCAs cambiaron durante la migración.");
      }
      localStorage.removeItem(STORAGE_KEY);
    }

    return {
      items: visibleItems(),
      error: false,
    };
  } catch (error) {
    console.error("No se pudieron cargar o migrar los DeCAs locales.", error);
    return {
      items: visibleItems(),
      error: true,
    };
  }
};

const formatDate = (date: string) => {
  if (!date) return "Sin fecha";
  const parsed = new Date(`${date}T00:00:00`);
  return Number.isNaN(parsed.getTime())
    ? date
    : parsed.toLocaleDateString("es-ES", {
        day: "numeric",
        month: "long",
        year: "numeric",
      });
};

const estadoBadgeClasses = (estado: DeCA["estado"]) => {
  if (estado === "EMITIDO") return "bg-emerald-100 text-emerald-800";
  if (estado === "EMITIENDO") return "bg-blue-100 text-blue-800";
  return "bg-amber-100 text-amber-800";
};

const getDeCAMeasureSummary = (deca: DeCA) => {
  const measures = [
    deca.numeroBultos ? `${deca.numeroBultos} bultos` : "",
    deca.pesoKg ? `${deca.pesoKg} kg` : "",
  ].filter(Boolean);
  return measures.length ? measures.join(" · ") : (deca.pesoOBultos ?? "");
};

const getDeCAMeasureDetails = (deca: DeCA): [string, string][] => {
  if (deca.numeroBultos || deca.pesoKg) {
    return [
      ...(deca.numeroBultos
        ? [
            ["Número de bultos", `${deca.numeroBultos} bultos`] as [
              string,
              string,
            ],
          ]
        : []),
      ...(deca.pesoKg
        ? [["Peso (kg)", `${deca.pesoKg} kg`] as [string, string]]
        : []),
    ];
  }
  return deca.pesoOBultos ? [["Peso o bultos", deca.pesoOBultos]] : [];
};

const getTransportistaDetails = (deca: DeCA): [string, string][] => {
  const details: [string, string][] = [
    ["NIF del transportista", deca.transportistaNif ?? ""],
    ["Dirección del transportista", deca.transportistaDireccion ?? ""],
    ["Ciudad del transportista", deca.transportistaCiudad ?? ""],
    ["Código postal del transportista", deca.transportistaCodigoPostal ?? ""],
    ["Provincia del transportista", deca.transportistaProvincia ?? ""],
    ["País del transportista", deca.transportistaPais ?? ""],
    ["Teléfono del transportista", deca.transportistaTelefono ?? ""],
    ["Email del transportista", deca.transportistaEmail ?? ""],
    ["Notas del transportista", deca.transportistaNotas ?? ""],
  ];
  return details.filter(([, value]) => Boolean(value));
};

interface DeCASectionProps {
  isDeCAInRoutes: (decaId: string) => boolean;
  onAddToRoutes: (deca: DeCA) => Promise<AddDeCAToRoutesResult>;
  sessionUserId: string | null;
  navSubView?: DeCASubView;
  navSelectedId?: string;
  navModal?: AppModal;
  onNavigate?: (subView: DeCASubView, selectedId?: string) => void;
  onOpenModal?: (modal: AppModal, selectedId?: string) => void;
  onCloseModal?: (modal?: AppModal) => void;
  onCloseManager?: (returnView: DeCASubView) => void;
  onGoBack?: () => void;
  onNormalize?: (updates: { subView?: DeCASubView; selectedId?: string; modal?: AppModal }) => void;
  onBusyChange?: (isBusy: boolean) => void;
}

const DeCASection: React.FC<DeCASectionProps> = ({
  isDeCAInRoutes,
  onAddToRoutes,
  sessionUserId,
  navSubView,
  navSelectedId,
  navModal,
  onNavigate,
  onOpenModal,
  onCloseModal,
  onCloseManager,
  onGoBack,
  onNormalize,
  onBusyChange,
}) => {
  const [initialCompanyLoad] = useState(loadEmpresas);
  const [companies, setCompanies] = useState<EmpresaHabitual[]>(
    initialCompanyLoad.items,
  );
  const [companyStorageWarning, setCompanyStorageWarning] = useState(
    initialCompanyLoad.invalid,
  );
  const [companyMigrationNotice, setCompanyMigrationNotice] = useState(
    initialCompanyLoad.migrated
      ? `Se han migrado ${initialCompanyLoad.migratedCount} destinatarios a Empresas habituales.`
      : "",
  );
  const [companyUpdateError, setCompanyUpdateError] = useState("");
  const [companyLoadError, setCompanyLoadError] = useState("");
  const [companySyncNotice, setCompanySyncNotice] = useState("");
  const [companyUnsyncedRows, setCompanyUnsyncedRows] = useState<
    EmpresaHabitual[]
  >([]);
  const [companyManagerAction, setCompanyManagerAction] = useState<
    "create" | "import" | undefined
  >(undefined);
  const companyManagerReturnView = useRef<SectionView>("list");
  const [initialTransportistaLoad] = useState(() =>
    sessionUserId
      ? loadTransportistas(sessionUserId)
      : { items: [], invalid: false },
  );
  const [initialTransportistaSyncEnabled] = useState(
    loadTransportistaSyncEnabled,
  );
  const [transportistaCatalog, setTransportistaCatalog] =
    useState<TransportistaCatalogState>(() => ({
      ownerId: sessionUserId ?? null,
      initialized: true,
      items: initialTransportistaLoad.items,
    }));
  const transportistaCatalogIsCurrent =
    transportistaCatalog.initialized &&
    transportistaCatalog.ownerId === (sessionUserId ?? null);
  const transportistas = transportistaCatalogIsCurrent
    ? transportistaCatalog.items
    : [];
  const [transportistaRemoteLoading, setTransportistaRemoteLoading] =
    useState(Boolean(sessionUserId));
  const transportistaCatalogLoading =
    Boolean(sessionUserId) &&
    (!transportistaCatalogIsCurrent || transportistaRemoteLoading);
  const [transportistaStorageWarning, setTransportistaStorageWarning] =
    useState(initialTransportistaLoad.invalid);
  const [transportistaLoadError, setTransportistaLoadError] = useState("");
  const [transportistaSyncError, setTransportistaSyncError] = useState("");
  const [hasPendingTransportistaChanges, setHasPendingTransportistaChanges] =
    useState(
      () =>
        Boolean(
          sessionUserId &&
            (loadTransportistaPendingSync(sessionUserId) ||
              loadPendingTransportistaDeletes(sessionUserId).length > 0),
        ),
    );
  const [isMigratingTransportistas, setIsMigratingTransportistas] =
    useState(false);
  const [transportistaSyncEnabled, setTransportistaSyncEnabled] = useState(
    initialTransportistaSyncEnabled,
  );
  const transportistaManagerReturnView = useRef<SectionView>("list");
  const [transportistaQuery, setTransportistaQuery] = useState("");
  const [transportistaPickerOpen, setTransportistaPickerOpen] = useState(false);
  const [transportistaLoadedNotice, setTransportistaLoadedNotice] =
    useState(false);
  const [loaderQuery, setLoaderQuery] = useState("");
  const [destinationQuery, setDestinationQuery] = useState("");
  const [loaderPickerOpen, setLoaderPickerOpen] = useState(false);
  const [destinationPickerOpen, setDestinationPickerOpen] = useState(false);
  const [loaderLoadedNotice, setLoaderLoadedNotice] = useState(false);
  const [destinationLoadedNotice, setDestinationLoadedNotice] = useState(false);
  const [initialPlateLoad] = useState(() =>
    loadMatriculas(sessionUserId ?? undefined),
  );
  const [plates, setPlates] = useState<MatriculaHabitual[]>(
    initialPlateLoad.items,
  );
  const [plateStorageWarning, setPlateStorageWarning] = useState(
    initialPlateLoad.invalid,
  );
  const [plateManagerOpen, setPlateManagerOpen] = useState(false);
  const [editingPlateId, setEditingPlateId] = useState<string | null>(null);
  const [plateEditValue, setPlateEditValue] = useState("");
  const [plateManagerMessage, setPlateManagerMessage] = useState("");
  const [initialDecaLoad] = useState(() => loadDecas(sessionUserId));
  const [decas, setDecas] = useState<DeCA[]>(initialDecaLoad.items);
  const [decaStorageError, setDecaStorageError] = useState(initialDecaLoad.error);
  const decaStorageOwnerRef = useRef(sessionUserId);
  const decaStorageBlockedRef = useRef(initialDecaLoad.error);
  const decaLegacyPromptedUserRef = useRef<string | null>(null);
  const [addingDeCAIds, setAddingDeCAIds] = useState<string[]>([]);
  const addingDeCAIdsRef = useRef(new Set<string>());
  const [routeAddMessages, setRouteAddMessages] = useState<
    Record<string, { kind: "success" | "warning" | "error"; text: string }>
  >({});
  const [qrOpenDeCA, setQrOpenDeCA] = useState<DeCA | null>(null);
  const [decaCsvPanelOpen, setDecaCsvPanelOpen] = useState(false);
  const [decaCsvPreview, setDecaCsvPreview] = useState<DecaCsvPreview | null>(
    null,
  );
  const [decaCsvIdentityChoices, setDecaCsvIdentityChoices] = useState<
    Record<string, string>
  >({});
  const [decaCsvReadError, setDecaCsvReadError] = useState("");
  const [decaCsvImportMessage, setDecaCsvImportMessage] = useState("");
  const [decaCsvImportError, setDecaCsvImportError] = useState("");
  const [decaCsvImporting, setDecaCsvImporting] = useState(false);
  const decaCsvFileRef = useRef<HTMLInputElement>(null);
  const decaCsvImportInProgressRef = useRef(false);
  const [bulkPanelOpen, setBulkPanelOpen] = useState(false);
  const [bulkCommonState, setBulkCommonState] = useState<BulkDeCACommon>(() => ({
    fecha: getToday(),
    cargador: "",
    cargadorId: "",
    cargadorNif: "",
    matriculaVehiculo: "",
    transportista: "",
    transportistaId: "",
    transportistaNif: "",
    transportistaDireccion: "",
    transportistaCiudad: "",
    transportistaCodigoPostal: "",
    transportistaProvincia: "",
    transportistaPais: "",
    transportistaTelefono: "",
    transportistaEmail: "",
    transportistaNotas: "",
  }));
  const bulkCommon = transportistaCatalogIsCurrent
    ? bulkCommonState
    : clearTransportistaFields(bulkCommonState);
  const [bulkLines, setBulkLines] = useState<BulkDeCALine[]>([
    {
      id:
        globalThis.crypto?.randomUUID?.() ??
        `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      destinatario: "",
      destinatarioNif: "",
      destinatarioCodigoPostal: "",
      destinatarioPais: "",
      destinatarioTelefono: "",
      tipoParada: "",
      direccionDestino: "",
      ciudadDestino: "",
      mercancia: "",
      numeroBultos: "",
      pesoKg: "",
    },
  ]);
  const [bulkOpenSuggestion, setBulkOpenSuggestion] = useState<string | null>(
    null,
  );
  const [bulkResults, setBulkResults] = useState<
    Record<string, BulkDeCALineResult>
  >({});
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkMessage, setBulkMessage] = useState("");
  const [bulkError, setBulkError] = useState("");
  const bulkInProgressRef = useRef(false);
  const [remoteLoading, setRemoteLoading] = useState(true);
  const [remoteError, setRemoteError] = useState(false);
  const [isRemoteEditSaving, setIsRemoteEditSaving] = useState(false);
  const [documentAction, setDocumentAction] = useState<DocumentAction>("idle");
  const [documentMessage, setDocumentMessage] = useState("");
  const [emissionAction, setEmissionAction] = useState<EmissionAction>("idle");
  const [emissionMessage, setEmissionMessage] = useState("");
  const [emissionRetryIds, setEmissionRetryIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [view, setView] = useState<SectionView>("list");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const emissionReservationGateRef = useRef(new EmissionReservationGate());
  const recoveredEmissionIdsRef = useRef(new Set<string>());
  const bulkEmissionGateRef = useRef(new DeCAEmissionBatchGate());
  const bulkRouteAddGateRef = useRef(new DeCABulkRouteAddGate());
  const [bulkRouteAddBusy, setBulkRouteAddBusy] = useState(false);
  const [bulkRouteAddSummary, setBulkRouteAddSummary] =
    useState<DeCABulkRouteAddSummary | null>(null);
  const [bulkEmissionBusy, setBulkEmissionBusy] = useState(false);
  const [bulkEmissionMessage, setBulkEmissionMessage] = useState("");
  const [selectedDecaIds, setSelectedDecaIds] = useState<Set<string>>(
    new Set(),
  );
  const [bulkSummary, setBulkSummary] = useState<{
    confirmados: number;
    pendientesReintento: number;
    enVueloMarcados: number;
    rechazadosFallidos: number;
    noProcesados: number;
    total: number;
    errores: Record<string, string>;
    interrupted: boolean;
  } | null>(null);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const bulkLoteUserRef = useRef<string | null>(null);
  const [formState, setFormState] = useState<DeCAForm>(() =>
    createEmptyForm(
      initialTransportistaLoad.items.find((item) => item.esPredeterminado),
    ),
  );
  const form = transportistaCatalogIsCurrent
    ? formState
    : clearTransportistaFields(formState);
  const formModeRef = useRef<"new" | "existing" | "none">(
    navSubView === "form" && !navSelectedId ? "new" : "none",
  );
  const bulkTransportistaTouchedRef = useRef(false);
  const bulkPanelOpenRef = useRef(bulkPanelOpen);
  const bulkCommonRef = useRef(bulkCommon);
  const bulkResultsRef = useRef(bulkResults);

  const navigateToView = useCallback(
    (nextView: SectionView, docId?: string) => {
      if (nextView === "list" || nextView === "detail") {
        formModeRef.current = "none";
      }
      if (onNavigate) {
        onNavigate(nextView as DeCASubView, docId);
      } else {
        if (docId !== undefined) setSelectedId(docId);
        setView(nextView);
      }
    },
    [onNavigate],
  );

  const handleVolver = useCallback(() => {
    if (view === "form") formModeRef.current = "none";
    if (onGoBack) {
      onGoBack();
    } else {
      setView("list");
    }
  }, [onGoBack, view]);

  const handleCloseManager = useCallback(
    (returnView: SectionView) => {
      if (onCloseManager) {
        onCloseManager(returnView as DeCASubView);
      } else if (onNormalize) {
        onNormalize({
          subView: returnView as DeCASubView,
          selectedId: undefined,
          modal: undefined,
        });
      } else {
        navigateToView(returnView);
      }
    },
    [navigateToView, onCloseManager, onNormalize],
  );

  const handleOpenModal = useCallback(
    (modal: AppModal, docId?: string) => {
      if (onOpenModal) {
        onOpenModal(modal, docId);
      } else {
        if (modal === "plates") setPlateManagerOpen(true);
        if (modal === "decaCsv") setDecaCsvPanelOpen(true);
        if (modal === "decaBulk") setBulkPanelOpen(true);
        if (modal === "decaQr") {
          const doc = decas.find((d) => d.id === docId);
          setQrOpenDeCA(doc ?? null);
        }
      }
    },
    [onOpenModal, decas],
  );

  const handleCloseModal = useCallback(
    (modal?: AppModal) => {
      if (modal === "decaBulk" || modal === undefined) {
        bulkPanelOpenRef.current = false;
      }
      if (onCloseModal) {
        onCloseModal(modal);
      } else {
        setPlateManagerOpen(false);
        setDecaCsvPanelOpen(false);
        setBulkPanelOpen(false);
        setQrOpenDeCA(null);
      }
    },
    [onCloseModal],
  );

  useEffect(() => {
    if (navSubView && navSubView !== view) {
      setView(navSubView);
    }
    if (navSubView === "form" && !navSelectedId) {
      formModeRef.current = "new";
    } else if (navSubView && navSubView !== "form") {
      formModeRef.current = "none";
    }
  }, [navSubView, navSelectedId]);

  useEffect(() => {
    if (navSelectedId !== undefined && navSelectedId !== selectedId) {
      setSelectedId(navSelectedId);
    }
  }, [navSelectedId]);

  useEffect(() => {
    if (navModal !== undefined) {
      setPlateManagerOpen(navModal === "plates");
      setDecaCsvPanelOpen(navModal === "decaCsv");
      setBulkPanelOpen(navModal === "decaBulk");
      if (navModal === "decaQr" && navSelectedId) {
        const doc = decas.find((d) => d.id === navSelectedId);
        setQrOpenDeCA(doc ?? null);
      } else if (navModal !== "decaQr") {
        setQrOpenDeCA(null);
      }
    } else {
      setPlateManagerOpen(false);
      setDecaCsvPanelOpen(false);
      setBulkPanelOpen(false);
      setQrOpenDeCA(null);
    }
  }, [navModal, navSelectedId, decas]);

  useEffect(() => {
    if (remoteLoading) return;
    if (navSubView === "detail" && navSelectedId) {
      const exists = decas.some((d) => d.id === navSelectedId);
      if (!exists) {
        onNormalize?.({ subView: "list", selectedId: undefined });
      }
    }
  }, [remoteLoading, navSubView, navSelectedId, decas, onNormalize]);

  // Limpia la selección y el resumen del lote cuando cambia la sesión de usuario.
  // El finally de un lote antiguo no desbloquea ni altera el lote nuevo porque
  // comprueba la generación antes de tocar bulkLockRef.
  const prevSessionUserRef = useRef(sessionUserId);
  useEffect(() => {
    if (prevSessionUserRef.current !== sessionUserId) {
      emissionReservationGateRef.current.invalidate();
      setEmissionAction("idle");
      setEmissionMessage("");
      setBulkEmissionMessage("");
      recoveredEmissionIdsRef.current.clear();
      bulkGenerationRef.current += 1;
      setSelectedDecaIds(new Set());
      setBulkSummary(null);
      setBulkDeleting(false);
      bulkLockRef.current = false;
      bulkLoteUserRef.current = null;
    }
    prevSessionUserRef.current = sessionUserId;
    sessionUserIdRef.current = sessionUserId;
  }, [sessionUserId]);
  const [photoError, setPhotoError] = useState("");
  const [ocrError, setOcrError] = useState("");
  const [ocrNotice, setOcrNotice] = useState("");
  const [ocrLoading, setOcrLoading] = useState(false);
  const isDeCABusy =
    bulkSaving ||
    bulkEmissionBusy ||
    emissionAction !== "idle" ||
    documentAction !== "idle" ||
    decaCsvImporting ||
    ocrLoading ||
    isRemoteEditSaving ||
    bulkDeleting ||
    bulkRouteAddBusy;

  useEffect(() => {
    onBusyChange?.(isDeCABusy);
  }, [isDeCABusy, onBusyChange]);

  const [ocrProgress, setOcrProgress] = useState(0);
  const [detectedText, setDetectedText] = useState<string | null>(null);
  const [regionDiagnostics, setRegionDiagnostics] =
    useState<DachserRegionTexts | null>(null);
  const [templateSignals, setTemplateSignals] =
    useState<DachserTemplateSignals | null>(null);
  const [copyMessage, setCopyMessage] = useState("");
  const [appliedSuggestions, setAppliedSuggestions] =
    useState<AppliedSuggestions | null>(null);
  const [suggestionResults, setSuggestionResults] = useState<
    SuggestionResult[]
  >([]);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const ocrWorkerRef = useRef<OCRWorker | null>(null);
  const mountedRef = useRef(true);
  const companiesRef = useRef(companies);
  const empresaMutationVersionRef = useRef(0);
  const empresaQueueRef = useRef<Promise<void>>(Promise.resolve());
  const companyUserIdRef = useRef<string | null>(null);
  const remoteEmpresaIdsRef = useRef(new Set<string>());
  const empresaMergeAmbiguityRef = useRef(false);
  const companyUnsyncedRowsRef = useRef<EmpresaHabitual[]>([]);
  const transportistasRef = useRef(initialTransportistaLoad.items);
  const transportistaCatalogRef = useRef(transportistaCatalog);
  const transportistaCatalogUserRef = useRef(sessionUserId);
  const pendingTransportistaDeletesRef = useRef(
    sessionUserId ? loadPendingTransportistaDeletes(sessionUserId) : [],
  );
  const transportistaSyncEnabledRef = useRef(initialTransportistaSyncEnabled);
  const transportistaMigrationInProgressRef = useRef(false);
  const transportistaSyncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const transportistaRevisionRef = useRef(0);
  const transportistaDeleteTokenRef = useRef(
    Math.max(
      0,
      ...pendingTransportistaDeletesRef.current.map((item) => item.token),
    ),
  );
  const transportistaRemoteLoadVersionRef = useRef(0);
  const editedFieldsRef = useRef(new Set<keyof DeCAForm>());
  const manuallyEditedFieldsRef = useRef(new Set<keyof DeCAForm>());
  const remoteDecaIdsRef = useRef(new Set<string>());
  const remoteDecaUserIdRef = useRef<string | null>(null);
  const purgedDecaIdsRef = useRef(new Set<string>());
  const pendingDecaInsertIdsRef = useRef(new Set<string>());
  const deletedPendingInsertIdsRef = useRef(new Set<string>());
  const newDecaInsertInProgressRef = useRef(false);
  const remoteEditInProgressRef = useRef(false);
  const skipNextDecaStorageWriteRef = useRef(false);
  const bulkLockRef = useRef(false);
  const manuallyEditedBulkRecipientCountriesRef = useRef(new Set<string>());
  const bulkGenerationRef = useRef(0);
  const sessionUserIdRef = useRef(sessionUserId);
  const defaultDateRef = useRef(getToday());
  const formRef = useRef(form);
  formRef.current = form;
  bulkPanelOpenRef.current = bulkPanelOpen;
  bulkCommonRef.current = bulkCommon;
  bulkResultsRef.current = bulkResults;
  sessionUserIdRef.current = sessionUserId;
  transportistasRef.current = transportistas;
  companiesRef.current = companies;

  const publishTransportistaCatalog = (
    ownerId: string | null,
    items: TransportistaHabitual[],
    allowInitialization = false,
  ) => {
    if (ownerId !== sessionUserIdRef.current) return false;
    const current = transportistaCatalogRef.current;
    if (
      !allowInitialization &&
      (!current.initialized || current.ownerId !== ownerId)
    ) {
      return false;
    }

    const next: TransportistaCatalogState = {
      ownerId,
      initialized: true,
      items: ownerId ? items : [],
    };
    transportistaCatalogRef.current = next;
    transportistasRef.current = next.items;
    setTransportistaCatalog(next);
    return true;
  };

  const setTransportistas = (items: TransportistaHabitual[]) =>
    publishTransportistaCatalog(sessionUserId ?? null, items);
  const setForm: React.Dispatch<React.SetStateAction<DeCAForm>> = (action) => {
    if (sessionUserId !== sessionUserIdRef.current) return;
    setFormState(action);
  };
  const setBulkCommon: React.Dispatch<
    React.SetStateAction<BulkDeCACommon>
  > = (action) => {
    if (sessionUserId !== sessionUserIdRef.current) return;
    setBulkCommonState(action);
  };

  const persistTransportistasLocally = (
    items: TransportistaHabitual[],
    pendingDeletes: PendingTransportistaDelete[],
  ): boolean => {
    // Los pendientes y la lista de transportistas solo se persisten con una
    // sesión identificada; las reservas globales no se tocan ni se procesan.
    if (!sessionUserId) {
      setTransportistaStorageWarning(true);
      return false;
    }
    const catalog = transportistaCatalogRef.current;
    if (
      sessionUserId !== sessionUserIdRef.current ||
      !catalog.initialized ||
      catalog.ownerId !== sessionUserId
    ) {
      return false;
    }
    try {
      localStorage.setItem(
        userStorageKey(TRANSPORTISTAS_STORAGE_KEY, sessionUserId),
        JSON.stringify(items),
      );
      localStorage.setItem(
        userStorageKey(TRANSPORTISTAS_DELETES_STORAGE_KEY, sessionUserId),
        JSON.stringify(pendingDeletes),
      );
      setTransportistaStorageWarning(false);
      return true;
    } catch {
      setTransportistaStorageWarning(true);
      return false;
    }
  };

  const reconcileRemoteTransportistaDeletes = (deletedLocalIds: string[]) => {
    if (
      deletedLocalIds.length === 0 ||
      sessionUserId !== sessionUserIdRef.current ||
      transportistaCatalogRef.current.ownerId !== sessionUserId
    ) {
      return;
    }
    const deletedIds = new Set(deletedLocalIds);
    const activeItems = transportistasRef.current.filter(
      (item) => !deletedIds.has(item.id),
    );
    setTransportistas(activeItems);
    persistTransportistasLocally(
      activeItems,
      pendingTransportistaDeletesRef.current,
    );
  };

  const persistTransportistaPendingSync = (pending: boolean) => {
    if (!sessionUserId) {
      setTransportistaStorageWarning(true);
      return;
    }
    const catalog = transportistaCatalogRef.current;
    if (
      sessionUserId !== sessionUserIdRef.current ||
      !catalog.initialized ||
      catalog.ownerId !== sessionUserId
    ) {
      return;
    }
    try {
      localStorage.setItem(
        userStorageKey(TRANSPORTISTAS_PENDING_SYNC_STORAGE_KEY, sessionUserId),
        String(pending),
      );
    } catch {
      setTransportistaStorageWarning(true);
    }
  };

  const enqueueTransportistaOperation = <T,>(
    operation: () => Promise<T>,
    failureMessage: string,
  ): Promise<QueueResult<T>> => {
    const queuedTask = transportistaSyncQueueRef.current
      .catch(() => undefined)
      .then(operation)
      .then((value): QueueResult<T> => {
        setTransportistaSyncError("");
        return { ok: true, value };
      })
      .catch((error: unknown): QueueResult<T> => {
        const normalizedError =
          error instanceof Error ? error : new Error(String(error));
        setTransportistaSyncError(
          `${failureMessage} ${normalizedError.message}`,
        );
        setHasPendingTransportistaChanges(true);
        persistTransportistaPendingSync(true);
        return { ok: false, error: normalizedError };
      });
    transportistaSyncQueueRef.current = queuedTask.then(
      () => undefined,
      () => undefined,
    );
    return queuedTask;
  };

  const acknowledgeTransportistaDeletes = (
    attempted: PendingTransportistaDelete[],
    result: {
      confirmedDeletedLocalIds: string[];
      cancelledLocalIds: string[];
    },
  ) => {
    if (
      !sessionUserId ||
      sessionUserId !== sessionUserIdRef.current ||
      transportistaCatalogRef.current.ownerId !== sessionUserId
    ) {
      return;
    }
    const completedIds = new Set([
      ...result.confirmedDeletedLocalIds,
      ...result.cancelledLocalIds,
    ]);
    const attemptedTokens = new Set(attempted.map((entry) => entry.token));
    pendingTransportistaDeletesRef.current =
      pendingTransportistaDeletesRef.current.filter(
        (entry) =>
          !(attemptedTokens.has(entry.token) && completedIds.has(entry.id)),
      );
    persistTransportistasLocally(
      transportistasRef.current,
      pendingTransportistaDeletesRef.current,
    );
  };

  const enqueueTransportistaSync = async (): Promise<QueueResult<number>> => {
    const result = await enqueueTransportistaOperation(async () => {
      const revisionAtStart = transportistaRevisionRef.current;
      const attempted = [...pendingTransportistaDeletesRef.current];
      const deleteResult = await syncUserTransportistasHabituales(
        transportistasRef.current,
        attempted.map((entry) => entry.id),
        (localId) =>
          !transportistasRef.current.some((item) => item.id === localId),
      );
      acknowledgeTransportistaDeletes(attempted, deleteResult);
      reconcileRemoteTransportistaDeletes(deleteResult.remoteDeletedLocalIds);
      if (deleteResult.failedDeletes.length > 0) {
        throw new Error(
          `Fallaron ${deleteResult.failedDeletes.length} borrados remotos.`,
        );
      }
      return revisionAtStart;
    }, "No se pudo sincronizar. Los cambios siguen guardados localmente.");

    if (result.ok) {
      const stillPending =
        transportistaRevisionRef.current !== result.value ||
        pendingTransportistaDeletesRef.current.length > 0;
      setHasPendingTransportistaChanges(stillPending);
      persistTransportistaPendingSync(stillPending);
    }
    return result;
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      emissionReservationGateRef.current.invalidate();
      bulkGenerationRef.current += 1;
      const worker = ocrWorkerRef.current;
      ocrWorkerRef.current = null;
      if (worker) void worker.terminate().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (!bulkEmissionGateRef.current.isLocked)
      emissionReservationGateRef.current.invalidate();
    setDocumentAction("idle");
    setDocumentMessage("");
    setEmissionAction("idle");
    setEmissionMessage("");
    if (view === "detail" && isGoogleDriveConfigured()) {
      void loadGoogleIdentityServices().catch(() => undefined);
    }
  }, [view, selectedId]);

  useEffect(() => {
    let loaded: ReturnType<typeof loadDecas> | undefined;
    if (decaStorageOwnerRef.current !== sessionUserId) {
      decaStorageOwnerRef.current = sessionUserId;
      decaLegacyPromptedUserRef.current = null;
      loaded = loadDecas(sessionUserId);
      decaStorageBlockedRef.current = loaded.error;
    }

    if (
      sessionUserId &&
      !decaStorageBlockedRef.current &&
      decaLegacyPromptedUserRef.current !== sessionUserId
    ) {
      decaLegacyPromptedUserRef.current = sessionUserId;
      try {
        if (
          localStorage.getItem(STORAGE_KEY) !== null &&
          window.confirm(
            "Hay DeCAs antiguos en este dispositivo sin propietario identificado. ¿Son tuyos y quieres asignarlos a tu cuenta?",
          )
        ) {
          loaded = loadDecas(sessionUserId, true);
          decaStorageBlockedRef.current = loaded.error;
        }
      } catch (error) {
        console.error("No se pudieron consultar los DeCAs antiguos.", error);
        decaStorageBlockedRef.current = true;
        setDecaStorageError(true);
      }
    }

    if (loaded) {
      setDecas(loaded.items);
      setDecaStorageError(decaStorageBlockedRef.current);
      skipNextDecaStorageWriteRef.current = true;
    }
  }, [sessionUserId]);

  useEffect(() => {
    if (skipNextDecaStorageWriteRef.current) {
      skipNextDecaStorageWriteRef.current = false;
      return;
    }
    if (remoteLoading || !sessionUserId || decaStorageBlockedRef.current) return;
    try {
      localStorage.setItem(
        userStorageKey(STORAGE_KEY, sessionUserId),
        JSON.stringify(decas.filter(isActiveLocalDeCA)),
      );
    } catch (error) {
      console.error("No se pudieron guardar los DeCAs locales.", error);
      setDecaStorageError(true);
    }
  }, [decas, remoteLoading, sessionUserId]);

  useEffect(() => {
    let isCurrent = true;

    const loadRemoteDecas = async () => {
      if (!sessionUserId) {
        setRemoteLoading(false);
        setRemoteError(false);
        return;
      }
      setRemoteLoading(true);
      try {
        const userId = await getCurrentUserId();
        if (!userId || userId !== sessionUserId) {
          throw new Error("No hay una sesión autenticada para cargar DeCAs.");
        }
        if (!isCurrent) return;

        remoteDecaUserIdRef.current = userId;
        remoteDecaIdsRef.current = new Set(
          readRemoteDecaReferences(DECA_REMOTE_IDS_STORAGE_KEY)
            .filter((item) => item.userId === userId)
            .map((item) => item.id),
        );
        purgedDecaIdsRef.current = new Set();
        const knownRemoteIds = new Set(remoteDecaIdsRef.current);
        const insertsAtLoad = new Set(pendingDecaInsertIdsRef.current);
        const pendingBeforeLoad = readRemoteDecaReferences(
          DECA_PENDING_DELETES_STORAGE_KEY,
        ).filter((item) => item.userId === userId);

        const rows = await listUserDecas();
        if (!isCurrent) return;

        const remoteIds = new Set(rows.map((row) => row.id));
        for (const id of pendingDecaInsertIdsRef.current) insertsAtLoad.add(id);
        const completeList = rows.length < DECA_LIST_LIMIT;
        if (completeList) {
          for (const id of knownRemoteIds) {
            if (!remoteIds.has(id)) purgedDecaIdsRef.current.add(id);
          }
          for (const reference of pendingBeforeLoad) {
            if (
              !remoteIds.has(reference.id) &&
              !removePendingDecaDelete(reference)
            ) {
              console.error("No se pudo retirar una baja pendiente de DeCA.");
              setDecaStorageError(true);
            }
          }
        }

        const tombstoneIds = new Set<string>();
        const remoteDecas: DeCA[] = [];
        for (const row of rows) {
          const reference = { id: row.id, userId: row.user_id };
          addRemoteDecaReference(DECA_REMOTE_IDS_STORAGE_KEY, reference);
          if (row.user_id === userId) remoteDecaIdsRef.current.add(row.id);

          if (row.deleted_at !== null) {
            tombstoneIds.add(row.id);
            continue;
          }

          try {
            remoteDecas.push(mapSupabaseDecaToLocal(row));
          } catch (error) {
            console.error(
              `Se omitió el DeCA remoto ${row.id} porque no se pudo convertir.`,
              error,
            );
          }
        }

        const pendingIds = new Set(
          readRemoteDecaReferences(DECA_PENDING_DELETES_STORAGE_KEY)
            .filter((item) => item.userId === userId)
            .map((item) => item.id),
        );

        setDecas((current) => {
          const merged = current.filter(
            (item) =>
              isActiveLocalDeCA(item) &&
              !tombstoneIds.has(item.id) &&
              !pendingIds.has(item.id) &&
              !(
                completeList &&
                knownRemoteIds.has(item.id) &&
                !remoteIds.has(item.id) &&
                item.estado !== "EMITIENDO" &&
                !insertsAtLoad.has(item.id) &&
                !pendingDecaInsertIdsRef.current.has(item.id)
              ),
          );

          for (const remoteDeCA of remoteDecas) {
            const remoteId = remoteDeCA.id;
            if (pendingIds.has(remoteId)) continue;
            if (!remoteId?.trim()) {
              merged.push(remoteDeCA);
              continue;
            }

            const localIndex = merged.findIndex(
              (localDeCA) => localDeCA.id === remoteId,
            );
            if (localIndex === -1) {
              merged.push(remoteDeCA);
              continue;
            }

            const localDeCA = merged[localIndex];
            const localUpdatedAt = Date.parse(localDeCA.updatedAt);
            const remoteUpdatedAt = Date.parse(remoteDeCA.updatedAt);
            if (
              Number.isFinite(localUpdatedAt) &&
              Number.isFinite(remoteUpdatedAt) &&
              remoteUpdatedAt > localUpdatedAt
            ) {
              merged[localIndex] = {
                ...localDeCA,
                ...remoteDeCA,
                fotoAlbaran: localDeCA.fotoAlbaran,
                nombreFotoAlbaran: localDeCA.nombreFotoAlbaran,
                pesoOBultos: localDeCA.pesoOBultos,
                documentoId: localDeCA.documentoId,
                pdfGeneradoEn: localDeCA.pdfGeneradoEn,
                driveFileId: localDeCA.driveFileId,
                driveFileUrl: localDeCA.driveFileUrl,
                driveFileNombre: localDeCA.driveFileNombre,
                driveSubidoEn: localDeCA.driveSubidoEn,
              };
            }
          }

          return merged;
        });

        const { completedIds } = await retryPendingDecaDeletes(userId, makeDecaDeletionDeps());
        if (!isCurrent) return;
        if (completedIds.length > 0) {
          const completed = new Set(completedIds);
          setDecas((current) =>
            current.filter((item) => !completed.has(item.id)),
          );
        }
        setRemoteError(false);
      } catch (error) {
        if (!isCurrent) return;
        console.error("No se pudieron cargar los DeCAs remotos.", error);
        setRemoteError(true);
      } finally {
        if (isCurrent) setRemoteLoading(false);
      }
    };

    void loadRemoteDecas();
    return () => {
      isCurrent = false;
    };
  }, [sessionUserId]);

  const readEmpresaJournal = (
    userId = companyUserIdRef.current,
  ): EmpresaPendingOp[] => {
    if (!userId) return [];
    const result = loadEmpresaPendingOpsForUser(userId);
    if (result.invalid) setCompanyStorageWarning(true);
    return result.ops;
  };

  const persistEmpresaRows = (
    rows: EmpresaHabitual[],
    userId = companyUserIdRef.current,
  ): boolean => {
    const saved = saveEmpresas(rows, userId ?? undefined);
    if (!saved) setCompanyStorageWarning(true);
    return saved;
  };

  const empresaErrorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

  const empresaErrorCode = (error: unknown): string | undefined =>
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : undefined;

  const composeCompanySyncNotice = (sessionUserId: string | null): string => {
    const messages: string[] = [];
    const journal = sessionUserId ? readEmpresaJournal(sessionUserId) : [];
    if (sessionUserId && journal.length > 0) {
      messages.push(
        `Hay ${journal.length} cambios de empresas pendientes de sincronizar.`,
      );
    }
    if (empresaMergeAmbiguityRef.current) {
      messages.push(
        "Hay empresas locales cuya coincidencia con las remotas requiere revisión manual; se conserva el respaldo local.",
      );
    }
    if (companyUnsyncedRowsRef.current.length > 0) {
      messages.push(
        `Hay ${companyUnsyncedRowsRef.current.length} empresas locales que requieren revisión. No se han eliminado: decide si descartarlas o subirlas.`,
      );
    }
    return messages.join(" ");
  };

  const applyEmpresaIdRemaps = (
    remaps: readonly { from: string; to: string }[],
    userId: string,
  ): boolean => {
    const effective = remaps.filter(
      (entry) =>
        entry.from && entry.to && entry.from !== entry.to && isUuid(entry.to),
    );
    if (effective.length === 0) return true;

    const fromIds = new Set(effective.map((entry) => entry.from));
    const lastTargetByFrom = new Map(
      effective.map((entry) => [entry.from, entry.to]),
    );

    // 1) Preparar en memoria el mapa y el diario siguientes.
    const nextIdMap = { ...loadEmpresaIdMap(userId) };
    let mapChanged = false;
    for (const entry of effective) {
      if (nextIdMap[entry.from] !== entry.to) {
        nextIdMap[entry.from] = entry.to;
        mapChanged = true;
      }
    }

    const journal = readEmpresaJournal(userId);
    if (journal.some((op) => fromIds.has(op.localId) &&
        (op.kind === "update" ||
          (op.kind === "insert" && op.insertedPayload !== undefined)))) {
      setCompanyUpdateError("No se remapea una empresa con una escritura remota pendiente o incierta. Confirma primero la operación original.");
      return false;
    }
    const pendingIdsAfterRemap = journal.map((op) =>
      lastTargetByFrom.get(op.localId) ?? op.localId);
    if (new Set(pendingIdsAfterRemap).size !== pendingIdsAfterRemap.length) {
      setCompanyUpdateError("El remapeo uniría operaciones pendientes distintas. Se conserva el diario sin fusionarlas.");
      return false;
    }
    let journalChanged = false;
    const nextJournal = journal.map((op) => {
      if (op.userId !== userId || !fromIds.has(op.localId)) return op;
      journalChanged = true;
      const toId = lastTargetByFrom.get(op.localId) ?? op.localId;
      return {
        ...op,
        localId: toId,
        targetId: op.targetId === op.localId ? toId : op.targetId,
      };
    });

    // 2) Guardar primero las evidencias durables. Si una escritura falla no
    // se muta React; la evidencia ya escrita se conserva y la operación
    // posterior puede repetirse de forma idempotente (mismos from→to).
    if (mapChanged && !saveEmpresaIdMap(nextIdMap, userId)) {
      setCompanyStorageWarning(true);
      setCompanyUpdateError(
        "No se pudo guardar el mapa local de identificadores de empresas. No se aplicó el cambio de identificador para evitar dejar referencias inconsistentes.",
      );
      return false;
    }
    if (journalChanged && !saveEmpresaPendingOpsForUser(userId, nextJournal)) {
      setCompanyStorageWarning(true);
      setCompanyUpdateError(
        "No se pudo actualizar la cola de pendientes de empresas tras cambiar un identificador. La evidencia guardada se conserva; corrige el almacenamiento del navegador y reintenta.",
      );
      return false;
    }

    const nextCompanies = companiesRef.current.map((company) => {
      const target = lastTargetByFrom.get(company.id);
      return target ? { ...company, id: target } : company;
    });
    if (!persistEmpresaRows(nextCompanies, userId)) {
      setCompanyUpdateError("No se pudo guardar la lista remapeada. Se conservan el mapa y el diario para recuperar el cambio.");
      return false;
    }
    empresaMutationVersionRef.current += 1;
    companiesRef.current = nextCompanies;
    setCompanies(nextCompanies);
    setDecas((current) =>
      current.map((deca) =>
        deca.estado !== "EMITIDO" && deca.cargadorId !== undefined
          ? {
              ...deca,
              cargadorId:
                lastTargetByFrom.get(deca.cargadorId ?? "") ??
                deca.cargadorId,
            }
          : deca,
      ),
    );
    if (formRef.current.cargadorId) {
      const formTarget = lastTargetByFrom.get(formRef.current.cargadorId);
      if (formTarget) {
        const nextForm = { ...formRef.current, cargadorId: formTarget };
        formRef.current = nextForm;
        setForm(nextForm);
      }
    }
    return true;
  };

  const findEmpresaPendingOp = (userId: string, localId: string) =>
    readEmpresaJournal(userId).find(
      (op) => op.userId === userId && op.localId === localId,
    );

  const removeEmpresaPendingOp = (
    userId: string,
    localId: string,
    revision: number,
    kind: EmpresaPendingOp["kind"],
  ): boolean => {
    const journal = readEmpresaJournal(userId);
    const index = journal.findIndex(
      (op) =>
        op.userId === userId &&
        op.localId === localId &&
        op.revision === revision &&
        op.kind === kind,
    );
    if (index < 0) return false;
    journal.splice(index, 1);
    const saved = saveEmpresaPendingOpsForUser(userId, journal);
    if (!saved) setCompanyStorageWarning(true);
    return saved;
  };

  const empresaSessionMatches = async (userId: string): Promise<boolean> => {
    return (await getCurrentUserId()) === userId;
  };

  const toEmpresaWriteFields = (payload: EmpresaPayload) => ({
    nombre: payload.nombre,
    direccion: payload.direccion || null,
    ciudad: payload.ciudad || null,
    codigo_postal: payload.codigoPostal || null,
    provincia: payload.provincia || null,
    pais: payload.pais || null,
    nif: payload.nif || null,
    telefono: payload.telefono || null,
    email: payload.email || null,
    contacto: payload.contacto || null,
    notas: payload.notas || null,
  });

  /**
   * Confirma y retira un borrado pendiente. Solo retira la operación si
   * sigue coincidiendo su revisión y su tipo; si la fila remota ya no
   * existe (antes o tras la llamada) se considera borrada y no es un fallo.
   * Un fallo real conserva la intención pendiente y lanza error.
   */
  const confirmEmpresaDeleteOp = async (
    userId: string,
    localId: string,
    op: EmpresaPendingDeleteOp,
  ): Promise<void> => {
    if (
      !mountedRef.current ||
      companyUserIdRef.current !== userId ||
      !(await empresaSessionMatches(userId))
    ) {
      return;
    }

    const row = await getEmpresaRowByIdForUser(op.targetId, userId);
    if (
      !mountedRef.current ||
      companyUserIdRef.current !== userId ||
      !(await empresaSessionMatches(userId))
    ) {
      return;
    }

    if (row && row.user_id !== userId) {
      throw new Error(
        `No se pudo eliminar la empresa "${op.targetId}": la fila remota pertenece a otra cuenta. Se conserva el borrado pendiente.`,
      );
    }

    if (row) {
      const result = await deleteUserEmpresaHabitual(op.targetId, userId);
      if (
        !mountedRef.current ||
        companyUserIdRef.current !== userId ||
        !(await empresaSessionMatches(userId))
      ) {
        return;
      }
      if (!result.deleted) {
        const after = await getEmpresaRowByIdForUser(op.targetId, userId);
        if (
          !mountedRef.current ||
          companyUserIdRef.current !== userId ||
          !(await empresaSessionMatches(userId))
        ) {
          return;
        }
        if (after) {
          throw new Error(
            `No se pudo confirmar la eliminación de la empresa "${op.targetId}": la fila sigue presente y el servidor no reportó ninguna fila eliminada. Se conserva el borrado pendiente para reintentarlo.`,
          );
        }
      }
    }

    // Evidencia: la fila ya no existe en el servidor (borrada ahora o
    // antes). Se incrementa la versión de mutación para que cualquier carga
    // remota iniciada antes de este momento se descarte y no resucite la
    // empresa (el guardia de versión vive en la carga automática).
    empresaMutationVersionRef.current += 1;
    remoteEmpresaIdsRef.current.delete(op.targetId);
    // Evidencia duradera: esta id ya no está confirmada en el servidor.
    const syncedLoadForDelete = loadEmpresaSyncedIds(userId);
    if (syncedLoadForDelete.invalid) setCompanyStorageWarning(true);
    if (
      !saveEmpresaSyncedIds(
        syncedLoadForDelete.ids.filter((syncedId) => syncedId !== op.targetId),
        userId,
      )
    ) {
      // La fila ya está borrada en el servidor; una evidencia residual se
      // limpia de forma idempotente en la siguiente reconciliación.
      setCompanyStorageWarning(true);
    }

    const removed = removeEmpresaPendingOp(
      userId,
      localId,
      op.revision,
      "delete",
    );
    const remaining = findEmpresaPendingOp(userId, localId);
    if (
      !removed &&
      remaining &&
      remaining.revision === op.revision &&
      remaining.kind === "delete"
    ) {
      throw new Error(
        "La eliminación se confirmó, pero no se pudo retirar su pendiente del almacenamiento local.",
      );
    }
    if (remaining) {
      // Surgió una operación nueva (la empresa se volvió a crear): no se
      // toca la lista local ni se retira la operación posterior.
      return;
    }

    if (companiesRef.current.some((company) => company.id === localId)) {
      const next = companiesRef.current.filter(
        (company) => company.id !== localId,
      );
      if (!persistEmpresaRows(next, userId)) {
        throw new Error(
          "La eliminación se confirmó, pero no se pudo guardar la lista local. Se conserva el estado actual.",
        );
      }
      companiesRef.current = next;
      setCompanies(next);
    }
  };

  const flushEmpresaJournal = async (userId: string): Promise<void> => {
    if (!mountedRef.current || companyUserIdRef.current !== userId) return;
    const localIds = [
      ...new Set(readEmpresaJournal(userId).map((op) => op.localId)),
    ];

    for (const localId of localIds) {
      const op = findEmpresaPendingOp(userId, localId);
      if (!op || !(await empresaSessionMatches(userId))) return;
      if (op.kind === "delete") {
        await confirmEmpresaDeleteOp(userId, localId, op);
        continue;
      }

      let row = await getEmpresaRowByIdForUser(op.targetId, userId);
      if (
        !mountedRef.current ||
        companyUserIdRef.current !== userId ||
        !(await empresaSessionMatches(userId))
      ) {
        return;
      }

      // El diario pudo cambiar durante las consultas anteriores (por
      // ejemplo, un borrado solicitado mientras se leía la fila).
      const pendingBeforeWrite = findEmpresaPendingOp(userId, localId);
      if (pendingBeforeWrite?.kind === "delete") {
        await confirmEmpresaDeleteOp(userId, localId, pendingBeforeWrite);
        continue;
      }

      if (op.kind === "insert") {
        if (!row) {
          const insertPayload = op.insertedPayload ?? op.payload;
          // Evidencia durable del payload que se va a enviar: se guarda
          // antes de llamar al INSERT; si no puede guardarse, no se envía.
          const evidenceJournal = readEmpresaJournal(userId);
          const evidenceIndex = evidenceJournal.findIndex(
            (entry) =>
              entry.userId === userId &&
              entry.localId === localId &&
              entry.targetId === op.targetId,
          );
          if (evidenceIndex < 0) return;
          const evidenceEntry = evidenceJournal[evidenceIndex];
          if (evidenceEntry.kind === "delete") return;
          evidenceJournal[evidenceIndex] = {
            ...evidenceEntry,
            insertedPayload: insertPayload,
            updatedAt: new Date().toISOString(),
          };
          if (!saveEmpresaPendingOpsForUser(userId, evidenceJournal)) {
            setCompanyStorageWarning(true);
            throw new Error(
              `No se pudo registrar la evidencia de inserción de "${op.payload.nombre}". No se envió el INSERT para no dejar la operación sin respaldo recuperable.`,
            );
          }

          try {
            row = await insertUserEmpresaHabitual(
              {
                id: op.targetId,
                user_id: userId,
                ...toEmpresaWriteFields(insertPayload),
              },
              userId,
            );
          } catch (error) {
            if (empresaErrorCode(error) !== "23505") throw error;

            if (
              companyUserIdRef.current !== userId ||
              !(await empresaSessionMatches(userId))
            ) {
              return;
            }

            row = await getEmpresaRowByIdForUser(op.targetId, userId);
            if (!row) throw error;
          }
        }

        // Si el borrado se solicitó mientras el INSERT estaba en curso, la
        // fila recién insertada se elimina ahora mismo (sin publicarla y sin
        // esperar a otra recarga) usando el targetId realmente insertado.
        const pendingAfterInsert = findEmpresaPendingOp(userId, localId);
        if (pendingAfterInsert?.kind === "delete") {
          await confirmEmpresaDeleteOp(userId, localId, pendingAfterInsert);
          continue;
        }

        if (row.user_id !== userId) {
          throw new Error(
            `Conflicto al insertar "${op.payload.nombre}": la fila existente pertenece a otra cuenta. Se conserva el cambio pendiente sin sobrescribirla.`,
          );
        }

        const matchesSentInsertPayload = payloadMatchesEmpresaRow(
          op.payload,
          row,
        );
        const matchesInsertedEvidence =
          op.insertedPayload !== undefined &&
          payloadMatchesEmpresaRow(op.insertedPayload, row);

        if (!matchesSentInsertPayload && !matchesInsertedEvidence) {
          throw new Error(
            `Conflicto al insertar "${op.payload.nombre}": existe una fila con el mismo identificador y datos que no coinciden con lo que se envió ni con el cambio local más reciente. Se conserva el cambio pendiente sin sobrescribirla.`,
          );
        }

        if (!matchesSentInsertPayload && matchesInsertedEvidence) {
          // El INSERT enviado se completó pero el payload local ya cambió:
          // convertir durablemente la operación a update y sincronizarla.
          const conversionJournal = readEmpresaJournal(userId);
          const conversionIndex = conversionJournal.findIndex(
            (entry) =>
              entry.userId === userId &&
              entry.localId === localId &&
              entry.targetId === op.targetId,
          );
          if (conversionIndex < 0) return;
          const conversionEntry = conversionJournal[conversionIndex];
          if (conversionEntry.kind === "delete") return;
          const convertedEntry: EmpresaPendingWriteOp = {
            ...conversionEntry,
            kind: "update",
          };
          conversionJournal[conversionIndex] = convertedEntry;
          if (!saveEmpresaPendingOpsForUser(userId, conversionJournal)) {
            setCompanyStorageWarning(true);
            throw new Error(
              `La inserción de "${op.payload.nombre}" se completó en el servidor, pero no se pudo guardar la transición a actualización pendiente. No se sobrescribe ningún dato y no se declara completada la sincronización.`,
            );
          }
          if (!(await empresaSessionMatches(userId))) return;
          await updateUserEmpresaHabitual(
            op.targetId,
            toEmpresaWriteFields(convertedEntry.payload),
            userId,
          );
        }
      } else {
        if (!row) {
          throw new Error(
            `No se pudo actualizar "${op.payload.nombre}": la empresa ya no existe en el servidor. Se conserva el cambio pendiente y no se recrea automáticamente.`,
          );
        }

        if (!payloadMatchesEmpresaRow(op.payload, row)) {
          await updateUserEmpresaHabitual(
            op.targetId,
            toEmpresaWriteFields(op.payload),
            userId,
          );
        }
      }

      const latestJournal = readEmpresaJournal(userId);
      const latestIndex = latestJournal.findIndex(
        (entry) =>
          entry.userId === userId &&
          entry.localId === localId &&
          entry.targetId === op.targetId,
      );
      const latestOp =
        latestIndex >= 0 ? latestJournal[latestIndex] : undefined;
      if (latestOp?.kind === "delete") {
        // Mientras se confirmaba esta escritura se solicitó un borrado:
        // prevalece el borrado y se procesa aquí mismo.
        await confirmEmpresaDeleteOp(userId, localId, latestOp);
        continue;
      }
      const latestPayload = latestOp?.payload ?? op.payload;

      if (
        !mountedRef.current ||
        companyUserIdRef.current !== userId ||
        !(await empresaSessionMatches(userId))
      ) {
        return;
      }

      const confirmed = await getEmpresaRowByIdForUser(op.targetId, userId);
      if (
        !confirmed ||
        confirmed.user_id !== userId ||
        !(
          payloadMatchesEmpresaRow(op.payload, confirmed) ||
          payloadMatchesEmpresaRow(latestPayload, confirmed) ||
          (op.insertedPayload !== undefined &&
            payloadMatchesEmpresaRow(op.insertedPayload, confirmed))
        )
      ) {
        throw new Error(
          `No se pudo confirmar la revisión ${op.revision} de "${op.payload.nombre}".`,
        );
      }
      if (!(await empresaSessionMatches(userId))) return;

      if (!mountedRef.current || companyUserIdRef.current !== userId) {
        return;
      }
      empresaMutationVersionRef.current += 1;
      remoteEmpresaIdsRef.current.add(confirmed.id);
      // Evidencia duradera de que esta fila está confirmada en el servidor.
      const syncedLoadForConfirm = loadEmpresaSyncedIds(userId);
      if (syncedLoadForConfirm.invalid) setCompanyStorageWarning(true);
      if (
        !saveEmpresaSyncedIds(
          [...syncedLoadForConfirm.ids, confirmed.id],
          userId,
        )
      ) {
        // Auto-sanable: la próxima lectura remota observa esta id y la
        // incorpora de nuevo a la evidencia.
        setCompanyStorageWarning(true);
      }

      if (op.kind === "insert" && latestOp && latestOp.revision > op.revision) {
        // Releer el diario justo antes de escribir para no pisar una
        // edición posterior con datos obsoletos.
        const convertJournal = readEmpresaJournal(userId);
        const convertIndex = convertJournal.findIndex(
          (entry) =>
            entry.userId === userId &&
            entry.localId === localId &&
            entry.targetId === op.targetId,
        );
        if (
          convertIndex >= 0 &&
          convertJournal[convertIndex].kind !== "delete"
        ) {
          convertJournal[convertIndex] = {
            ...convertJournal[convertIndex],
            kind: "update",
          };

          if (!saveEmpresaPendingOpsForUser(userId, convertJournal)) {
            setCompanyStorageWarning(true);
            throw new Error(
              `La inserción de "${op.payload.nombre}" se confirmó, pero no se pudo guardar la edición posterior como actualización pendiente. No se declara completada la sincronización.`,
            );
          }
        }
      } else {
        // Se retira únicamente la entrada que coincide con la revisión
        // confirmada y que sigue siendo una escritura: si el diario cambió a
        // un borrado (misma o mayor revisión), se conserva y se procesa al
        // final de esta iteración.
        const currentEntry = findEmpresaPendingOp(userId, localId);
        let removed = false;
        if (
          currentEntry &&
          currentEntry.revision === op.revision &&
          currentEntry.kind !== "delete"
        ) {
          removed = removeEmpresaPendingOp(
            userId,
            localId,
            op.revision,
            currentEntry.kind,
          );
        }

        const remainingOp = findEmpresaPendingOp(userId, localId);
        if (
          !removed &&
          remainingOp?.revision === op.revision &&
          remainingOp.kind !== "delete"
        ) {
          throw new Error(
            `La escritura de "${op.payload.nombre}" se confirmó, pero no se pudo retirar su pendiente del almacenamiento local.`,
          );
        }
      }
      const current = companiesRef.current.find(
        (company) => company.id === op.localId,
      );
      if (
        current &&
        empresaPayloadsEqual(empresaPayloadFrom(current), op.payload)
      ) {
        const synced = mapSupabaseEmpresaHabitualToLocal(confirmed);
        const next = companiesRef.current.map((company) =>
          company.id === op.localId ? { ...company, ...synced } : company,
        );
        if (!persistEmpresaRows(next, userId)) {
          throw new Error("La escritura remota se confirmó, pero no se pudo guardar la lista local. Se conserva la lista actual.");
        }
        companiesRef.current = next;
        setCompanies(next);
      }

      // Si durante esta iteración se sustituyó la operación por un borrado
      // (p. ej. edición en vuelo seguida de borrado), se procesa aquí mismo
      // sin esperar a una recarga.
      const pendingAfterSync = findEmpresaPendingOp(userId, localId);
      if (pendingAfterSync?.kind === "delete") {
        await confirmEmpresaDeleteOp(userId, localId, pendingAfterSync);
      }
    }
    if (await empresaSessionMatches(userId)) {
      const remaining = readEmpresaJournal(userId);
      setCompanySyncNotice(composeCompanySyncNotice(userId));
      if (remaining.length === 0) setCompanyUpdateError("");
    }
  };

  const scheduleEmpresaFlush = (userId: string): Promise<void> => {
    const task = empresaQueueRef.current.then(() =>
      flushEmpresaJournal(userId),
    );
    empresaQueueRef.current = task.catch((error: unknown) => {
      if (!mountedRef.current || companyUserIdRef.current !== userId) return;
      console.error(
        "No se pudieron sincronizar las empresas habituales. Los cambios siguen pendientes localmente.",
        error,
      );
      setCompanyUpdateError(
        `No se pudieron sincronizar las empresas habituales. Los cambios siguen pendientes localmente. ${empresaErrorMessage(error)}`,
      );
      setCompanySyncNotice(composeCompanySyncNotice(userId));
    });
    return task;
  };

  const applyRemoteEmpresaRows = async (
    remoteRows: EmpresaHabitual[],
    userId: string,
    previousSyncedIds: ReadonlySet<string>,
  ): Promise<void> => {
    if (companyUserIdRef.current !== userId) return;
    // `previousSyncedIds` es el snapshot durable leído ANTES de la consulta
    // remota: con él (nunca con los ids recién recibidos) se detectan
    // ausencias. La lectura paginada NO es una instantánea transaccional:
    // por eso cada candidato a exclusión se confirma además de forma
    // individual por id + usuario esperado antes de retirarlo.
    const merged = mergeEmpresaState(
      companiesRef.current,
      remoteRows,
      readEmpresaJournal(userId),
      userId,
      previousSyncedIds,
    );
    if (!applyEmpresaIdRemaps(merged.remaps, userId)) {
      // Las evidencias del remapeo no pudieron guardarse: no se aplica la
      // fusión para no dejar referencias inconsistentes.
      setCompanyLoadError(
        "No se pudieron guardar las evidencias de identificadores de algunas empresas locales. La lista remota no se aplicó. Revisa el almacenamiento del navegador.",
      );
      return;
    }

    // Confirmación individual SOLO de los candidatos a exclusión (nunca de
    // todas las empresas). Si la comprobación falla o la sesión/versión
    // cambian, no se retira la fila ni se publica un resultado antiguo.
    const mutationVersionBeforeChecks = empresaMutationVersionRef.current;
    const stillCurrent = async (): Promise<boolean> => {
      const refsMatch = (): boolean =>
        mountedRef.current &&
        companyUserIdRef.current === userId &&
        empresaMutationVersionRef.current === mutationVersionBeforeChecks;
      if (!refsMatch()) return false;
      const sessionMatches = await empresaSessionMatches(userId);
      return sessionMatches && refsMatch();
    };

    const confirmedStaleIds: string[] = [];
    const restoredRows: EmpresaHabitual[] = [];

    for (const staleId of merged.staleConfirmedIds) {
      if (!(await stillCurrent())) return;
      if (!isUuid(staleId)) {
        const localOnly = companiesRef.current.find(
          (item) => item.id === staleId,
        );
        if (localOnly) restoredRows.push(localOnly);
        continue;
      }
      let remoteRow = null;
      let checkFailed = false;
      try {
        remoteRow = await getEmpresaRowByIdForUser(staleId, userId);
      } catch {
        // Comprobación fallida: se conserva la copia local y su evidencia.
        checkFailed = true;
      }
      if (!(await stillCurrent())) return;
      const localRow = companiesRef.current.find(
        (item) => item.id === staleId,
      );
      if (checkFailed) {
        if (localRow) restoredRows.push(localRow);
        continue;
      }
      if (remoteRow) {
        // La fila sigue existiendo: se conserva y se incorpora su versión
        // vigente en lugar de retirarla por una omisión de la lista.
        restoredRows.push(
          localRow
            ? { ...localRow, ...mapSupabaseEmpresaHabitualToLocal(remoteRow) }
            : mapSupabaseEmpresaHabitualToLocal(remoteRow),
        );
        continue;
      }
      confirmedStaleIds.push(staleId);
    }

    if (!(await stillCurrent())) return;

    const reconciledRows = [...merged.rows, ...restoredRows];
    // Orden estricto: lista reconciliada → evidencia → publicación.
    if (!persistEmpresaRows(reconciledRows, userId)) {
      setCompanyLoadError("No se pudo guardar la lista fusionada. La lista remota no se publicó.");
      return;
    }
    const observedIds = remoteRows.map((item) => item.id);
    const nextSynced = nextEmpresaSyncedIds(
      previousSyncedIds,
      observedIds,
      reconciledRows,
      confirmedStaleIds,
    );
    if (!saveEmpresaSyncedIds(nextSynced, userId)) {
      // La lista ya quedó guardada sin las filas obsoletas; la evidencia no.
      // No se publica ni se anuncia completada: el próximo intento recalcula
      // desde la evidencia anterior (idempotente, sin reintroducir filas).
      setCompanyStorageWarning(true);
      setCompanyLoadError(
        "La lista reconciliada se guardó, pero no se pudo persistir la evidencia de sincronización. La reconciliación no se da por completada; se reintentará en la próxima lectura sin reintroducir empresas eliminadas.",
      );
      return;
    }
    empresaMergeAmbiguityRef.current = merged.ambiguous;
    remoteEmpresaIdsRef.current = new Set(observedIds);
    companiesRef.current = reconciledRows;
    setCompanies(reconciledRows);
    companyUnsyncedRowsRef.current = merged.unsyncedLocalRows;
    setCompanyUnsyncedRows(merged.unsyncedLocalRows);
    setCompanyLoadError("");
    setCompanySyncNotice(composeCompanySyncNotice(userId));
  };

  /**
   * Elimina EXCLUSIVAMENTE la copia local de una empresa sin confirmación
   * remota, tras comprobar con la lectura completa vigente que su id no
   * existe en el servidor y que no tiene operaciones pendientes. No crea
   * operaciones en el diario ni envía ningún DELETE remoto. Si la sesión,
   * la versión de mutación o las condiciones cambian, se vuelve a comprobar
   * y se cancela.
   */
  const removeLocalUnsyncedCopy = async (
    row: EmpresaHabitual,
  ): Promise<void> => {
    const userId = companyUserIdRef.current;
    if (!userId) {
      setCompanyUpdateError(
        "Inicia sesión para revisar las copias locales de empresas.",
      );
      return;
    }
    const versionAtStart = empresaMutationVersionRef.current;
    setCompanyUpdateError("");

    const stillValid = async (): Promise<boolean> => {
      if (
        !mountedRef.current ||
        companyUserIdRef.current !== userId ||
        empresaMutationVersionRef.current !== versionAtStart
      ) {
        return false;
      }
      const sessionMatches = await empresaSessionMatches(userId);
      return (
        sessionMatches &&
        mountedRef.current &&
        companyUserIdRef.current === userId &&
        empresaMutationVersionRef.current === versionAtStart
      );
    };

    let remoteIds: Set<string>;
    try {
      const remoteRows = await listUserEmpresasHabituales();
      remoteIds = new Set(remoteRows.map((remote) => remote.id));
    } catch (error) {
      setCompanyUpdateError(
        `No se pudo verificar la copia local contra el servidor; no se eliminó nada. ${empresaErrorMessage(error)}`,
      );
      return;
    }

    let verificationId = row.id;
    const storedIdMap = loadEmpresaIdMap(userId);
    const visitedIds = new Set<string>();
    while (
      storedIdMap[verificationId] &&
      storedIdMap[verificationId] !== verificationId &&
      !visitedIds.has(verificationId)
    ) {
      visitedIds.add(verificationId);
      verificationId = storedIdMap[verificationId];
    }

    // Confirmación individual decisiva: una omisión de la lista paginada no
    // habilita esta acción; la ausencia se verifica por id + usuario.
    let individualRow = null;
    let individualCheckError: unknown = null;
    if (isUuid(verificationId)) {
      try {
        individualRow = await getEmpresaRowByIdForUser(verificationId, userId);
      } catch (error) {
        individualCheckError = error;
      }
    }

    if (!(await stillValid())) {
      setCompanyUpdateError(
        "El estado cambió durante la comprobación; no se eliminó ninguna copia local. Vuelve a intentarlo.",
      );
      return;
    }
    if (individualCheckError !== null) {
      setCompanyUpdateError(
        `No se pudo confirmar individualmente la empresa con id ${row.id}; no se eliminó nada. ${empresaErrorMessage(individualCheckError)}`,
      );
      return;
    }
    if (individualRow) {
      setCompanyUpdateError(
        `La empresa con id ${row.id} existe en el servidor según la comprobación individual: no es una copia local y no se ha eliminado nada.`,
      );
      return;
    }
    if (remoteIds.has(verificationId)) {
      setCompanyUpdateError(
        `La empresa con id ${row.id} existe en el servidor según la lectura vigente: no es una copia local y no se ha eliminado nada.`,
      );
      return;
    }
    if (
      readEmpresaJournal(userId).some(
        (op) =>
          op.localId === row.id ||
          op.targetId === row.id ||
          op.targetId === verificationId,
      )
    ) {
      setCompanyUpdateError(
        `La empresa con id ${row.id} tiene operaciones pendientes; no se ha eliminado nada.`,
      );
      return;
    }

    if (
      !window.confirm(
        `¿Descartar la copia local de "${row.nombre}" (id ${row.id})? No se enviará ninguna eliminación al servidor.`,
      )
    ) {
      return;
    }

    if (!(await stillValid())) {
      setCompanyUpdateError(
        "El estado cambió tras confirmar; no se eliminó ninguna copia local.",
      );
      return;
    }

    const next = companiesRef.current.filter(
      (company) => company.id !== row.id,
    );
    if (next.length === companiesRef.current.length) {
      const remaining = companyUnsyncedRowsRef.current.filter(
        (item) => item.id !== row.id,
      );
      companyUnsyncedRowsRef.current = remaining;
      setCompanyUnsyncedRows(remaining);
      setCompanySyncNotice(composeCompanySyncNotice(userId));
      return;
    }
    if (!persistEmpresaRows(next, userId)) {
      setCompanyUpdateError(
        "No se pudo guardar la lista local; la copia se conserva sin cambios.",
      );
      return;
    }
    const syncedLoad = loadEmpresaSyncedIds(userId);
    if (syncedLoad.invalid) setCompanyStorageWarning(true);
    if (
      syncedLoad.ids.includes(row.id) &&
      !saveEmpresaSyncedIds(
        syncedLoad.ids.filter((syncedId) => syncedId !== row.id),
        userId,
      )
    ) {
      setCompanyStorageWarning(true);
    }
    empresaMutationVersionRef.current += 1;
    companiesRef.current = next;
    setCompanies(next);
    const remaining = companyUnsyncedRowsRef.current.filter(
      (item) => item.id !== row.id,
    );
    companyUnsyncedRowsRef.current = remaining;
    setCompanyUnsyncedRows(remaining);
    setCompanySyncNotice(composeCompanySyncNotice(userId));
  };

  const uploadLocalUnsyncedCopy = async (
    row: EmpresaHabitual,
  ): Promise<void> => {
    const userId = companyUserIdRef.current;
    if (!userId || !(await empresaSessionMatches(userId))) {
      setCompanyUpdateError("Inicia sesión con la cuenta propietaria para subir esta empresa.");
      return;
    }
    const saved = await updateCompanies(companiesRef.current, [row.id]);
    if (!saved || companyUserIdRef.current !== userId || !(await empresaSessionMatches(userId))) return;

    let targetId = row.id;
    const idMap = loadEmpresaIdMap(userId);
    const visited = new Set<string>();
    while (idMap[targetId] && idMap[targetId] !== targetId && !visited.has(targetId)) {
      visited.add(targetId);
      targetId = idMap[targetId];
    }
    const currentRow = companiesRef.current.find((item) => item.id === targetId);
    if (!currentRow) {
      setCompanyUpdateError("No se encontró la empresa local después de preparar la subida; sigue pendiente de revisión.");
      return;
    }

    try {
      const remoteRows = await listUserEmpresasHabituales();
      if (!(await empresaSessionMatches(userId)) || companyUserIdRef.current !== userId) return;
      const confirmed = remoteRows.some(
        (remote) => remote.id === currentRow.id && payloadMatchesEmpresaRow(empresaPayloadFrom(currentRow), remote),
      );
      if (!confirmed) {
        setCompanyUpdateError(`No se pudo confirmar la subida de "${row.nombre}". Se conserva en la lista de revisión.`);
        return;
      }
      remoteEmpresaIdsRef.current.add(currentRow.id);
      const syncedIds = loadEmpresaSyncedIds(userId);
      if (!saveEmpresaSyncedIds([...syncedIds.ids.filter((id) => id !== row.id), currentRow.id], userId)) {
        setCompanyStorageWarning(true);
      }
      const remaining = companyUnsyncedRowsRef.current.filter((item) => item.id !== row.id);
      companyUnsyncedRowsRef.current = remaining;
      setCompanyUnsyncedRows(remaining);
      setCompanySyncNotice(composeCompanySyncNotice(userId));
      setCompanyUpdateError("");
    } catch (error) {
      setCompanyUpdateError(`No se pudo confirmar la subida de "${row.nombre}". Sigue pendiente de revisión. ${empresaErrorMessage(error)}`);
    }
  };

  useEffect(() => {
    let active = true;
    let initialized = false;
    let loadVersion = 0;

    const loadForUser = (sessionUserId: string | null) => {
      if (initialized && companyUserIdRef.current === sessionUserId) return;
      initialized = true;
      const version = ++loadVersion;
      companyUserIdRef.current = sessionUserId;
      remoteEmpresaIdsRef.current = new Set();
      empresaMergeAmbiguityRef.current = false;
      // La revisión de copias sin confirmación pertenece a la cuenta anterior.
      companyUnsyncedRowsRef.current = [];
      setCompanyUnsyncedRows([]);
      setCompanyLoadError("");
      setCompanyUpdateError("");

      const local = loadEmpresas(sessionUserId ?? undefined);
      if (local.invalid) setCompanyStorageWarning(true);
      companiesRef.current = local.items;
      setCompanies(local.items);

      if (sessionUserId) {
        const storedMap = loadEmpresaIdMap(sessionUserId);
        const storedRemaps: { from: string; to: string }[] = [];
        for (const from of Object.keys(storedMap)) {
          let to = from;
          const visited = new Set<string>();
          while (storedMap[to] && storedMap[to] !== to) {
            if (visited.has(to)) {
              setCompanyLoadError("El mapa de empresas contiene un ciclo. Se conserva el respaldo y se detiene la sincronización automática.");
              return;
            }
            visited.add(to);
            to = storedMap[to];
          }
          if (to !== from) storedRemaps.push({ from, to });
        }
        if (!applyEmpresaIdRemaps(storedRemaps, sessionUserId)) {
          setCompanyLoadError("No se pudo recuperar el remapeo local. Se conserva el respaldo y se detiene la sincronización automática.");
          return;
        }
        local.items = companiesRef.current;
      }

      const pendingOps = sessionUserId
        ? readEmpresaJournal(sessionUserId).filter(
            (op) => op.userId === sessionUserId,
          )
        : [];

      const recoveredById = new Map<string, EmpresaHabitual>(
        local.items.map((company) => [company.id, company]),
      );

      const latestPendingById = new Map<string, EmpresaPendingOp>();

      for (const op of pendingOps) {
        const previousOp = latestPendingById.get(op.localId);

        if (!previousOp || op.revision > previousOp.revision) {
          latestPendingById.set(op.localId, op);
        }
      }

      for (const op of latestPendingById.values()) {
        if (op.kind === "delete") {
          // Un borrado pendiente no puede resucitar la fila: se elimina de
          // la recuperación en lugar de reconstruirla desde un payload.
          recoveredById.delete(op.localId);
          if (op.targetId !== op.localId) recoveredById.delete(op.targetId);
          continue;
        }

        const existing = recoveredById.get(op.localId);

        recoveredById.set(op.localId, {
          ...existing,
          ...op.payload,
          id: op.localId,
          createdAt: existing?.createdAt ?? op.createdAt,
          updatedAt: op.updatedAt,
        });
      }

      const recoveredRows = [...recoveredById.values()];

      companiesRef.current = recoveredRows;
      setCompanies(recoveredRows);

      if (sessionUserId && pendingOps.length > 0 &&
          !persistEmpresaRows(recoveredRows, sessionUserId)) {
        setCompanyLoadError("No se pudo guardar la lista recuperada del diario. Se conserva la evidencia y no se inicia la sincronización automática.");
        return;
      }

      setCompanySyncNotice(
        sessionUserId
          ? composeCompanySyncNotice(sessionUserId)
          : local.items.length > 0
            ? "Los cambios locales de empresas todavía no están asociados a una cuenta."
            : "",
      );

      if (!sessionUserId) return;
      void (async () => {
        try {
          await scheduleEmpresaFlush(sessionUserId);
          if (
            !active ||
            version !== loadVersion ||
            !(await empresaSessionMatches(sessionUserId))
          ) {
            return;
          }

          const mutationVersionAtRequest = empresaMutationVersionRef.current;

          // Evidencia durable leída ANTES de la consulta remota: con ella se
          // detectarán ausencias en la reconciliación.
          const syncedSnapshotLoad = loadEmpresaSyncedIds(sessionUserId);
          if (syncedSnapshotLoad.invalid) setCompanyStorageWarning(true);
          const syncedSnapshot = new Set(syncedSnapshotLoad.ids);

          const rows = await listUserEmpresasHabituales();
          const sessionStillMatches =
            await empresaSessionMatches(sessionUserId);

          if (
            !active ||
            version !== loadVersion ||
            companyUserIdRef.current !== sessionUserId ||
            !sessionStillMatches
          ) {
            return;
          }

          if (mutationVersionAtRequest !== empresaMutationVersionRef.current) {
            setCompanyLoadError(
              "La carga remota coincidió con cambios de empresas y se descartó para no sobrescribirlos. Se conserva la lista actual; queda pendiente actualizar la lista remota.",
            );
            return;
          }

          await applyRemoteEmpresaRows(
            rows.map(mapSupabaseEmpresaHabitualToLocal),
            sessionUserId,
            syncedSnapshot,
          );
        } catch (error) {
          if (!active || version !== loadVersion) return;
          console.error(
            "No se pudieron cargar las empresas habituales desde Supabase. Se mantiene el respaldo local.",
            error,
          );
          setCompanyLoadError(
            `No se pudieron cargar las empresas habituales desde Supabase. Se muestra el respaldo local. ${empresaErrorMessage(error)}`,
          );
        }
      })();
    };

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      loadForUser(session?.user.id ?? null);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!sessionUserId) return;
    try {
      localStorage.setItem(
        userStorageKey(MATRICULAS_STORAGE_KEY, sessionUserId),
        JSON.stringify(plates),
      );
    } catch {
      setPlateStorageWarning(true);
    }
  }, [plates, sessionUserId]);

  useLayoutEffect(() => {
    if (transportistaCatalogUserRef.current !== sessionUserId) {
      transportistaCatalogUserRef.current = sessionUserId;
      const localLoad = sessionUserId
        ? loadTransportistas(sessionUserId)
        : { items: [], invalid: false };
      const localDefault = localLoad.items.find(
        (item) => item.esPredeterminado,
      );
      publishTransportistaCatalog(
        sessionUserId ?? null,
        localLoad.items,
        true,
      );
      pendingTransportistaDeletesRef.current = sessionUserId
        ? loadPendingTransportistaDeletes(sessionUserId)
        : [];
      transportistaDeleteTokenRef.current = Math.max(
        0,
        ...pendingTransportistaDeletesRef.current.map((item) => item.token),
      );
      setTransportistaStorageWarning(localLoad.invalid);
      setHasPendingTransportistaChanges(
        Boolean(
          sessionUserId &&
            (pendingTransportistaDeletesRef.current.length > 0 ||
              loadTransportistaPendingSync(sessionUserId)),
        ),
      );
      if (formModeRef.current === "new") {
        const nextForm = createEmptyForm(localDefault);
        formRef.current = nextForm;
        setForm(nextForm);
      } else {
        const nextForm = clearTransportistaFields(formRef.current);
        formRef.current = nextForm;
        setForm(nextForm);
      }
      editedFieldsRef.current.clear();
      manuallyEditedFieldsRef.current.clear();
      setTransportistaQuery(
        formModeRef.current === "new" ? localDefault?.nombre ?? "" : "",
      );

      bulkTransportistaTouchedRef.current = false;
      const nextBulkCommon = clearTransportistaFields(bulkCommonRef.current);
      if (bulkPanelOpenRef.current && localDefault) {
        Object.assign(
          nextBulkCommon,
          selectTransportistaFields(
            transportistaFieldsFromDeCA(nextBulkCommon),
            localDefault,
          ),
        );
      }
      bulkCommonRef.current = nextBulkCommon;
      setBulkCommon(nextBulkCommon);
      setBulkOpenSuggestion(null);
    }
    if (!sessionUserId) {
      setTransportistaRemoteLoading(false);
      return;
    }
    let active = true;
    const version = ++transportistaRemoteLoadVersionRef.current;
    setTransportistaLoadError("");
    setTransportistaRemoteLoading(true);

    const loadRemoteTransportistas = async () => {
      try {
        const { activeRows: rows, deletedLocalIds } =
          await loadUserTransportistasWithTombstones();
        if (
          !active ||
          version !== transportistaRemoteLoadVersionRef.current ||
          sessionUserIdRef.current !== sessionUserId
        ) {
          return;
        }

        const pendingIds = new Set(
          pendingTransportistaDeletesRef.current.map((item) => item.id),
        );
        const remoteItems = rows
          .map(mapSupabaseTransportistaHabitualToLocal)
          .filter((item) => !pendingIds.has(item.id));
        const normalized = mergeTransportistaCatalog(
          transportistasRef.current,
          remoteItems,
          deletedLocalIds,
          [...pendingIds],
          transportistaSyncEnabledRef.current,
        );
        if (
          !publishTransportistaCatalog(sessionUserId, normalized)
        ) {
          return;
        }
        const hasLocalPending =
          pendingTransportistaDeletesRef.current.length > 0 ||
          loadTransportistaPendingSync(sessionUserId);

        setHasPendingTransportistaChanges(hasLocalPending);
        setTransportistaRemoteLoading(false);

        const defaultTransportista = normalized.find(
          (item) => item.esPredeterminado,
        );
        if (!defaultTransportista) return;

        const carrierFields = [
          "transportista",
          "transportistaId",
          "transportistaNif",
          "transportistaDireccion",
          "transportistaCiudad",
          "transportistaCodigoPostal",
          "transportistaProvincia",
          "transportistaPais",
          "transportistaTelefono",
          "transportistaEmail",
          "transportistaNotas",
        ] as const;
        const formCarrierEdited = carrierFields.some((field) =>
          editedFieldsRef.current.has(field),
        );
        const currentForm = formRef.current;
        const currentFormCarrierIsEmpty = carrierFields.every(
          (field) => !currentForm[field]?.trim(),
        );
        if (
          formModeRef.current === "new" &&
          selectedIdRef.current === null &&
          sessionUserIdRef.current === sessionUserId &&
          !formCarrierEdited &&
          currentFormCarrierIsEmpty
        ) {
          const nextForm = {
            ...currentForm,
            ...selectTransportistaFields(
              transportistaFieldsFromDeCA(currentForm),
              defaultTransportista,
            ),
          };
          formRef.current = nextForm;
          setForm(nextForm);
          setTransportistaQuery(defaultTransportista.nombre);
        }

        const currentBulkCommon = bulkCommonRef.current;
        const currentBulkCarrier = transportistaFieldsFromDeCA(
          currentBulkCommon,
        );
        const bulkCarrierIsEmpty = Object.values(currentBulkCarrier).every(
          (value) => !value?.trim(),
        );
        const bulkHasSavedLines = Object.values(bulkResultsRef.current).some(
          (result) => result.saved,
        );
        if (
          bulkPanelOpenRef.current &&
          !bulkTransportistaTouchedRef.current &&
          !bulkHasSavedLines &&
          bulkCarrierIsEmpty
        ) {
          const nextBulkCommon = {
            ...currentBulkCommon,
            ...selectTransportistaFields(
              currentBulkCarrier,
              defaultTransportista,
            ),
          };
          bulkCommonRef.current = nextBulkCommon;
          setBulkCommon(nextBulkCommon);
        }
      } catch (error) {
        if (
          !active ||
          version !== transportistaRemoteLoadVersionRef.current ||
          sessionUserIdRef.current !== sessionUserId
        ) {
          return;
        }
        const details = error instanceof Error ? ` ${error.message}` : "";
        setTransportistaLoadError(
          `No se pudieron cargar los transportistas remotos. Se conserva el catálogo local.${details}`,
        );
        setTransportistaRemoteLoading(false);
      }
    };

    void loadRemoteTransportistas();
    return () => {
      active = false;
    };
  }, [sessionUserId]);

  const selectedDeCA = decas.find((deca) => deca.id === selectedId);
  const addDeCAToRoutes = async (
    deca: DeCA,
  ): Promise<DeCABulkRouteAddItemResult> => {
    if (deca.estado !== "EMITIDO") {
      return {
        status: "failed",
        message: "Solo se pueden añadir DeCAs emitidos a Rutas.",
      };
    }
    if (isDeCAInRoutes(deca.id)) return { status: "already-in-routes" };
    if (addingDeCAIdsRef.current.has(deca.id)) {
      return { status: "in-progress" };
    }

    addingDeCAIdsRef.current.add(deca.id);
    setAddingDeCAIds((current) => [...current, deca.id]);
    setRouteAddMessages((current) => {
      const next = { ...current };
      delete next[deca.id];
      return next;
    });

    try {
      const result = await onAddToRoutes(deca);
      switch (result.status) {
        case "added":
          setRouteAddMessages((current) => ({
            ...current,
            [deca.id]: {
              kind: result.coordinatesAvailable ? "success" : "warning",
              text: result.coordinatesAvailable
                ? "Añadido a Rutas."
                : "Añadido a Rutas sin ubicación en el mapa. Revisa la dirección del destinatario.",
            },
          }));
          break;
        case "already-in-routes":
        case "in-progress":
          setRouteAddMessages((current) => {
            const next = { ...current };
            delete next[deca.id];
            return next;
          });
          break;
      }
      return result;
    } catch (error) {
      setRouteAddMessages((current) => ({
        ...current,
        [deca.id]: {
          kind: "error",
          text: "No se pudo añadir a Rutas. Inténtalo de nuevo.",
        },
      }));
      return {
        status: "failed",
        message:
          error instanceof Error
            ? error.message
            : "No se pudo añadir a Rutas.",
      };
    } finally {
      addingDeCAIdsRef.current.delete(deca.id);
      setAddingDeCAIds((current) => current.filter((id) => id !== deca.id));
    }
  };
  const isSelectedDeCADraft =
    selectedDeCA?.estado === "borrador" || selectedDeCA?.estado === "BORRADOR";

  const findCompany = (name: string) => {
    const normalizedName = normalizeRecipientText(name);
    return companies.find(
      (company) => normalizeRecipientText(company.nombre) === normalizedName,
    );
  };

  const loadPdfCompanies = async (deca: DeCA) => {
    const [cargador, destinatario] = await Promise.all([
      loadUserEmpresaHabitualForDeCA(
        deca.cargadorId,
        deca.cargadorNif,
        deca.cargador,
      ),
      loadUserEmpresaHabitualForDeCA(
        undefined,
        deca.destinatarioNif,
        deca.destinatario,
        "destinatario",
      ),
    ]);
    return { cargador, destinatario };
  };

  const integrateRemoteDeCA = (row: DecaRow) => {
    const remoteDeCA = mapSupabaseDecaToLocal(row);
    setDecas((current) => {
      const index = current.findIndex((deca) => deca.id === row.id);
      if (index === -1) return [...current, remoteDeCA];

      const localDeCA = current[index];
      const merged = [...current];
      merged[index] = {
        ...localDeCA,
        ...remoteDeCA,
        fotoAlbaran: localDeCA.fotoAlbaran,
        nombreFotoAlbaran: localDeCA.nombreFotoAlbaran,
        pesoOBultos: localDeCA.pesoOBultos,
        documentoId: localDeCA.documentoId,
        pdfGeneradoEn: localDeCA.pdfGeneradoEn,
        driveFileId: localDeCA.driveFileId,
        driveFileUrl: localDeCA.driveFileUrl,
        driveFileNombre: localDeCA.driveFileNombre,
        driveSubidoEn: localDeCA.driveSubidoEn,
      };
      return merged;
    });
  };

  const processDeCAEmission = async (
    decaId: string,
    quiet = false,
  ): Promise<DeCAEmissionOutcome> => {
    recoveredEmissionIdsRef.current.add(decaId);
    const result = await emitDeCA(decaId, {
      expectedUserId: sessionUserIdRef.current,
      gate: emissionReservationGateRef.current,
      getCurrentUserId,
      readRemoteDeCA: getUserDecaById,
      resolveCarrier: (row) => {
        const deca = mapSupabaseDecaToLocal(row);
        return loadUserEmpresaHabitualForDeCA(
          deca.cargadorId,
          deca.cargadorNif,
          deca.cargador,
        );
      },
      resolveRecipient: (row) => {
        const deca = mapSupabaseDecaToLocal(row);
        return loadUserEmpresaHabitualForDeCA(
          undefined,
          deca.destinatarioNif,
          deca.destinatario,
          "destinatario",
        );
      },
      validate: validateDeCAForEmission,
      reserve: reserveUserDecaEmission,
      getPdfLocation: getOfficialDeCAPdfLocation,
      generatePdf: generateOfficialDeCAPdf,
      calculateSha256: calculateBlobSha256,
      uploadPdf: uploadOfficialDeCAPdf,
      finalize: finalizeUserDecaEmission,
      recordFailure: recordUserDecaEmissionFailure,
      mapToLocal: mapSupabaseDecaToLocal,
      isCurrent: (lease, userId) =>
        mountedRef.current &&
        emissionReservationGateRef.current.isCurrent(lease) &&
        sessionUserIdRef.current === userId,
    });

    if (result.row) integrateRemoteDeCA(result.row);
    if (!quiet && selectedIdRef.current === decaId) {
      setEmissionAction(result.status === "emitted" ? "success" : "error");
      setEmissionMessage(result.message);
    }
    return result;
  };

  const handleEmitSelectedDeCA = async () => {
    if (
      !selectedDeCA ||
      (!isSelectedDeCADraft && selectedDeCA.estado !== "EMITIENDO") ||
      bulkEmissionGateRef.current.isLocked ||
      bulkRouteAddGateRef.current.isLocked ||
      emissionAction === "reserving" ||
      transportistaCatalogLoading
    ) {
      return;
    }
    const deca = selectedDeCA;
    if (
      !window.confirm(
        deca.estado === "EMITIENDO"
          ? "¿Reanudar la emisión pendiente? Se comprobará primero el estado remoto para evitar duplicados."
          : "¿Emitir este DeCA ahora? Se reservará, generará y subirá el PDF oficial en una sola acción.",
      )
    ) {
      return;
    }
    setEmissionAction("reserving");
    setEmissionMessage("");
    await processDeCAEmission(deca.id);
  };

  useEffect(() => {
    if (remoteLoading || remoteError || transportistaCatalogLoading) return;
    const pending = decas.filter(
      (deca) =>
        deca.estado === "EMITIENDO" &&
        !recoveredEmissionIdsRef.current.has(deca.id),
    );
    for (const deca of pending) {
      recoveredEmissionIdsRef.current.add(deca.id);
    }
    void runDeCAEmissionBatch(
      pending.map((deca) => deca.id),
      (id) => processDeCAEmission(id, true),
    );
  }, [decas, remoteLoading, remoteError, transportistaCatalogLoading]);

  const reserveSelectedDeCAEmission = async () => {
    if (
      !selectedDeCA ||
      !isSelectedDeCADraft ||
      emissionAction === "reserving" ||
      transportistaCatalogLoading
    )
      return;

    const decaId = selectedDeCA.id;
    const lease = emissionReservationGateRef.current.acquire(decaId);
    if (!lease) return;

    const expectedUserId = sessionUserIdRef.current;
    let handled = false;
    const isCurrentOperation = () =>
      Boolean(
        expectedUserId &&
          mountedRef.current &&
          emissionReservationGateRef.current.isCurrent(lease) &&
          selectedIdRef.current === decaId &&
          sessionUserIdRef.current === expectedUserId,
      );

    setEmissionAction("reserving");
    setEmissionMessage("");
    try {
      if (!expectedUserId) {
        setEmissionAction("error");
        setEmissionMessage(
          "No se pudo verificar la sesión actual. No se reservó el DeCA.",
        );
        handled = true;
        return;
      }
      if (
        !window.confirm(
          "¿Reservar la emisión de este DeCA? El documento pasará a EMITIENDO; después tendrás que finalizar la emisión para subir el PDF oficial.",
        )
      ) {
        setEmissionAction("idle");
        handled = true;
        return;
      }

      const result = await prepareAndReserveDeCA({
        decaId,
        expectedUserId,
        lease,
        gate: emissionReservationGateRef.current,
        getCurrentUserId,
        readRemoteDeCA: getUserDecaById,
        isOwnedByUser: (row, userId) => row.user_id === userId,
        isDraft: (row) => row.estado === "BORRADOR",
        sameDraft: (before, after) =>
          before.id === after.id &&
          before.user_id === after.user_id &&
          before.estado === after.estado &&
          before.deleted_at === after.deleted_at &&
          before.updated_at === after.updated_at &&
          before.empresa_habitual_id === after.empresa_habitual_id &&
          before.cargador_nif === after.cargador_nif &&
          before.cargador === after.cargador,
        resolveCarrier: (row) => {
          const deca = mapSupabaseDecaToLocal(row);
          return loadUserEmpresaHabitualForDeCA(
            deca.cargadorId,
            deca.cargadorNif,
            deca.cargador,
          );
        },
        resolveRecipient: (row) => {
          const deca = mapSupabaseDecaToLocal(row);
          return loadUserEmpresaHabitualForDeCA(
            undefined,
            deca.destinatarioNif,
            deca.destinatario,
            "destinatario",
          );
        },
        validate: (row, carrier, recipient) =>
          validateDeCAForEmission(
            mapSupabaseDecaToLocal(row),
            carrier,
            recipient,
          ),
        reserve: reserveUserDecaEmission,
        isCurrent: (activeLease, userId) =>
          mountedRef.current &&
          emissionReservationGateRef.current.isCurrent(activeLease) &&
          selectedIdRef.current === activeLease.decaId &&
          sessionUserIdRef.current === userId,
      });

      if (result.kind === "stale" || !isCurrentOperation()) return;

      if (result.kind === "reserved") {
        integrateRemoteDeCA(result.row);
        setEmissionAction("success");
        setEmissionMessage(
          "La reserva se realizó correctamente. El estado del documento ahora es EMITIENDO.",
        );
        handled = true;
        return;
      }

      if (result.kind === "remote_state") {
        integrateRemoteDeCA(result.row);
        setEmissionAction(
          result.row.estado === "BORRADOR" ? "error" : "success",
        );
        setEmissionMessage(
          result.row.estado === "EMITIENDO"
            ? "El estado remoto ya es EMITIENDO. No se creó otra reserva; continúa con Finalizar emisión."
            : result.row.estado === "EMITIDO"
              ? "El estado remoto confirma que el DeCA ya está EMITIDO."
              : "El documento sigue en BORRADOR en remoto y no se reservó.",
        );
        handled = true;
        return;
      }

      if (result.kind === "document_changed") {
        integrateRemoteDeCA(result.row);
        setEmissionAction("error");
        setEmissionMessage(
          "El documento cambió mientras se verificaba. Revisa los datos y vuelve a intentarlo; no se reservó.",
        );
        handled = true;
        return;
      }

      if (result.kind === "remote_missing") {
        setEmissionAction("error");
        setEmissionMessage(
          "No se encontró un DeCA activo en remoto. No se realizó una reserva.",
        );
        handled = true;
        return;
      }

      if (result.kind === "carrier_missing") {
        setEmissionAction("error");
        setEmissionMessage(
          "No se encontró un perfil de cargador. Selecciona o completa el cargador en Empresas habituales y vuelve a intentarlo. El DeCA sigue en borrador.",
        );
        handled = true;
        return;
      }

      if (result.kind === "validation_failed") {
        setEmissionAction("error");
        setEmissionMessage(
          `Completa o corrige estos datos antes de emitir: ${result.errors
            .map((error) => error.label)
            .join(", ")}. El DeCA sigue en borrador y no se reservó.`,
        );
        handled = true;
        return;
      }

      if (result.kind === "preflight_error") {
        setEmissionAction("error");
        const detail =
          result.error instanceof Error ? ` ${result.error.message}` : "";
        setEmissionMessage(
          result.stage === "carrier"
            ? `No se pudo verificar el cargador en Empresas habituales.${detail} No se reservó el DeCA.`
            : result.stage === "recipient"
              ? `No se pudo verificar el destinatario.${detail} No se reservó el DeCA.`
              : result.stage === "remote"
                ? "No se pudo comprobar el estado remoto del DeCA. No se hizo una reserva."
                : "No se pudo verificar la sesión actual. No se reservó el DeCA.",
        );
        handled = true;
        return;
      }

      if (result.kind === "reservation_reconciled") {
        if (result.row) {
          integrateRemoteDeCA(result.row);
          setEmissionAction(
            result.row.estado === "BORRADOR" ? "error" : "success",
          );
          setEmissionMessage(
            result.row.estado === "BORRADOR"
              ? "La consulta remota muestra el DeCA en BORRADOR; no se observó la reserva aplicada. No hubo reintento automático."
              : result.row.estado === "EMITIENDO"
                ? "La consulta remota confirma EMITIENDO. No se repitió la reserva; continúa con Finalizar emisión."
                : "La consulta remota confirma que el DeCA está EMITIDO.",
          );
        } else {
          setEmissionAction("error");
          setEmissionMessage(
            "La conciliación no encontró un DeCA activo. No se puede confirmar el resultado de la reserva.",
          );
        }
        handled = true;
        return;
      }

      setEmissionAction("error");
      setEmissionMessage(
        "No se pudo confirmar el resultado de la reserva. No se repitió automáticamente; antes de un nuevo intento se comprobará de nuevo el estado remoto.",
      );
      handled = true;
    } catch (error) {
      if (!isCurrentOperation()) return;
      console.error("No se pudo preparar o reservar la emisión del DeCA.", error);
      setEmissionAction("error");
      setEmissionMessage(
        "No se pudo completar la comprobación. El estado remoto debe verificarse antes de intentar de nuevo.",
      );
      handled = true;
    } finally {
      const released = emissionReservationGateRef.current.release(lease);
      if (
        released &&
        !handled &&
        mountedRef.current &&
        selectedIdRef.current === decaId &&
        sessionUserIdRef.current === expectedUserId
      ) {
        setEmissionAction("idle");
      }
    }
  };
  const finalizeSelectedDeCAEmission = async () => {
    if (
      !selectedDeCA ||
      selectedDeCA.estado !== "EMITIENDO" ||
      emissionAction === "finalizing"
    )
      return;

    const decaId = selectedDeCA.id;
    setEmissionAction("finalizing");
    setEmissionMessage("");
    let reservation:
      | { emissionRequestId: string; emittedAt: string }
      | undefined;
    let location:
      | Awaited<ReturnType<typeof getOfficialDeCAPdfLocation>>
      | undefined;
    let pdfSha256: string | undefined;

    const isConfirmedEmission = (row: DecaRow) =>
      row.estado === "EMITIDO" &&
      reservation !== undefined &&
      location !== undefined &&
      row.emission_request_id === reservation.emissionRequestId &&
      row.emitted_at === reservation.emittedAt &&
      row.pdf_path === location.path &&
      row.pdf_public_url === location.publicUrl &&
      typeof row.pdf_sha256 === "string" &&
      /^[a-f0-9]{64}$/i.test(row.pdf_sha256) &&
      (pdfSha256 === undefined || row.pdf_sha256 === pdfSha256) &&
      row.pdf_version === 1;

    try {
      const remote = await getUserDecaById(decaId);
      if (!remote) {
        throw new Error(
          "No se encontró un DeCA activo en la cuenta remota. No se ha finalizado la emisión.",
        );
      }
      if (remote.estado !== "EMITIENDO") {
        integrateRemoteDeCA(remote);
        throw new Error(
          `El estado remoto cambió a ${remote.estado}; no se intentó finalizar otra emisión.`,
        );
      }
      if (!remote.emission_request_id || !remote.emission_started_at) {
        throw new Error(
          "La reserva remota no contiene los datos necesarios para finalizar la emisión.",
        );
      }
      reservation = {
        emissionRequestId: remote.emission_request_id,
        emittedAt: remote.emission_started_at,
      };

      location = await getOfficialDeCAPdfLocation(
        decaId,
        reservation.emissionRequestId,
      );
      const refreshed = await getUserDecaById(decaId);
      if (
        !refreshed ||
        refreshed.estado !== "EMITIENDO" ||
        refreshed.emission_request_id !== reservation.emissionRequestId
      ) {
        throw new Error(
          "El DeCA cambió durante la emisión; no se generó el PDF oficial.",
        );
      }
      const officialDeCA = mapSupabaseDecaToLocal(refreshed);
      const { cargador, destinatario } = await loadPdfCompanies(officialDeCA);
      if (!cargador) {
        throw new Error(
          `No se encontró el perfil completo del cargador "${officialDeCA.cargador}" en Empresas habituales.`,
        );
      }
      if (import.meta.env.DEV) {
        console.debug("[DECA emission PDF trace] resolved data", {
          decaId: officialDeCA.id,
          cargador: officialDeCA.cargador,
          cargadorId: officialDeCA.cargadorId,
          cargadorNif: officialDeCA.cargadorNif,
          cargadorCompleto: cargador,
          empresasDachser: companies.filter((company) =>
            normalizeRecipientText(company.nombre).includes("dachser"),
          ),
          destinatarioCompleto: destinatario,
          generateOfficialDeCAPdfArgs: [
            officialDeCA,
            location.publicUrl,
            {
              emittedAt: reservation.emittedAt,
              documentoId: `DECA-${refreshed.id}`,
              cargadorNif: refreshed.cargador_nif,
              destinatarioNif: refreshed.destinatario_nif,
            },
            cargador,
            destinatario,
          ],
        });
      }
      const officialPdf = await generateOfficialDeCAPdf(
        officialDeCA,
        location.publicUrl,
        {
          emittedAt: reservation.emittedAt,
          documentoId: `DECA-${refreshed.id}`,
          cargadorNif: refreshed.cargador_nif,
          destinatarioNif: refreshed.destinatario_nif,
        },
        cargador,
        destinatario,
      );
      pdfSha256 = await calculateBlobSha256(officialPdf.blob);
      const uploadResult = await uploadOfficialDeCAPdf(
        location,
        officialPdf.blob,
      );
      if (uploadResult.alreadyExists) {
        pdfSha256 = uploadResult.storedSha256;
      }

      const finalized = await finalizeUserDecaEmission({
        decaId,
        emissionRequestId: reservation.emissionRequestId,
        emittedAt: reservation.emittedAt,
        location,
        pdfSha256,
      });
      if (finalized) {
        integrateRemoteDeCA(finalized);
        setEmissionRetryIds((current) => {
          const next = new Set(current);
          next.delete(decaId);
          return next;
        });
        setEmissionAction("success");
        setEmissionMessage("El PDF oficial se ha emitido correctamente.");
        return;
      }

      throw new Error(
        "La reserva ya no coincide con la fila remota. Se consultó el estado actual y no se confirmó esta emisión.",
      );
    } catch (error) {
      console.error("No se pudo finalizar la emisión del DeCA.", error);
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      let reconciliationMessage: string;

      try {
        const current = await getUserDecaById(decaId);
        if (!current) {
          reconciliationMessage =
            "No se encontró un DeCA activo en remoto; puede haber sido eliminado.";
          setEmissionRetryIds((retryIds) => {
            const next = new Set(retryIds);
            next.delete(decaId);
            return next;
          });
        } else {
          integrateRemoteDeCA(current);
          if (
            current.estado === "EMITIDO" &&
            !reservation &&
            current.emission_request_id &&
            current.emission_started_at
          ) {
            reservation = {
              emissionRequestId: current.emission_request_id,
              emittedAt: current.emission_started_at,
            };
          }
          if (
            reservation &&
            current.emission_request_id === reservation.emissionRequestId &&
            !location
          ) {
            location = await getOfficialDeCAPdfLocation(
              decaId,
              reservation.emissionRequestId,
            );
          }

          if (isConfirmedEmission(current)) {
            setEmissionRetryIds((retryIds) => {
              const next = new Set(retryIds);
              next.delete(decaId);
              return next;
            });
            setEmissionAction("success");
            setEmissionMessage(
              "La emisión se confirmó al consultar el estado remoto.",
            );
            return;
          }

          if (current.estado === "EMITIENDO") {
            reconciliationMessage =
              "El DeCA continúa en EMITIENDO; puedes reintentar la emisión.";
            setEmissionRetryIds((retryIds) => new Set(retryIds).add(decaId));
          } else {
            reconciliationMessage = `El estado remoto es ${current.estado}; no se puede reintentar la finalización.`;
            setEmissionRetryIds((retryIds) => {
              const next = new Set(retryIds);
              next.delete(decaId);
              return next;
            });
          }
        }
      } catch (reconcileError) {
        console.error(
          "No se pudo reconciliar el resultado de la finalización remota.",
          reconcileError,
        );
        reconciliationMessage = `No se pudo consultar el estado remoto: ${reconcileError instanceof Error ? reconcileError.message : String(reconcileError)}`;
        setEmissionRetryIds((retryIds) => new Set(retryIds).add(decaId));
      }
      setEmissionAction("error");
      setEmissionMessage(
        `No se pudo finalizar la emisión: ${errorMessage} ${reconciliationMessage}`,
      );
    }
  };

  const persistPdfMetadata = (
    decaId: string,
    metadata: Pick<DeCA, "documentoId" | "pdfGeneradoEn">,
  ) => {
    setDecas((current) =>
      current.map((deca) =>
        deca.id === decaId
          ? { ...deca, ...metadata, updatedAt: new Date().toISOString() }
          : deca,
      ),
    );
  };

  const generateSelectedPdf = async (deca: DeCA) => {
    const companiesForPdf =
      deca.estado === "EMITIDO"
        ? await loadPdfCompanies(deca)
        : {
            cargador: findCompany(deca.cargador),
            destinatario: findCompany(deca.destinatario),
          };
    return generateDeCAPdf(
      deca,
      companiesForPdf.cargador,
      companiesForPdf.destinatario,
    );
  };

  const downloadSelectedPdf = async () => {
    if (
      !selectedDeCA ||
      ["generating", "connecting", "uploading"].includes(documentAction)
    )
      return;
    const deca = selectedDeCA;
    setDocumentAction("generating");
    setDocumentMessage("");
    try {
      const result = await generateSelectedPdf(deca);
      persistPdfMetadata(deca.id, {
        documentoId: result.documentoId,
        pdfGeneradoEn: result.pdfGeneradoEn,
      });
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = result.fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDocumentAction("success");
      setDocumentMessage("PDF generado y descargado.");
    } catch {
      setDocumentAction("error");
      setDocumentMessage(
        "No se pudo generar el PDF. El borrador no se ha modificado.",
      );
    }
  };

  const saveSelectedPdfToDrive = async () => {
    if (
      !selectedDeCA ||
      ["generating", "connecting", "uploading"].includes(documentAction)
    )
      return;
    const deca = selectedDeCA;
    setDocumentMessage("");
    try {
      const accessToken = await requestDriveAccessToken(setDocumentAction);
      setDocumentAction("generating");
      const pdf = await generateSelectedPdf(deca);
      persistPdfMetadata(deca.id, {
        documentoId: pdf.documentoId,
        pdfGeneradoEn: pdf.pdfGeneradoEn,
      });
      setDocumentAction("uploading");
      const driveFile = await uploadDeCAPdf({
        blob: pdf.blob,
        fileName: pdf.fileName,
        documentoId: pdf.documentoId,
        accessToken,
        existingFileId: deca.driveFileId,
      });
      setDecas((current) =>
        current.map((item) =>
          item.id === deca.id
            ? {
                ...item,
                documentoId: pdf.documentoId,
                pdfGeneradoEn: pdf.pdfGeneradoEn,
                driveFileId: driveFile.fileId,
                driveFileUrl: driveFile.fileUrl,
                driveFileNombre: driveFile.fileName,
                driveSubidoEn: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              }
            : item,
        ),
      );
      setDocumentAction("success");
      setDocumentMessage("PDF guardado en Google Drive.");
    } catch (error) {
      setDocumentAction("error");
      if (error instanceof DriveServiceError) {
        const messages: Record<DriveServiceError["kind"], string> = {
          "not-configured": "Google Drive no está configurado en este entorno.",
          "origin-not-authorized":
            "Google no autorizó este origen. Revisa los orígenes JavaScript autorizados del cliente OAuth en Google Cloud Console.",
          cancelled:
            "Se canceló el acceso a Google Drive. Puedes volver a intentarlo.",
          "popup-blocked":
            "El navegador bloqueó la ventana de acceso. Permite las ventanas emergentes e inténtalo de nuevo.",
          permission:
            "No se pudo conceder acceso a Google Drive. Revisa los permisos e inténtalo de nuevo.",
          network:
            "No se pudo conectar con Google Drive. Comprueba la conexión e inténtalo de nuevo.",
          upload:
            "No se pudo guardar el PDF en Google Drive. El borrador sigue disponible.",
        };
        setDocumentMessage(messages[error.kind]);
      } else {
        setDocumentMessage(
          "No se pudo generar el PDF. El borrador no se ha modificado.",
        );
      }
    }
  };

  const copyDriveLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setDocumentMessage("Enlace copiado.");
    } catch {
      const input = document.createElement("textarea");
      input.value = url;
      input.setAttribute("readonly", "");
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.appendChild(input);
      input.select();
      const copied = document.execCommand("copy");
      input.remove();
      setDocumentMessage(
        copied
          ? "Enlace copiado."
          : "No se pudo copiar el enlace desde este navegador.",
      );
    }
  };

  const updateField = (field: keyof DeCAForm, value: string) => {
    editedFieldsRef.current.add(field);
    const current = formRef.current;
    let next: DeCAForm = { ...current, [field]: value };
    if (field === "cargador" && value !== current.cargador) {
      next.cargadorId = "";
      next.cargadorNif = "";
    }
    if (field === "transportista" || field === "transportistaNif") {
      const currentTransportistaFields = transportistaFieldsFromDeCA(current);
      const selectedProfile = findTransportistaProfileForFields(
        currentTransportistaFields,
        transportistas,
      );
      next = {
        ...current,
        ...editTransportistaIdentityFields(
          currentTransportistaFields,
          field,
          value,
          selectedProfile,
          (profileField) =>
            manuallyEditedFieldsRef.current.has(profileField),
        ),
      };
    }
    if (field === "destinatario" && value !== current.destinatario) {
      next.destinatarioNif = "";
    }
    manuallyEditedFieldsRef.current.add(field);
    formRef.current = next;
    setForm(next);
    if (
      field === "destinatario" ||
      field === "direccionDestino" ||
      field === "ciudadDestino" ||
      field === "destinatarioCodigoPostal" ||
      field === "destinatarioPais" ||
      field === "destinatarioTelefono"
    )
      setDestinationLoadedNotice(false);
    if (field === "cargador") setLoaderLoadedNotice(false);
    if (field.startsWith("transportista")) setTransportistaLoadedNotice(false);
  };

  const matchingCompanies = (query: string) =>
    companies
      .filter((company) => {
        const normalizedQuery = normalizeRecipientText(query);
        return (
          !normalizedQuery ||
          [
            company.nombre,
            company.direccion,
            company.ciudad,
            company.codigoPostal,
            company.nif,
            company.telefono,
            company.email,
            company.contacto,
          ].some((value) =>
            normalizeRecipientText(value).includes(normalizedQuery),
          )
        );
      })
      .sort((left, right) =>
        left.nombre.localeCompare(right.nombre, "es", { sensitivity: "base" }),
      );

  const matchingCompanyNames = (name: string) =>
    companies.filter(
      (company) =>
        normalizeRecipientText(company.nombre) === normalizeRecipientText(name),
    );

  const selectDestinationCompany = (company: EmpresaHabitual) => {
    const next = {
      ...formRef.current,
      destinatario: company.nombre,
      destinatarioNif: company.nif,
      destinatarioCodigoPostal: company.codigoPostal,
      destinatarioPais: manuallyEditedFieldsRef.current.has("destinatarioPais")
        ? formRef.current.destinatarioPais
        : company.pais,
      destinatarioTelefono: manuallyEditedFieldsRef.current.has("destinatarioTelefono")
        ? formRef.current.destinatarioTelefono
        : company.telefono,
      direccionDestino: company.direccion,
      ciudadDestino: company.ciudad,
    };
    editedFieldsRef.current.add("destinatario");
    editedFieldsRef.current.add("destinatarioCodigoPostal");
    editedFieldsRef.current.add("destinatarioPais");
    editedFieldsRef.current.add("destinatarioTelefono");
    editedFieldsRef.current.add("direccionDestino");
    editedFieldsRef.current.add("ciudadDestino");
    formRef.current = next;
    setForm(next);
    setDestinationQuery(company.nombre);
    setDestinationPickerOpen(false);
    setDestinationLoadedNotice(true);
  };

  const selectLoaderCompany = (company: EmpresaHabitual) => {
    editedFieldsRef.current.add("cargador");
    const next: DeCAForm = {
      ...formRef.current,
      cargador: company.nombre,
      cargadorId: company.id,
      cargadorNif: company.nif,
    };
    formRef.current = next;
    setForm(next);
    setLoaderLoadedNotice(true);
    setLoaderQuery(company.nombre);
    setLoaderPickerOpen(false);
  };

  const matchingTransportistas = (query: string) => {
    const needle = normalizeRecipientText(query);
    return transportistas
      .filter(
        (item) =>
          !needle ||
          [
            item.nombre,
            item.nif,
            item.direccion,
            item.ciudad,
            item.codigoPostal,
            item.telefono,
            item.email,
          ].some((value) => normalizeRecipientText(value).includes(needle)),
      )
      .sort((left, right) =>
        left.nombre.localeCompare(right.nombre, "es", { sensitivity: "base" }),
      );
  };

  const selectTransportista = (item: TransportistaHabitual) => {
    const preservePais =
      manuallyEditedFieldsRef.current.has("transportistaPais");
    const next: DeCAForm = {
      ...formRef.current,
      ...selectTransportistaFields(
        transportistaFieldsFromDeCA(formRef.current),
        item,
        preservePais,
      ),
    };
    for (const field of [
      "transportista",
      "transportistaNif",
      "transportistaDireccion",
      "transportistaCiudad",
      "transportistaCodigoPostal",
      "transportistaProvincia",
      "transportistaPais",
      "transportistaTelefono",
      "transportistaEmail",
      "transportistaNotas",
    ] as const) {
      if (field !== "transportistaPais" || !preservePais) {
        manuallyEditedFieldsRef.current.delete(field);
      }
    }
    [
      "transportista",
      "transportistaNif",
      "transportistaDireccion",
      "transportistaCiudad",
      "transportistaCodigoPostal",
      "transportistaProvincia",
      "transportistaPais",
      "transportistaTelefono",
      "transportistaEmail",
      "transportistaNotas",
    ].forEach((field) => editedFieldsRef.current.add(field as keyof DeCAForm));
    formRef.current = next;
    setForm(next);
    setTransportistaQuery(item.nombre);
    setTransportistaPickerOpen(false);
    setTransportistaLoadedNotice(true);
  };

  const openCompanyManager = (action?: "create" | "import") => {
    companyManagerReturnView.current = view === "companies" ? "list" : view;
    setCompanyManagerAction(action);
    navigateToView("companies");
  };

  const updateCompanies = async (
    next: EmpresaHabitual[],
    forceSyncIds: readonly string[] = [],
  ): Promise<boolean> => {
    const requestedSyncIds = new Set(forceSyncIds);
    empresaMutationVersionRef.current += 1;
    const previous = companiesRef.current;
    const userId = companyUserIdRef.current;
    let nextItems = next;
    let changedCompanies = nextItems.filter((company) => {
      const current = previous.find((item) => item.id === company.id);
      return (
        requestedSyncIds.has(company.id) ||
        !current ||
        !empresaPayloadsEqual(
          empresaPayloadFrom(current),
          empresaPayloadFrom(company),
        )
      );
    });

    try {
      const plannedRemaps: { from: string; to: string }[] = [];
      for (const company of changedCompanies) {
        if (isUuid(company.id)) continue;
        const newId = createRecipientId();
        if (requestedSyncIds.has(company.id)) {
          requestedSyncIds.add(newId);
        }
        plannedRemaps.push({ from: company.id, to: newId });
      }

      if (plannedRemaps.length > 0) {
        // Con sesión, las evidencias (mapa y diario) se guardan antes de
        // tocar el estado; sin sesión solo se renombran en memoria.
        if (userId && !applyEmpresaIdRemaps(plannedRemaps, userId)) {
          return false;
        }
        const newIdByOldId = new Map(
          plannedRemaps.map((entry) => [entry.from, entry.to]),
        );
        nextItems = nextItems.map((item) => {
          const newId = newIdByOldId.get(item.id);
          return newId ? { ...item, id: newId } : item;
        });
      }
    } catch (error) {
      setCompanyUpdateError(
        `No se pudo preparar el identificador seguro de una empresa. Los datos siguen disponibles localmente. ${empresaErrorMessage(error)}`,
      );
      return false;
    }

    changedCompanies = nextItems.filter((company) => {
      const current = previous.find((item) => item.id === company.id);

      return (
        requestedSyncIds.has(company.id) ||
        !current ||
        !empresaPayloadsEqual(
          empresaPayloadFrom(current),
          empresaPayloadFrom(company),
        )
      );
    });
    // El diario de pendientes se guarda antes de publicar la lista local:
    // si su escritura falla, no se aplica la nueva lista y la edición no
    // queda registrada como irrecuperable.
    const removedCompanies = previous.filter(
      (company) => !nextItems.some((item) => item.id === company.id),
    );
    // Rechazo inmediato sin sesión: antes del diario, la persistencia local,
    // la publicación de la lista y cualquier sincronización remota.
    if (!userId && (changedCompanies.length > 0 || removedCompanies.length > 0)) {
      setCompanyUpdateError(
        "Inicia sesión para añadir, editar o eliminar empresas. Los cambios no se guardan sin una cuenta.",
      );
      return false;
    }
    if (
      userId &&
      (changedCompanies.length > 0 || removedCompanies.length > 0)
    ) {
      const journal = readEmpresaJournal(userId);
      const timestamp = new Date().toISOString();
      for (const company of changedCompanies) {
        const index = journal.findIndex(
          (op) => op.userId === userId && op.localId === company.id,
        );
        const currentOp = index >= 0 ? journal[index] : undefined;
        const currentWriteOp =
          currentOp && currentOp.kind !== "delete" ? currentOp : undefined;
        const targetId = currentWriteOp?.targetId ?? company.id;
        if (!isUuid(targetId)) {
          setCompanyUpdateError(
            `No se pudo crear una operación válida para "${company.nombre}".`,
          );
          return false;
        }
        const operation: EmpresaPendingWriteOp = {
          userId,
          kind:
            currentWriteOp?.kind ??
            (remoteEmpresaIdsRef.current.has(targetId) ? "update" : "insert"),
          localId: company.id,
          targetId,
          revision: (currentOp?.revision ?? 0) + 1,
          payload: empresaPayloadFrom(company),
          createdAt: currentOp?.createdAt ?? timestamp,
          updatedAt: timestamp,
        };
        if (currentWriteOp?.insertedPayload !== undefined) {
          // La evidencia del INSERT enviado se conserva hasta que la
          // transición a update o la confirmación final queden guardadas.
          operation.insertedPayload = currentWriteOp.insertedPayload;
        }
        if (index >= 0) journal[index] = operation;
        else journal.push(operation);
      }
      for (const company of removedCompanies) {
        const index = journal.findIndex(
          (op) => op.userId === userId && op.localId === company.id,
        );
        const currentOp = index >= 0 ? journal[index] : undefined;
        const targetId = currentOp?.targetId ?? company.id;
        if (!isUuid(targetId)) {
          // Nunca tuvo contraparte remota: no hay nada que borrar allí y se
          // retira cualquier pendiente local asociado para que no resucite.
          if (index >= 0) journal.splice(index, 1);
          continue;
        }
        const operation: EmpresaPendingDeleteOp = {
          userId,
          kind: "delete",
          localId: company.id,
          targetId,
          revision: (currentOp?.revision ?? 0) + 1,
          createdAt: currentOp?.createdAt ?? timestamp,
          updatedAt: timestamp,
        };
        if (index >= 0) journal[index] = operation;
        else journal.push(operation);
      }
      if (!saveEmpresaPendingOpsForUser(userId, journal)) {
        setCompanyStorageWarning(true);
        setCompanyUpdateError(
          "No se pudieron guardar de forma duradera los cambios pendientes. No se aplicó la nueva lista para no dejar ediciones sin pendiente recuperable.",
        );
        return false;
      }
      setCompanySyncNotice(composeCompanySyncNotice(userId));
    }

    if (!persistEmpresaRows(nextItems, userId)) {
      setCompanyUpdateError("No se pudo guardar la lista local. Se conservan los pendientes recuperables; la operación se detuvo.");
      return false;
    }
    companiesRef.current = nextItems;
    setCompanies(nextItems);
    setCompanyUpdateError("");
    if (!changedCompanies.length && removedCompanies.length === 0) return true;

    try {
      if (!(await empresaSessionMatches(userId))) {
        if (mountedRef.current && companyUserIdRef.current === userId) {
          setCompanyUpdateError(
            "La sesión cambió; los cambios se conservaron pendientes en su cuenta original y no se enviaron a otra cuenta.",
          );
        }
        return false;
      }
      await scheduleEmpresaFlush(userId);
    } catch (error) {
      if (!mountedRef.current || companyUserIdRef.current !== userId) {
        return false;
      }
      console.error(
        "No se pudo preparar la sincronización de empresas.",
        error,
      );
      setCompanyUpdateError(
        `No se pudo preparar la sincronización de empresas. Los cambios se conservaron localmente. ${empresaErrorMessage(error)}`,
      );
      return false;
    }
    return mountedRef.current && companyUserIdRef.current === userId;
  };

  const openTransportistaManager = () => {
    transportistaManagerReturnView.current =
      view === "carriers" ? "list" : view;
    navigateToView("carriers");
  };

  const updateTransportistas = (next: TransportistaHabitual[]) => {
    if (
      !transportistaCatalogIsCurrent ||
      !sessionUserId ||
      sessionUserId !== sessionUserIdRef.current
    ) {
      return;
    }
    ++transportistaRemoteLoadVersionRef.current;
    setTransportistaRemoteLoading(false);
    const previous = transportistasRef.current;
    const normalized = normalizeTransportistaDefaults(next);
    const deletedIds = previous
      .filter((item) => !normalized.some((nextItem) => nextItem.id === item.id))
      .map((item) => item.id);

    transportistaRevisionRef.current += 1;
    pendingTransportistaDeletesRef.current =
      pendingTransportistaDeletesRef.current.filter(
        (entry) => !normalized.some((item) => item.id === entry.id),
      );
    for (const id of deletedIds) {
      if (
        !pendingTransportistaDeletesRef.current.some((entry) => entry.id === id)
      ) {
        pendingTransportistaDeletesRef.current.push({
          id,
          token: ++transportistaDeleteTokenRef.current,
        });
      }
    }

    setTransportistas(normalized);
    setTransportistaStorageWarning(false);
    const persisted = persistTransportistasLocally(
      normalized,
      pendingTransportistaDeletesRef.current,
    );
    if (transportistaSyncEnabledRef.current) {
      setHasPendingTransportistaChanges(true);
      persistTransportistaPendingSync(true);
    }
    if (persisted && transportistaSyncEnabledRef.current) {
      void enqueueTransportistaSync();
    }
  };

  const migrateLocalTransportistas = async (): Promise<void> => {
    if (
      transportistaMigrationInProgressRef.current ||
      !transportistaCatalogIsCurrent ||
      !sessionUserId ||
      sessionUserId !== sessionUserIdRef.current
    ) {
      return;
    }
    if (
      !persistTransportistasLocally(
        transportistasRef.current,
        pendingTransportistaDeletesRef.current,
      )
    ) {
      setTransportistaSyncError(
        "No se pudo guardar el catálogo local; no se inició la migración.",
      );
      return;
    }

    transportistaMigrationInProgressRef.current = true;
    ++transportistaRemoteLoadVersionRef.current;
    setTransportistaRemoteLoading(false);
    const revisionAtStart = transportistaRevisionRef.current;
    const attempted = [...pendingTransportistaDeletesRef.current];
    setIsMigratingTransportistas(true);
    setHasPendingTransportistaChanges(true);
    persistTransportistaPendingSync(true);
    setTransportistaSyncError("");

    const migrationTask = enqueueTransportistaOperation(async () => {
      const result = await migrateUserTransportistasHabituales(
        transportistasRef.current,
        attempted.map((entry) => entry.id),
        (localId) =>
          !transportistasRef.current.some((item) => item.id === localId),
      );
      acknowledgeTransportistaDeletes(attempted, result);
      reconcileRemoteTransportistaDeletes(result.remoteDeletedLocalIds);
      if (result.failedDeletes.length > 0) {
        throw new Error(
          `Fallaron ${result.failedDeletes.length} borrados durante la migración.`,
        );
      }
      return result.items;
    }, "No se pudo completar la migración. Los datos locales se conservan.");

    try {
      const migrationResult = await migrationTask;
      if (
        !migrationResult.ok ||
        sessionUserId !== sessionUserIdRef.current ||
        transportistaCatalogRef.current.ownerId !== sessionUserId
      ) {
        return;
      }

      const latestLocalItems = transportistasRef.current;
      const latestLocalIds = new Set(latestLocalItems.map((item) => item.id));
      const pendingDeleteIds = new Set(
        pendingTransportistaDeletesRef.current.map((entry) => entry.id),
      );
      const merged = new Map<string, TransportistaHabitual>();
      for (const item of migrationResult.value) {
        if (!pendingDeleteIds.has(item.id) || latestLocalIds.has(item.id)) {
          merged.set(item.id, item);
        }
      }
      for (const item of latestLocalItems) merged.set(item.id, item);

      const normalized = normalizeTransportistaDefaults([...merged.values()]);
      setTransportistas(normalized);
      persistTransportistasLocally(
        normalized,
        pendingTransportistaDeletesRef.current,
      );

      transportistaSyncEnabledRef.current = true;
      setTransportistaSyncEnabled(true);
      try {
        localStorage.setItem(TRANSPORTISTAS_SYNC_ENABLED_STORAGE_KEY, "true");
      } catch {
        setTransportistaStorageWarning(true);
      }
      const changedDuringMigration =
        transportistaRevisionRef.current !== revisionAtStart;
      const stillPending =
        changedDuringMigration ||
        pendingTransportistaDeletesRef.current.length > 0;
      setHasPendingTransportistaChanges(stillPending);
      persistTransportistaPendingSync(stillPending);
      if (changedDuringMigration) {
        const syncResult = await enqueueTransportistaSync();
        if (!syncResult.ok) {
          setHasPendingTransportistaChanges(true);
          persistTransportistaPendingSync(true);
        }
      }
    } finally {
      transportistaMigrationInProgressRef.current = false;
      setIsMigratingTransportistas(false);
    }
  };

  const handlePhotoChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setDetectedText(null);
    setTemplateSignals(null);
    setOcrError("");
    setOcrNotice("");
    setRegionDiagnostics(null);
    setCopyMessage("");
    setAppliedSuggestions(null);
    setSuggestionResults([]);

    if (!file.type.startsWith("image/")) {
      setPhotoError("El archivo seleccionado no es una imagen.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setPhotoError(
        "La imagen supera 5 MB. Haz una foto con menos calidad o selecciona otra.",
      );
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        setPhotoError("No se pudo leer la imagen. Selecciona otra.");
        return;
      }
      setForm((current) => ({
        ...current,
        fotoAlbaran: reader.result as string,
        nombreFotoAlbaran: file.name,
      }));
      setPhotoError("");
    };
    reader.onerror = () =>
      setPhotoError("No se pudo leer la imagen. Selecciona otra.");
    reader.readAsDataURL(file);
  };

  const removePhoto = () => {
    setForm((current) => {
      const {
        fotoAlbaran: _fotoAlbaran,
        nombreFotoAlbaran: _nombreFotoAlbaran,
        ...rest
      } = current;
      return rest;
    });
    setPhotoError("");
    setDetectedText(null);
    setTemplateSignals(null);
    setOcrError("");
    setOcrNotice("");
    setRegionDiagnostics(null);
    setTemplateSignals(null);
    setCopyMessage("");
    setAppliedSuggestions(null);
    setSuggestionResults([]);
  };

  const handleReadReceipt = async () => {
    if (!form.fotoAlbaran || ocrLoading) return;
    setOcrLoading(true);
    setOcrProgress(0);
    setOcrError("");
    setOcrNotice("");
    setDetectedText(null);
    setRegionDiagnostics(null);
    setCopyMessage("");
    setAppliedSuggestions(null);
    setSuggestionResults([]);
    const photoBeingRead = formRef.current.fotoAlbaran;

    let worker: OCRWorker | null = null;
    try {
      const tesseract = await import("tesseract.js");
      if (!mountedRef.current) return;
      const moduleApi = tesseract as unknown as {
        createWorker: (
          language: string,
          oem: undefined,
          options: {
            workerPath: string;
            corePath: string;
            langPath: string;
            gzip: boolean;
            workerBlobURL: boolean;
            logger: (message: { progress: number }) => void;
          },
        ) => Promise<OCRWorker>;
      };
      worker = await moduleApi.createWorker("spa", undefined, {
        workerPath: new URL("/tesseract/worker.min.js", window.location.origin)
          .href,
        corePath: new URL("/tesseract/core/", window.location.origin).href,
        langPath: new URL("/tesseract/lang/", window.location.origin).href,
        gzip: true,
        workerBlobURL: false,
        logger: ({ progress }) => {
          if (mountedRef.current) setOcrProgress(Math.round(progress * 100));
        },
      });
      if (!mountedRef.current) return;
      ocrWorkerRef.current = worker;

      const result = await worker.recognize(photoBeingRead ?? "");
      if (!mountedRef.current) return;
      if (formRef.current.fotoAlbaran !== photoBeingRead) return;
      const text = result.data.text.trim();
      setDetectedText(text);
      const signals = detectDachserTemplateSignals(text);
      setTemplateSignals(signals);
      await worker.terminate().catch(() => undefined);
      if (ocrWorkerRef.current === worker) ocrWorkerRef.current = null;
      worker = null;

      const dimensions = await getImageDimensions(photoBeingRead ?? "");
      if (!mountedRef.current || formRef.current.fotoAlbaran !== photoBeingRead)
        return;
      if (dimensions.width <= dimensions.height) {
        setOcrNotice(
          "Para leer automáticamente este albarán, haz una foto horizontal, completa y lo más recta posible.",
        );
        return;
      }
      if (Object.values(signals).filter(Boolean).length < 3) {
        setOcrNotice(
          "La imagen no parece corresponder a la plantilla Dachser. El texto completo queda disponible como ayuda, sin rellenar campos automáticamente.",
        );
        return;
      }

      let regionTexts: DachserRegionTexts;
      try {
        setOcrProgress(70);
        regionTexts = await recognizeDachserRegions(
          photoBeingRead ?? "",
          (progress) => {
            if (mountedRef.current) {
              setOcrProgress(70 + Math.round(progress * 30));
            }
          },
        );
      } catch {
        if (mountedRef.current) {
          setOcrNotice(
            "No se pudieron procesar las regiones de la plantilla. El texto OCR completo sigue disponible como ayuda.",
          );
        }
        return;
      }
      if (!mountedRef.current || formRef.current.fotoAlbaran !== photoBeingRead)
        return;

      setRegionDiagnostics(regionTexts);
      const suggestions = extractRegionalSuggestions(regionTexts);
      const previous: AppliedSuggestions["previous"] = {};
      const applied: AppliedSuggestions["applied"] = {};
      const currentForm = formRef.current;
      const next = { ...currentForm };
      const review: SuggestionResult[] = [];
      (Object.keys(suggestions) as SuggestibleField[]).forEach((field) => {
        const value = suggestions[field];
        if (!value) return;
        const currentValue = currentForm[field];
        const isDefaultDate =
          field === "fecha" && currentValue === defaultDateRef.current;
        if (editedFieldsRef.current.has(field)) {
          review.push({ field, value, status: "manual" });
          return;
        }
        if (currentValue.trim() && !isDefaultDate) {
          review.push({ field, value, status: "existing" });
          return;
        }
        previous[field] = currentValue;
        applied[field] = value;
        next[field] = value;
        review.push({ field, value, status: "applied" });
      });
      formRef.current = next;
      setForm(next);
      setAppliedSuggestions({ previous, applied });
      setSuggestionResults(review);
    } catch {
      if (mountedRef.current) {
        setOcrError(
          "No se pudo leer el albarán. Prueba con una foto más nítida, bien iluminada y sin reflejos.",
        );
      }
    } finally {
      if (worker) {
        if (ocrWorkerRef.current === worker) ocrWorkerRef.current = null;
        await worker.terminate().catch(() => undefined);
      }
      if (mountedRef.current) setOcrLoading(false);
    }
  };

  const handleCopyText = async () => {
    try {
      await navigator.clipboard.writeText(detectedText ?? "");
      setCopyMessage("Texto copiado.");
    } catch {
      setCopyMessage("No se pudo copiar el texto desde este navegador.");
    }
  };

  const undoOcrSuggestions = () => {
    if (!appliedSuggestions) return;
    setForm((current) => {
      const next = { ...current };
      (Object.keys(appliedSuggestions.applied) as SuggestibleField[]).forEach(
        (field) => {
          if (
            current[field] === appliedSuggestions.applied[field] &&
            !editedFieldsRef.current.has(field)
          ) {
            next[field] = appliedSuggestions.previous[field] ?? "";
          }
        },
      );
      formRef.current = next;
      return next;
    });
    setAppliedSuggestions(null);
    setSuggestionResults((current) =>
      current.map((result) =>
        result.status === "applied" ? { ...result, status: "undone" } : result,
      ),
    );
  };

  const handleSave = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedDeCA && (formModeRef.current === "existing" || selectedId)) {
      alert(
        selectedId && purgedDecaIdsRef.current.has(selectedId)
          ? PURGED_DECA_MESSAGE
          : "No se puede guardar: el DeCA ya no está disponible.",
      );
      return;
    }
    if (!selectedDeCA && newDecaInsertInProgressRef.current) return;
    if (selectedDeCA && remoteEditInProgressRef.current) return;
    if (selectedDeCA && !isSelectedDeCADraft) {
      alert("Este DeCA ya no está en borrador y no se puede editar.");
      return;
    }
    formModeRef.current = "none";

    const now = new Date().toISOString();
    const savedForm = {
      ...form,
      matriculaVehiculo: normalizePlate(form.matriculaVehiculo),
    };
    if (selectedDeCA) {
      setDecas((current) =>
        current.map((deca) =>
          deca.id === selectedDeCA.id
            ? { ...deca, ...savedForm, updatedAt: now }
            : deca,
        ),
      );
      if (remoteDecaIdsRef.current.has(selectedDeCA.id)) {
        const supabaseId = selectedDeCA.id;
        remoteEditInProgressRef.current = true;
        setIsRemoteEditSaving(true);
        void (async () => {
          try {
            const toNullableNumber = (
              value: string | undefined,
              fieldName: string,
              integer = false,
            ): number | null => {
              if (value == null || value.trim() === "") return null;
              const parsed = Number(value);
              if (
                !Number.isFinite(parsed) ||
                (integer && !Number.isInteger(parsed))
              ) {
                throw new Error(`El campo ${fieldName} no es válido.`);
              }
              return parsed;
            };
            const changes: DecaUpdate = {
              fecha: savedForm.fecha.trim() || null,
              empresa_habitual_id: savedForm.cargadorId?.trim() || null,
              cargador: savedForm.cargador.trim() || null,
              cargador_nif: savedForm.cargadorNif?.trim() || null,
              destinatario: savedForm.destinatario.trim() || null,
              destinatario_nif: savedForm.destinatarioNif?.trim() || null,
              destinatario_codigo_postal:
                savedForm.destinatarioCodigoPostal?.trim() || null,
              destinatario_pais: savedForm.destinatarioPais?.trim() || null,
              destinatario_telefono: savedForm.destinatarioTelefono?.trim() || null,
              tipo_parada: savedForm.tipoParada || null,
              ...transportistaUpdateFields(
                transportistaFieldsFromDeCA(savedForm),
                (savedForm.transportistaId ?? "") !==
                  (selectedDeCA.transportistaId ?? ""),
              ),
              mercancia: savedForm.mercancia.trim() || null,
              bultos: toNullableNumber(
                savedForm.numeroBultos,
                "número de bultos",
                true,
              ),
              peso_bruto: toNullableNumber(savedForm.pesoKg, "peso bruto"),
              matricula: savedForm.matriculaVehiculo.trim() || null,
              destino: savedForm.direccionDestino.trim() || null,
              ciudad_destino: savedForm.ciudadDestino.trim() || null,
              referencia_albaran: savedForm.referenciaAlbaran.trim() || null,
              observaciones: savedForm.notas.trim() || null,
            };
            const updated = await updateUserDeca(supabaseId, changes);
            if (updated) {
              integrateRemoteDeCA(updated);
            } else {
              const rows = await listUserDecas();
              const currentRow = rows.find((row) => row.id === supabaseId);
              if (currentRow?.deleted_at === null) {
                integrateRemoteDeCA(currentRow);
              } else if (currentRow || rows.length < DECA_LIST_LIMIT) {
                setDecas((current) =>
                  current.filter((deca) => deca.id !== supabaseId),
                );
              }
              if (!currentRow && rows.length < DECA_LIST_LIMIT) {
                alert(PURGED_DECA_MESSAGE);
              } else if (!currentRow) {
                alert("No se pudo confirmar el estado remoto del DeCA; se conservan los cambios locales.");
              } else {
                alert(
                  "No se pudieron guardar los cambios: el DeCA ya no está en borrador o fue eliminado desde otro dispositivo.",
                );
              }
            }
          } catch (error) {
            console.error(
              "No se pudo actualizar el DeCA remoto; se conservan los cambios locales.",
              error,
            );
            alert(
              `Los cambios se guardaron localmente, pero no se pudieron sincronizar con Supabase: ${error instanceof Error ? error.message : String(error)}`,
            );
          } finally {
            remoteEditInProgressRef.current = false;
            if (mountedRef.current) setIsRemoteEditSaving(false);
          }
        })();
      }
    } else {
      const newDeCA: DeCA = {
        ...savedForm,
        id:
          globalThis.crypto?.randomUUID?.() ??
          `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        estado: "borrador",
        createdAt: now,
        updatedAt: now,
      };
      setDecas((current) => [newDeCA, ...current]);
      pendingDecaInsertIdsRef.current.add(newDeCA.id);
      newDecaInsertInProgressRef.current = true;
      void (async () => {
        try {
          const userId = await getCurrentUserId();
          if (!userId) {
            throw new Error("No hay una sesión autenticada.");
          }

          const inserted = await insertUserDeca(newDeCA);
          const reference = { id: inserted.id, userId: inserted.user_id };
          addRemoteDecaReference(DECA_REMOTE_IDS_STORAGE_KEY, reference);
          if (remoteDecaUserIdRef.current === inserted.user_id) {
            remoteDecaIdsRef.current.add(inserted.id);
          }

          const inFlightResult = await processCompletedInFlightInsert(
            reference,
            deletedPendingInsertIdsRef.current,
            makeDecaDeletionDeps(),
          );
          if (!inFlightResult.wasMarkedForDeletion && mountedRef.current) {
            setDecas((current) =>
              current.map((deca) =>
                deca.id === newDeCA.id ? { ...deca, id: inserted.id } : deca,
              ),
            );
          }
        } catch (error) {
          console.error("No se pudo guardar el nuevo DeCA en Supabase.", error);
          alert(
            `El DeCA se guardó localmente, pero no se pudo guardar en Supabase: ${error instanceof Error ? error.message : String(error)}`,
          );
        } finally {
          pendingDecaInsertIdsRef.current.delete(newDeCA.id);
          deletedPendingInsertIdsRef.current.delete(newDeCA.id);
          newDecaInsertInProgressRef.current = false;
        }
      })();
    }
    setSelectedId(null);
    const nextForm = createEmptyForm(
      transportistas.find((item) => item.esPredeterminado),
    );
    setForm(nextForm);
    formRef.current = nextForm;
    setTransportistaQuery(nextForm.transportista);
    setTransportistaLoadedNotice(false);
    setLoaderQuery("");
    setDestinationQuery("");
    setLoaderLoadedNotice(false);
    setDestinationLoadedNotice(false);
    defaultDateRef.current = getToday();
    handleVolver();
  };

  const makeDecaDeletionDeps = (): DecaDeletionDeps => ({
    deleteRemoteDeca: deleteUserDeca,
    getCurrentUserId,
    findRemoteReference: (id, userId) =>
      readRemoteDecaReferences(DECA_REMOTE_IDS_STORAGE_KEY).find(
        (item) => item.id === id && item.userId === userId,
      ),
    readPendingDeletes: () =>
      readRemoteDecaReferences(DECA_PENDING_DELETES_STORAGE_KEY),
    enqueuePendingDelete: enqueuePendingDecaDelete,
    removePendingDelete: removePendingDecaDelete,
    isInsertPending: (id) => pendingDecaInsertIdsRef.current.has(id),
    markDeletedPendingInsert: (id) => {
      deletedPendingInsertIdsRef.current.add(id);
    },
  });

  const handleDelete = async () => {
    if (
      remoteLoading ||
      !selectedDeCA ||
      bulkLockRef.current ||
      bulkEmissionGateRef.current.isLocked ||
      bulkRouteAddGateRef.current.isLocked
    )
      return;

    const deca = selectedDeCA;
    if (deca.estado === "EMITIENDO") {
      alert("No se puede eliminar un DeCA en proceso de emisión.");
      return;
    }

    if (!window.confirm("¿Eliminar este DeCA?")) return;

    const result = await deleteDecaDocument(deca, makeDecaDeletionDeps());

    if (result.status === "confirmed" || result.status === "in_flight_insert_marked") {
      setDecas((current) => current.filter((d) => d.id !== deca.id));
      setSelectedId(null);
      handleVolver();
    } else if (result.status === "unconfirmed") {
      if (result.queuedForRetry) {
        setDecas((current) => current.filter((d) => d.id !== deca.id));
        setSelectedId(null);
        handleVolver();
        alert(
          "El DeCA se ocultó de la lista y se reintentará automáticamente." +
            (result.errorMessage ? "\n" + result.errorMessage : ""),
        );
      } else {
        alert("No se pudo eliminar el DeCA: " + result.errorMessage);
      }
    } else {
      alert("No se pudo eliminar el DeCA: " + (result.errorMessage ?? "estado no reconocido"));
    }
  };

  const getValidSelection = (): DeCA[] => {
    const decaMap = new Map(decas.map((d) => [d.id, d]));
    return [...selectedDecaIds]
      .map((id) => decaMap.get(id))
      .filter(
        (deca): deca is DeCA => Boolean(deca) && deca.estado !== "EMITIENDO",
      );
  };

  const getSelectedRouteAdditions = (): DeCA[] =>
    selectEligibleDeCAsForRoutes(decas, selectedDecaIds, isDeCAInRoutes);

  const getSelectedDrafts = (): DeCA[] =>
      selectDeCADrafts(decas, selectedDecaIds);

  const handleBulkAddToRoutes = async () => {
    const gate = bulkRouteAddGateRef.current;
    if (
      gate.isLocked ||
      bulkLockRef.current ||
      bulkEmissionGateRef.current.isLocked
    ) {
      return;
    }

    const selected = decas.filter((deca) => selectedDecaIds.has(deca.id));
    const eligible = getSelectedRouteAdditions();
    if (eligible.length === 0) return;
    const eligibleIds = new Set(eligible.map(({ id }) => id));
    const initiallyOmittedIds = selected
      .filter(({ id }) => !eligibleIds.has(id))
      .map(({ id }) => id);

    setBulkRouteAddBusy(true);
    setBulkRouteAddSummary(null);
    try {
      const summary = await runDeCABulkAddToRoutes(
        eligible,
        (deca) => addDeCAToRoutes(deca),
        gate,
      );
      if (!summary) return;

      summary.omittedIds = [...initiallyOmittedIds, ...summary.omittedIds];
      setSelectedDecaIds(getDeCAIdsToRetry(summary));
      setBulkRouteAddSummary(summary);
    } finally {
      setBulkRouteAddBusy(false);
    }
  };

  const handleBulkEmission = async () => {
      if (transportistaCatalogLoading) {
        setBulkEmissionMessage(
          "Espera a que termine la carga inicial de transportistas antes de emitir.",
        );
        return;
      }
      const gate = bulkEmissionGateRef.current;
      if (gate.isLocked || bulkRouteAddGateRef.current.isLocked) return;
      const drafts = getSelectedDrafts();
      if (drafts.length === 0) {
        setBulkEmissionMessage(
          "Selecciona uno o varios DeCAs en estado BORRADOR para emitir.",
        );
        return;
      }
      if (!gate.tryAcquire()) return;

      try {
        if (
          !window.confirm(
            `¿Emitir ${drafts.length} borrador${drafts.length === 1 ? "" : "es"}? Cada documento se procesará por separado; los ya emitidos no se volverán a emitir.`,
          )
        ) {
          return;
        }

        setBulkEmissionBusy(true);
        setBulkEmissionMessage("");
        const results = await runDeCAEmissionBatch(
          drafts.map((deca) => deca.id),
          (id) => processDeCAEmission(id, true),
        );
        const emittedIds = new Set(
          results
            .filter((result) => result.outcome.status === "emitted")
            .map((result) => result.id),
        );
        setSelectedDecaIds((current) => {
          const next = new Set(current);
          emittedIds.forEach((id) => next.delete(id));
          return next;
        });

        const emittedCount = results.filter(
          (result) => result.outcome.status === "emitted",
        ).length;
        const failed = results.filter(
          (result) => result.outcome.status === "failed",
        );
        const pending = results.filter(
          (result) => result.outcome.status === "pending",
        );
        const details = results.flatMap((result) =>
          result.outcome.status === "emitted"
            ? []
            : [`${result.id}: ${result.outcome.message}`],
        );
        setBulkEmissionMessage(
          `${emittedCount} emitido(s), ${failed.length} fallido(s), ${pending.length} pendiente(s).${details.length ? `\n${details.join("\n")}` : ""}`,
        );
      } finally {
        setBulkEmissionBusy(false);
        gate.release();
      }
  };

  const handleToggleDecaSelection = (id: string, checked: boolean) => {
      if (
        bulkLockRef.current ||
        bulkEmissionGateRef.current.isLocked ||
        bulkRouteAddGateRef.current.isLocked
      ) return;
    setSelectedDecaIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (
      bulkLockRef.current ||
      bulkEmissionGateRef.current.isLocked ||
      bulkRouteAddGateRef.current.isLocked
    ) return;
    const elegibles = decas.filter((d) => d.estado !== "EMITIENDO");
    const elegibleIds = new Set(elegibles.map((d) => d.id));
    const allSelected = elegibles.every((d) => selectedDecaIds.has(d.id));
    setSelectedDecaIds(allSelected ? new Set() : elegibleIds);
  };

  const isBatchValid = (loteId: number, userId: string): boolean => {
    return (
      mountedRef.current &&
      bulkGenerationRef.current === loteId &&
      bulkLockRef.current &&
      bulkLoteUserRef.current === userId &&
      sessionUserIdRef.current === userId
    );
  };

  const handleBulkDelete = async () => {
    if (
      bulkLockRef.current ||
      bulkEmissionGateRef.current.isLocked ||
      bulkRouteAddGateRef.current.isLocked
    ) return;

    const validos = getValidSelection();
    if (validos.length === 0) {
      setBulkSummary(null);
      return;
    }

    const loteId = ++bulkGenerationRef.current;
    bulkLockRef.current = true;
    bulkLoteUserRef.current = null;
    setBulkDeleting(true);

    try {
      const currentUserId = await getCurrentUserId();
      if (!currentUserId) {
        if (
          mountedRef.current &&
          bulkGenerationRef.current === loteId &&
          sessionUserIdRef.current === null
        ) {
          alert("No hay una sesion activa de usuario.");
        }
        return;
      }

      if (
        !mountedRef.current ||
        bulkGenerationRef.current !== loteId ||
        !bulkLockRef.current ||
        sessionUserIdRef.current !== currentUserId
      ) {
        return;
      }

      bulkLoteUserRef.current = currentUserId;
      if (!isBatchValid(loteId, currentUserId)) return;
      if (
        !window.confirm(`¿Eliminar ${validos.length} DeCA(s) seleccionado(s)?`)
      ) {
        return;
      }

      const resultados = {
        confirmados: 0,
        pendientesReintento: 0,
        enVueloMarcados: 0,
        rechazadosFallidos: 0,
        noProcesados: 0,
        total: validos.length,
        errores: {} as Record<string, string>,
        interrupted: false,
      };

      // Procesamiento secuencial: una operación a la vez.
      for (const deca of validos) {
        const uid = await getCurrentUserId();
        if (!isBatchValid(loteId, currentUserId) || uid !== currentUserId) {
          resultados.interrupted = true;
          break;
        }

        let res;
        try {
          res = await deleteDecaDocument(deca, makeDecaDeletionDeps());
        } catch (error) {
          resultados.rechazadosFallidos += 1;
          resultados.errores[deca.id] =
            error instanceof Error ? error.message : String(error);
          continue;
        }

        if (!isBatchValid(loteId, currentUserId)) {
          resultados.interrupted = true;
          break;
        }

        if (res.status === "confirmed" || res.status === "in_flight_insert_marked") {
          setDecas((current) => current.filter((d) => d.id !== deca.id));
          if (res.status === "confirmed") {
            resultados.confirmados += 1;
          } else {
            resultados.enVueloMarcados += 1;
          }
        } else if (res.status === "unconfirmed" && res.queuedForRetry) {
          setDecas((current) => current.filter((d) => d.id !== deca.id));
          resultados.pendientesReintento += 1;
        } else {
          // rejected o unconfirmed sin retry: mantener visible en la lista.
          resultados.rechazadosFallidos += 1;
          resultados.errores[deca.id] =
            res.errorMessage ?? "estado no reconocido";
        }
      }

      // Calcular no procesados (interrumpidos) sin contarlos como borrados ni fallos remotos.
      resultados.noProcesados =
        resultados.total -
        (resultados.confirmados +
          resultados.pendientesReintento +
          resultados.enVueloMarcados +
          resultados.rechazadosFallidos);

      // Solo publicar si el lote sigue válido para esta sesión.
      if (
        mountedRef.current &&
        isBatchValid(loteId, currentUserId) &&
        bulkGenerationRef.current === loteId &&
        bulkLoteUserRef.current === currentUserId &&
        !resultados.interrupted
      ) {
        setSelectedDecaIds(new Set());
        setBulkSummary(resultados);
      }
    } finally {
      // Liberar el bloqueo solo si es el mismo lote; un finally antiguo no
      // desbloquea ni altera un lote nuevo.
      if (bulkGenerationRef.current === loteId) {
        bulkLockRef.current = false;
        bulkLoteUserRef.current = null;
        setBulkDeleting(false);
      }
    }
  };

  const startNewDeCA = () => {
    formModeRef.current = "new";
    setSelectedId(null);
    const nextForm = createEmptyForm(
      transportistas.find((item) => item.esPredeterminado),
    );
    setForm(nextForm);
    formRef.current = nextForm;
    setTransportistaQuery(nextForm.transportista);
    setTransportistaLoadedNotice(false);
    setLoaderQuery("");
    setDestinationQuery("");
    setLoaderLoadedNotice(false);
    setDestinationLoadedNotice(false);
    setPhotoError("");
    setOcrError("");
    setDetectedText(null);
    setSuggestionResults([]);
    setAppliedSuggestions(null);
    defaultDateRef.current = getToday();
    editedFieldsRef.current.clear();
    manuallyEditedFieldsRef.current.clear();
    navigateToView("form");
  };

  const saveCurrentPlate = () => {
    const value = normalizePlate(formRef.current.matriculaVehiculo);
    if (!value || plates.some((plate) => normalizePlate(plate.valor) === value))
      return;
    const now = new Date().toISOString();
    setPlates((current) => [
      { id: createRecipientId(), valor: value, createdAt: now, updatedAt: now },
      ...current,
    ]);
    setPlateStorageWarning(false);
  };

  const saveEditedPlate = (plate: MatriculaHabitual) => {
    const value = normalizePlate(plateEditValue);
    if (
      !value ||
      plates.some(
        (item) => item.id !== plate.id && normalizePlate(item.valor) === value,
      )
    ) {
      setPlateManagerMessage("Escribe una matrícula única para guardarla.");
      return;
    }
    setPlates((current) =>
      current.map((item) =>
        item.id === plate.id
          ? { ...item, valor: value, updatedAt: new Date().toISOString() }
          : item,
      ),
    );
    setEditingPlateId(null);
    setPlateManagerMessage("");
    setPlateStorageWarning(false);
  };

  const deletePlate = (plate: MatriculaHabitual) => {
    if (!window.confirm(`¿Eliminar la matrícula habitual ${plate.valor}?`))
      return;
    setPlates((current) => current.filter((item) => item.id !== plate.id));
    setPlateStorageWarning(false);
  };

  const editSelectedDeCA = () => {
    if (!selectedDeCA || !isSelectedDeCADraft) return;
    formModeRef.current = "existing";
    const next: DeCAForm = {
      fecha: selectedDeCA.fecha ?? getToday(),
      cargador: selectedDeCA.cargador ?? "",
      cargadorId: selectedDeCA.cargadorId ?? "",
      cargadorNif: selectedDeCA.cargadorNif ?? "",
      ...transportistaFieldsFromDeCA(selectedDeCA),
      destinatario: selectedDeCA.destinatario ?? "",
      destinatarioNif: selectedDeCA.destinatarioNif ?? "",
      destinatarioCodigoPostal:
        selectedDeCA.destinatarioCodigoPostal ?? "",
      destinatarioPais: selectedDeCA.destinatarioPais ?? "",
      destinatarioTelefono: selectedDeCA.destinatarioTelefono ?? "",
      tipoParada: selectedDeCA.tipoParada,
      direccionDestino: selectedDeCA.direccionDestino ?? "",
      ciudadDestino: selectedDeCA.ciudadDestino ?? "",
      mercancia: selectedDeCA.mercancia ?? "",
      numeroBultos: selectedDeCA.numeroBultos ?? "",
      pesoKg: selectedDeCA.pesoKg ?? "",
      referenciaAlbaran: selectedDeCA.referenciaAlbaran ?? "",
      matriculaVehiculo: selectedDeCA.matriculaVehiculo ?? "",
      notas: selectedDeCA.notas ?? "",
      fotoAlbaran: selectedDeCA.fotoAlbaran,
      nombreFotoAlbaran: selectedDeCA.nombreFotoAlbaran,
    };
    formRef.current = next;
    setForm(next);
    setTransportistaQuery(next.transportista);
    setTransportistaLoadedNotice(false);
    setLoaderQuery("");
    setDestinationQuery("");
    setPhotoError("");
    setOcrError("");
    setDetectedText(null);
    editedFieldsRef.current.clear();
    manuallyEditedFieldsRef.current.clear();
    navigateToView("form");
  };

  const handleDecaCsvFile = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    setDecaCsvImportMessage("");
    setDecaCsvReadError("");
    setDecaCsvIdentityChoices({});
    if (!file) return;

    try {
      setDecaCsvPreview(previewDecasCsv(await file.text(), decas));
    } catch {
      setDecaCsvPreview(null);
      setDecaCsvReadError("No se pudo leer el archivo CSV.");
    }
  };

  const downloadDecaCsvTemplate = () => {
    const url = URL.createObjectURL(
      new Blob([decaTemplateCsv()], { type: "text/csv;charset=utf-8" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "plantilla-decas-logiroute.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const parsedCsvDecas =
    decaCsvPreview?.rows.flatMap((row) =>
      row.deca && !row.reason ? [row.deca] : [],
    ) ?? [];
  const decaCsvIdentityGroups = decaCsvPreview
    ? resolveDeCACsvIdentityGroups(
        decaCsvPreview,
        companies,
        transportistas,
        decaCsvIdentityChoices,
      )
    : [];
  const validCsvDecas = decaCsvPreview
    ? resolveDeCACsvRows(decaCsvPreview, decaCsvIdentityGroups)
    : [];
  const unresolvedCsvIdentityGroups = decaCsvIdentityGroups.filter(
    (group) => group.status !== "resolved",
  );
  const invalidCsvRows =
    decaCsvPreview?.rows.filter((row) => Boolean(row.reason)) ?? [];

  const bulkCommonErrors: Partial<Record<"fecha" | "cargador" | "matriculaVehiculo", string>> = {};
  if (!bulkCommon.fecha.trim()) {
    bulkCommonErrors.fecha = "La fecha es obligatoria.";
  } else {
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(bulkCommon.fecha);
    if (dateMatch) {
      const [, year, month, day] = dateMatch;
      const parsedDate = new Date(0);
      parsedDate.setUTCHours(0, 0, 0, 0);
      parsedDate.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
      if (
        parsedDate.getUTCFullYear() !== Number(year) ||
        parsedDate.getUTCMonth() !== Number(month) - 1 ||
        parsedDate.getUTCDate() !== Number(day)
      ) {
        bulkCommonErrors.fecha = "Introduce una fecha válida.";
      }
    } else {
      bulkCommonErrors.fecha = "La fecha debe tener un formato válido.";
    }
  }
  if (!bulkCommon.cargador.trim()) {
    bulkCommonErrors.cargador = "El cargador es obligatorio.";
  } else if (bulkCommon.cargadorId) {
    const selectedLoader = companies.find(
      (company) => company.id === bulkCommon.cargadorId,
    );
    if (
      !selectedLoader ||
      normalizeRecipientText(selectedLoader.nombre) !==
        normalizeRecipientText(bulkCommon.cargador) ||
      (bulkCommon.cargadorNif ?? "").replace(/\s+/g, "").toUpperCase() !==
        selectedLoader.nif.replace(/\s+/g, "").toUpperCase()
    ) {
      bulkCommonErrors.cargador =
        "La ficha de cargador seleccionada ya no coincide. Selecciona una ficha concreta.";
    }
  } else if (matchingCompanyNames(bulkCommon.cargador).length > 1) {
    bulkCommonErrors.cargador =
      "Hay varias fichas de cargador coincidentes; selecciona una ficha concreta.";
  }
  if (!normalizePlate(bulkCommon.matriculaVehiculo)) {
    bulkCommonErrors.matriculaVehiculo =
      "La matrícula del vehículo es obligatoria.";
  }
  const bulkLineErrors = bulkLines.map((line) => {
    const errors: {
      destinatario?: string;
      ciudadDestino?: string;
      mercancia?: string;
      numeroBultos?: string;
      pesoKg?: string;
    } = {};
    if (!line.destinatario.trim()) {
      errors.destinatario = "El destinatario es obligatorio.";
    } else {
      const nameMatches = matchingCompanyNames(line.destinatario);
      if (line.destinatarioNif.trim()) {
        const normalizedNif = line.destinatarioNif
          .replace(/\s+/g, "")
          .toUpperCase();
        const nifMatches = companies.filter(
          (company) =>
            company.nif.replace(/\s+/g, "").toUpperCase() === normalizedNif,
        );
        const selectedMatches = nameMatches.filter(
          (company) =>
            company.nif.replace(/\s+/g, "").toUpperCase() === normalizedNif,
        );
        if (nifMatches.length > 1) {
          errors.destinatario =
            "Hay varias fichas de destinatario con el mismo NIF; no se pueden distinguir con los datos actuales.";
        } else if (selectedMatches.length !== 1) {
          errors.destinatario =
            "La ficha de destinatario ya no coincide. Selecciona una ficha concreta.";
        }
      } else if (nameMatches.length > 1) {
        errors.destinatario =
          "Hay varias fichas de destinatario coincidentes; selecciona una ficha concreta.";
      }
    }
    if (!line.ciudadDestino.trim()) {
      errors.ciudadDestino = "La ciudad de destino es obligatoria.";
    }
    if (!line.mercancia.trim()) {
      errors.mercancia = "La mercancía es obligatoria.";
    }
    if (
      !/^\d+$/.test(line.numeroBultos.trim()) ||
      !Number.isSafeInteger(Number(line.numeroBultos)) ||
      Number(line.numeroBultos) < 0
    ) {
      errors.numeroBultos = "Introduce un número entero igual o superior a 0.";
    }
    const normalizedWeight = line.pesoKg.trim().replace(",", ".");
    if (
      !/^\d+(?:\.\d+)?$/.test(normalizedWeight) ||
      !Number.isFinite(Number(normalizedWeight)) ||
      Number(normalizedWeight) < 0
    ) {
      errors.pesoKg = "Introduce un número igual o superior a 0.";
    }
    return errors;
  });
  const hasBulkValidationErrors =
    Object.keys(bulkCommonErrors).length > 0 ||
    bulkLines.length === 0 ||
    bulkLineErrors.some((errors) => Object.keys(errors).length > 0);
  const hasSavedBulkLines = Object.values<BulkDeCALineResult>(bulkResults).some(
    (result) => result.saved,
  );

  const selectBulkLoaderCompany = (company: EmpresaHabitual) => {
    setBulkCommon((current) => ({
      ...current,
      cargador: company.nombre,
      cargadorId: company.id,
      cargadorNif: company.nif,
    }));
    setBulkOpenSuggestion(null);
  };

  const selectBulkDestinationCompany = (
    lineId: string,
    company: EmpresaHabitual,
  ) => {
    setBulkLines((current) =>
      current.map((line) =>
        line.id === lineId
          ? {
              ...line,
              destinatario: company.nombre,
              destinatarioNif: company.nif,
              destinatarioCodigoPostal: company.codigoPostal,
              destinatarioPais:
                manuallyEditedBulkRecipientCountriesRef.current.has(lineId)
                  ? line.destinatarioPais
                  : company.pais,
              destinatarioTelefono: line.destinatarioTelefono || company.telefono,
              direccionDestino: company.direccion,
              ciudadDestino: company.ciudad,
            }
          : line,
      ),
    );
    setBulkOpenSuggestion(null);
    setBulkResults((current) => {
      const next = { ...current };
      delete next[lineId];
      return next;
    });
  };

  const selectBulkTransportista = (item: TransportistaHabitual) => {
    bulkTransportistaTouchedRef.current = true;
    setBulkCommon((current) => ({
      ...current,
      ...selectTransportistaFields(
        transportistaFieldsFromDeCA(current),
        item,
      ),
    }));
    setBulkOpenSuggestion(null);
  };

  const updateBulkTransportista = (value: string) => {
    bulkTransportistaTouchedRef.current = true;
    setBulkCommon((current) => {
      const currentTransportistaFields = transportistaFieldsFromDeCA(current);
      const selectedProfile = findTransportistaProfileForFields(
        currentTransportistaFields,
        transportistas,
      );
      return {
        ...current,
        ...editTransportistaIdentityFields(
          currentTransportistaFields,
          "transportista",
          value,
          selectedProfile,
        ),
      };
    });
  };

  const openBulkPanel = () => {
    if (!hasSavedBulkLines) {
      bulkTransportistaTouchedRef.current = false;
      manuallyEditedBulkRecipientCountriesRef.current.clear();
      const defaultTransportista = transportistas.find(
        (item) => item.esPredeterminado,
      );
      const nextBulkCommon = {
        fecha: getToday(),
        cargador: "",
        cargadorId: "",
        cargadorNif: "",
        matriculaVehiculo: "",
        transportista: defaultTransportista?.nombre ?? "",
        transportistaId: defaultTransportista?.id ?? "",
        transportistaNif: defaultTransportista?.nif ?? "",
        transportistaDireccion: defaultTransportista?.direccion ?? "",
        transportistaCiudad: defaultTransportista?.ciudad ?? "",
        transportistaCodigoPostal: defaultTransportista?.codigoPostal ?? "",
        transportistaProvincia: defaultTransportista?.provincia ?? "",
        transportistaPais: defaultTransportista?.pais ?? "",
        transportistaTelefono: defaultTransportista?.telefono ?? "",
        transportistaEmail: defaultTransportista?.email ?? "",
        transportistaNotas: defaultTransportista?.notas ?? "",
      };
      bulkCommonRef.current = nextBulkCommon;
      setBulkCommon(nextBulkCommon);
      setBulkLines([
        {
          id:
            globalThis.crypto?.randomUUID?.() ??
            `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          destinatario: "",
          destinatarioNif: "",
          destinatarioCodigoPostal: "",
          destinatarioPais: "",
          destinatarioTelefono: "",
          tipoParada: "",
          direccionDestino: "",
          ciudadDestino: "",
          mercancia: "",
          numeroBultos: "",
          pesoKg: "",
        },
      ]);
      setBulkOpenSuggestion(null);
      setBulkResults({});
      setBulkMessage("");
      setBulkError("");
    }
    bulkPanelOpenRef.current = true;
    handleOpenModal("decaBulk");
  };

  const confirmBulkDecas = async () => {
    if (
      hasBulkValidationErrors ||
      bulkInProgressRef.current ||
      bulkLines.length === 0
    ) {
      return;
    }

    bulkInProgressRef.current = true;
    setBulkSaving(true);
    setBulkMessage("");
    setBulkError("");

    try {
      const userId = await getCurrentUserId();
      if (!userId) {
        setBulkError(
          "Tu sesión no es válida o ha caducado. Inicia sesión de nuevo antes de crear DeCAs.",
        );
        return;
      }

      const nextResults = { ...bulkResults };
      const insertedDecas: DeCA[] = [];
      for (const [index, line] of bulkLines.entries()) {
        if (nextResults[line.id]?.saved) continue;
        const now = new Date().toISOString();
        const deca: DeCA = {
          id:
            globalThis.crypto?.randomUUID?.() ??
            `${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`,
          fecha: bulkCommon.fecha.trim(),
          cargador: bulkCommon.cargador.trim(),
          cargadorId: bulkCommon.cargadorId?.trim() || undefined,
          cargadorNif: bulkCommon.cargadorNif?.trim() || undefined,
          matriculaVehiculo: normalizePlate(bulkCommon.matriculaVehiculo),
          ...transportistaFieldsFromDeCA(bulkCommon),
          destinatario: line.destinatario.trim(),
          destinatarioNif: line.destinatarioNif.trim() || undefined,
          destinatarioCodigoPostal: line.destinatarioCodigoPostal.trim() || undefined,
          destinatarioPais: line.destinatarioPais.trim() || undefined,
          destinatarioTelefono: line.destinatarioTelefono.trim() || undefined,
          tipoParada: (line.tipoParada.trim() as "entrega" | "recogida") || undefined,
          direccionDestino: line.direccionDestino,
          ciudadDestino: line.ciudadDestino.trim(),
          mercancia: line.mercancia.trim(),
          numeroBultos: line.numeroBultos.trim(),
          pesoKg: line.pesoKg.trim().replace(",", "."),
          referenciaAlbaran: "",
          notas: "",
          estado: "borrador",
          createdAt: now,
          updatedAt: now,
        };

        try {
          const inserted = await insertUserDeca(deca);
          const reference = { id: inserted.id, userId: inserted.user_id };
          addRemoteDecaReference(DECA_REMOTE_IDS_STORAGE_KEY, reference);
          if (remoteDecaUserIdRef.current === inserted.user_id) {
            remoteDecaIdsRef.current.add(inserted.id);
          }
          insertedDecas.push(mapSupabaseDecaToLocal(inserted));
          nextResults[line.id] = { saved: true };
        } catch (error) {
          nextResults[line.id] = {
            saved: false,
            error:
              error instanceof Error
                ? error.message
                : "Error desconocido al guardar el DeCA.",
          };
        }
      }
      setBulkResults(nextResults);

      let refreshError = "";
      try {
        const refreshedRows = await listUserDecas();
        const refreshedDecas: DeCA[] = [];
        for (const row of refreshedRows) {
          addRemoteDecaReference(DECA_REMOTE_IDS_STORAGE_KEY, {
            id: row.id,
            userId: row.user_id,
          });
          if (row.user_id === userId) remoteDecaIdsRef.current.add(row.id);
          if (row.deleted_at === null) {
            refreshedDecas.push(mapSupabaseDecaToLocal(row));
          }
        }
        const refreshedIds = new Set(refreshedDecas.map((deca) => deca.id));
        for (const deca of insertedDecas) {
          if (!refreshedIds.has(deca.id)) refreshedDecas.push(deca);
        }
        setDecas((current) => [
          ...refreshedDecas,
          ...current.filter((deca) => !refreshedIds.has(deca.id)),
        ]);
      } catch (error) {
        console.error("No se pudo recargar la lista de DeCAs masivos.", error);
        refreshError =
          " No se pudo actualizar la lista desde Supabase; las filas confirmadas se muestran localmente.";
        if (insertedDecas.length > 0) {
          const insertedIds = new Set(insertedDecas.map((deca) => deca.id));
          setDecas((current) => [
            ...insertedDecas.filter(
              (deca) => !current.some((item) => item.id === deca.id),
            ),
            ...current.filter((deca) => !insertedIds.has(deca.id)),
          ]);
        }
      }

      const savedCount = Object.values<BulkDeCALineResult>(nextResults).filter(
        (result) => result.saved,
      ).length;
      const failedLines = bulkLines.flatMap((line, index) =>
        nextResults[line.id]?.saved
          ? []
          : [
              `Línea ${index + 1}: ${
                nextResults[line.id]?.error ?? "No se pudo guardar este DeCA."
              }`,
            ],
      );
      if (failedLines.length === 0) {
        setBulkMessage(
          `${savedCount} DeCAs creados y sincronizados correctamente.${refreshError}`,
        );
        handleCloseModal("decaBulk");
      } else {
        setBulkError(
          `${savedCount} DeCAs creados y sincronizados; ${failedLines.length} no se pudieron guardar.${refreshError}\n${failedLines.join("\n")}\nLas líneas ya confirmadas no se reenviarán al reintentar.`,
        );
      }
    } catch (error) {
      console.error("No se pudo confirmar la creación masiva de DeCAs.", error);
      setBulkError(
        `No se pudo validar la sesión o completar la creación. Inicia sesión de nuevo e inténtalo otra vez.${error instanceof Error ? ` ${error.message}` : ""}`,
      );
    } finally {
      bulkInProgressRef.current = false;
      setBulkSaving(false);
    }
  };

  const confirmDecaCsvImport = async () => {
    if (
      !decaCsvPreview ||
      decaCsvPreview.headerError ||
      parsedCsvDecas.length === 0 ||
      unresolvedCsvIdentityGroups.length > 0 ||
      decaCsvImportInProgressRef.current
    ) {
      return;
    }

    decaCsvImportInProgressRef.current = true;
    setDecaCsvImporting(true);
    setDecaCsvImportMessage("");
    setDecaCsvImportError("");

    try {
      const userId = await getCurrentUserId();
      if (!userId) {
        setDecaCsvImportError(
          "Tu sesión no es válida o ha caducado. Inicia sesión de nuevo antes de importar los DeCAs.",
        );
        return;
      }

      const resolvedById = new Map(
        validCsvDecas.map((deca) => [deca.id, deca]),
      );
      const validRows = decaCsvPreview.rows.flatMap((row) => {
        if (!row.deca || row.reason) return [];
        const deca = resolvedById.get(row.deca.id);
        return deca ? [{ rowNumber: row.rowNumber, deca }] : [];
      });
      const insertedDecas: DeCA[] = [];
      const failedRows: { rowNumber: number; message: string }[] = [];

      for (const row of validRows) {
        try {
          const inserted = await insertUserDeca(row.deca);
          const reference = { id: inserted.id, userId: inserted.user_id };
          addRemoteDecaReference(DECA_REMOTE_IDS_STORAGE_KEY, reference);
          if (remoteDecaUserIdRef.current === inserted.user_id) {
            remoteDecaIdsRef.current.add(inserted.id);
          }
          insertedDecas.push(mapSupabaseDecaToLocal(inserted));
        } catch (error) {
          failedRows.push({
            rowNumber: row.rowNumber,
            message:
              error instanceof Error
                ? error.message
                : "Error desconocido al guardar el DeCA.",
          });
        }
      }

      let refreshError = "";
      try {
        const refreshedRows = await listUserDecas();
        const refreshedDecas: DeCA[] = [];
        for (const row of refreshedRows) {
          addRemoteDecaReference(DECA_REMOTE_IDS_STORAGE_KEY, {
            id: row.id,
            userId: row.user_id,
          });
          if (row.user_id === userId) remoteDecaIdsRef.current.add(row.id);
          if (row.deleted_at === null) {
            refreshedDecas.push(mapSupabaseDecaToLocal(row));
          }
        }
        const refreshedIds = new Set(refreshedDecas.map((deca) => deca.id));
        for (const deca of insertedDecas) {
          if (!refreshedIds.has(deca.id)) refreshedDecas.push(deca);
        }
        setDecas((current) => {
          const merged = current.filter((deca) => !refreshedIds.has(deca.id));
          return [...refreshedDecas, ...merged];
        });
      } catch (error) {
        console.error(
          "No se pudo recargar la lista de DeCAs importados.",
          error,
        );
        refreshError =
          " No se pudo actualizar la lista desde Supabase; las filas confirmadas se muestran localmente.";
        if (insertedDecas.length > 0) {
          const insertedIds = new Set(insertedDecas.map((deca) => deca.id));
          setDecas((current) => [
            ...insertedDecas.filter(
              (deca) => !current.some((item) => item.id === deca.id),
            ),
            ...current.filter((deca) => !insertedIds.has(deca.id)),
          ]);
        }
      }

      if (failedRows.length === 0) {
        setDecaCsvImportMessage(
          `${insertedDecas.length} DeCAs importados y sincronizados correctamente.${refreshError}`,
        );
      } else {
        setDecaCsvImportError(
          `${insertedDecas.length} importados y sincronizados; ${failedRows.length} no se pudieron guardar.${refreshError}\n${failedRows
            .map((row) => `Fila ${row.rowNumber}: ${row.message}`)
            .join("\n")}`,
        );
      }

      handleCloseModal("decaCsv");
      setDecaCsvPreview(null);
      setDecaCsvReadError("");
    } catch (error) {
      console.error("No se pudo confirmar la importación CSV de DeCAs.", error);
      setDecaCsvImportError(
        `No se pudo validar la sesión o completar la importación. Inicia sesión de nuevo e inténtalo otra vez.${error instanceof Error ? ` ${error.message}` : ""}`,
      );
    } finally {
      decaCsvImportInProgressRef.current = false;
      setDecaCsvImporting(false);
    }
  };

  const inputClass =
    "w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-800 outline-none transition focus:border-blue-600 focus:ring-2 focus:ring-blue-100";
  const labelClass = "mb-1.5 block text-xs font-bold text-slate-600";

  return (
    <div className="min-h-full bg-slate-50 px-3 py-3 sm:px-6 sm:py-6">
      <div className="mx-auto max-w-5xl">
        <nav
          aria-label="Secciones DeCAs"
          className="mb-3 flex flex-nowrap gap-1 overflow-x-auto whitespace-nowrap border-b border-slate-200 [&::-webkit-scrollbar]:hidden"
          style={{ scrollbarWidth: "none" }}
        >
          <button
            type="button"
            onClick={() => navigateToView("list")}
            aria-current={
              view !== "companies" && view !== "carriers" ? "page" : undefined
            }
            className={`min-h-10 shrink-0 border-b-2 px-2.5 py-2 text-xs font-bold whitespace-nowrap sm:text-sm ${view !== "companies" && view !== "carriers" ? "border-blue-700 text-blue-700" : "border-transparent text-slate-500"}`}
          >
            DeCAs
          </button>
          <button
            type="button"
            onClick={() => {
              openCompanyManager();
            }}
            aria-current={view === "companies" ? "page" : undefined}
            className={`min-h-10 shrink-0 border-b-2 px-2.5 py-2 text-xs font-bold whitespace-nowrap sm:text-sm ${view === "companies" ? "border-blue-700 text-blue-700" : "border-transparent text-slate-500"}`}
          >
            Empresas
          </button>
          <button
            type="button"
            onClick={openTransportistaManager}
            aria-current={view === "carriers" ? "page" : undefined}
            className={`min-h-10 shrink-0 border-b-2 px-2.5 py-2 text-xs font-bold whitespace-nowrap sm:text-sm ${view === "carriers" ? "border-blue-700 text-blue-700" : "border-transparent text-slate-500"}`}
          >
            Transportistas
          </button>
        </nav>

        {companyLoadError && (
          <p
            role="alert"
            className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900"
          >
            {companyLoadError}
          </p>
        )}
        {companySyncNotice &&
          !(transportistaSyncEnabled && companyUnsyncedRows.length === 0) && (
          <p
            role="status"
            className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900"
          >
            {companySyncNotice}
          </p>
        )}
        {companyUnsyncedRows.length > 0 && (
          <div className="mb-4 rounded-lg border border-orange-300 bg-orange-50 p-3 text-sm text-orange-900">
            <p className="font-bold">
              {companyUnsyncedRows.length === 1
                ? "1 empresa local no coincide con claridad con la lista remota."
                : `${companyUnsyncedRows.length} empresas locales no coinciden con claridad con la lista remota.`}{" "}
              Revisa cada diferencia y elige qué hacer.
            </p>
            <ul className="mt-2 space-y-2">
              {companyUnsyncedRows.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-col gap-2 rounded-lg bg-white p-2 sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="break-all">
                    <span className="font-bold">{row.nombre}</span> —{" "}
                    {row.direccion}, {row.ciudad}
                    {row.codigoPostal ? ` (CP ${row.codigoPostal})` : ""} — id{" "}
                    {row.id}
                  </span>
                  <button
                    type="button"
                    onClick={() => void removeLocalUnsyncedCopy(row)}
                    className="shrink-0 self-start rounded-lg border border-red-300 px-3 py-1 font-bold text-red-700 transition hover:bg-red-50 sm:self-auto"
                  >
                    Descartar copia local
                  </button>
                  <button
                    type="button"
                    onClick={() => void uploadLocalUnsyncedCopy(row)}
                    className="shrink-0 self-start rounded-lg border border-blue-300 px-3 py-1 font-bold text-blue-800 transition hover:bg-blue-50 sm:self-auto"
                  >
                    Subir a la nube
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {companyMigrationNotice && (
          <p
            role="status"
            className="mb-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"
          >
            {companyMigrationNotice}
          </p>
        )}
        {companyUpdateError && (
          <p
            role="alert"
            className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800"
          >
            {companyUpdateError}
          </p>
        )}
        {companyStorageWarning && (
          <p
            role="status"
            className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800"
          >
            No se pudieron leer o guardar las Empresas habituales. La aplicación
            sigue disponible; revisa el almacenamiento del navegador.
          </p>
        )}

        {plateStorageWarning && (
          <p
            role="status"
            className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800"
          >
            No se pudieron leer o guardar las matrículas habituales. La
            aplicación sigue disponible.
          </p>
        )}

        {transportistaStorageWarning && (
          <p
            role="status"
            className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800"
          >
            No se pudieron leer o guardar los transportistas habituales. La
            aplicación sigue disponible.
          </p>
        )}
        {transportistaCatalogLoading &&
          (view === "form" || bulkPanelOpen) && (
            <p role="status" className="mb-4 text-sm text-slate-600">
              Cargando el catálogo de transportistas. Puedes completar otros
              datos; la emisión esperará a que termine esta comprobación.
            </p>
          )}
        {transportistaLoadError && view !== "carriers" && (
          <p
            role="status"
            className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900"
          >
            {transportistaLoadError} Si no hay una ficha local válida, puedes
            seleccionar o completar el transportista manualmente.
          </p>
        )}

        {view === "companies" && (
          <DestinatariosManager
            recipients={companies}
            onChange={updateCompanies}
            initialAction={companyManagerAction}
            onClose={() => {
              setCompanyManagerAction(undefined);
              handleCloseManager(companyManagerReturnView.current);
            }}
          />
        )}

        {view === "carriers" && (
          <>
            {(!transportistaSyncEnabled || hasPendingTransportistaChanges || isMigratingTransportistas) && (
              <p role="status" className="mb-3 text-sm text-slate-600">
                {isMigratingTransportistas
                  ? "Migrando transportistas..."
                  : transportistaSyncEnabled
                    ? "Hay cambios locales pendientes o con error."
                    : "Sincronización no activada; los cambios se guardan localmente."}
              </p>
            )}
            {transportistaLoadError && (
              <p
                role="status"
                className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900"
              >
                {transportistaLoadError}
              </p>
            )}
            {transportistaSyncError && (
              <p
                role="alert"
                className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800"
              >
                {transportistaSyncError}
              </p>
            )}
            {(!transportistaSyncEnabled || hasPendingTransportistaChanges || isMigratingTransportistas) && <div className="mb-4">
              <button
                type="button"
                onClick={() => {
                  if (transportistaSyncEnabledRef.current) {
                    void enqueueTransportistaSync();
                  } else {
                    void migrateLocalTransportistas();
                  }
                }}
                disabled={isMigratingTransportistas}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
              >
                <CloudUpload aria-hidden="true" size={16} />
                {isMigratingTransportistas
                  ? "Migrando transportistas..."
                  : transportistaSyncEnabled
                    ? "Reintentar sincronización"
                    : "Migrar y activar sincronización"}
              </button>
            </div>}
            <TransportistasManager
              transportistas={transportistas}
              onChange={updateTransportistas}
              onClose={() =>
                handleCloseManager(transportistaManagerReturnView.current)
              }
            />
          </>
        )}

        {view === "list" && remoteLoading && (
          <p
            className="border-y border-slate-200 bg-white px-5 py-6 text-center text-sm text-slate-600"
            role="status"
          >
            Cargando DeCAs...
          </p>
        )}

        {view === "list" && remoteError && (
          <p
            className="border-y border-amber-200 bg-amber-50 px-5 py-6 text-center text-sm text-amber-900"
            role="status"
          >
            No se han podido cargar tus DeCAs desde el servidor. Tus datos
            locales se conservan y siguen visibles en este dispositivo.
          </p>
        )}

        {view === "list" && decaStorageError && (
          <p
            className="border-y border-amber-200 bg-amber-50 px-5 py-6 text-center text-sm text-amber-900"
            role="status"
          >
            No se pudieron cargar o guardar los DeCAs locales. Revisa el almacenamiento del navegador.
          </p>
        )}

        {view === "list" && !remoteLoading && (
          <>
            <div className="mb-3 flex flex-col justify-between gap-2 sm:flex-row sm:items-end sm:gap-4">
              <div>
                <h1 className="text-2xl font-black text-slate-900">
                  Mis DeCAs
                </h1>
                <p className="mt-1 text-sm text-slate-500">
                  Documentos de control de transporte
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={bulkSaving}
                  onClick={() => {
                    handleOpenModal("decaCsv");
                    setDecaCsvPreview(null);
                    setDecaCsvReadError("");
                    setDecaCsvImportMessage("");
                    setDecaCsvImportError("");
                  }}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50"
                >
                  <Upload size={17} /> Importar desde CSV
                </button>
                <button
                  type="button"
                  disabled={bulkSaving}
                  onClick={openBulkPanel}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-bold text-blue-800 shadow-sm transition hover:bg-blue-100"
                >
                  <Plus size={17} /> DeCA masivo
                </button>
                <button
                  type="button"
                  disabled={bulkSaving}
                  onClick={startNewDeCA}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-blue-800"
                >
                  <Plus size={17} /> Nuevo DeCA
                </button>
              </div>
            </div>

            {decaCsvImportMessage && (
              <p
                role="status"
                className="mb-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"
              >
                {decaCsvImportMessage}
              </p>
            )}
            {decaCsvImportError && (
              <p
                role="alert"
                className="mb-4 whitespace-pre-line rounded-lg bg-red-50 p-3 text-sm text-red-800"
              >
                {decaCsvImportError}
              </p>
            )}
            {bulkMessage && (
              <p
                role="status"
                className="mb-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"
              >
                {bulkMessage}
              </p>
            )}
            {bulkError && !bulkPanelOpen && (
              <p
                role="alert"
                className="mb-4 whitespace-pre-line rounded-lg bg-red-50 p-3 text-sm text-red-800"
              >
                {bulkError}
              </p>
            )}

            {bulkPanelOpen && (
              <section
                aria-labelledby="bulk-deca-title"
                className="mb-5 space-y-4 rounded-lg border border-blue-200 bg-white p-4"
              >
                <div>
                  <h2 id="bulk-deca-title" className="font-bold text-slate-900">
                    Crear DeCAs en bloque
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Los datos comunes se aplicarán a cada línea. Cada línea
                    válida se guardará como un DeCA borrador independiente.
                  </p>
                </div>

                <fieldset
                  disabled={bulkSaving || hasSavedBulkLines}
                  className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
                >
                  <div>
                    <label className={labelClass} htmlFor="bulk-deca-date">
                      Fecha
                    </label>
                    <input
                      id="bulk-deca-date"
                      className={inputClass}
                      type="date"
                      value={bulkCommon.fecha}
                      onChange={(event) =>
                        setBulkCommon((current) => ({
                          ...current,
                          fecha: event.target.value,
                        }))
                      }
                      aria-invalid={Boolean(bulkCommonErrors.fecha)}
                      aria-describedby={
                        bulkCommonErrors.fecha
                          ? "bulk-deca-date-error"
                          : undefined
                      }
                    />
                    {bulkCommonErrors.fecha && (
                      <p
                        id="bulk-deca-date-error"
                        className="mt-1 text-xs text-red-700"
                        role="alert"
                      >
                        {bulkCommonErrors.fecha}
                      </p>
                    )}
                  </div>
                  <div className="relative">
                    <label className={labelClass} htmlFor="bulk-deca-loader">
                      Cargador
                    </label>
                    <input
                      id="bulk-deca-loader"
                      className={inputClass}
                      value={bulkCommon.cargador}
                      onFocus={() => setBulkOpenSuggestion("loader")}
                      onChange={(event) => {
                        const value = event.target.value;
                        setBulkCommon((current) => ({
                          ...current,
                          cargador: value,
                          ...(value !== current.cargador
                            ? { cargadorId: "", cargadorNif: "" }
                            : {}),
                        }));
                        setBulkOpenSuggestion("loader");
                      }}
                      placeholder="Buscar empresa o escribir cargador"
                      aria-label="Cargador común"
                      aria-autocomplete="list"
                      aria-expanded={
                        bulkOpenSuggestion === "loader" &&
                        Boolean(bulkCommon.cargador.trim()) &&
                        matchingCompanies(bulkCommon.cargador).length > 0
                      }
                      aria-controls="bulk-deca-loader-options"
                      aria-invalid={Boolean(bulkCommonErrors.cargador)}
                      aria-describedby={
                        bulkCommonErrors.cargador
                          ? "bulk-deca-loader-error"
                          : undefined
                      }
                    />
                    {bulkCommonErrors.cargador && (
                      <p
                        id="bulk-deca-loader-error"
                        className="mt-1 text-xs text-red-700"
                        role="alert"
                      >
                        {bulkCommonErrors.cargador}
                      </p>
                    )}
                    {bulkOpenSuggestion === "loader" &&
                      bulkCommon.cargador.trim() &&
                      matchingCompanies(bulkCommon.cargador).length > 0 && (
                        <ul
                          id="bulk-deca-loader-options"
                          className="absolute inset-x-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg"
                          role="listbox"
                          aria-label="Empresas habituales para el cargador"
                        >
                          {matchingCompanies(bulkCommon.cargador)
                            .slice(0, 10)
                            .map((company) => (
                              <li key={company.id}>
                                <button
                                  type="button"
                                  role="option"
                                  aria-selected={false}
                                  onClick={() =>
                                    selectBulkLoaderCompany(company)
                                  }
                                  className="w-full border-b border-slate-100 px-3 py-2.5 text-left hover:bg-blue-50"
                                >
                                  <span className="block text-sm font-bold text-slate-800">
                                    {company.nombre}
                                  </span>
                                  <span className="block text-xs text-slate-500">
                                    {[
                                      company.direccion,
                                      company.codigoPostal,
                                      company.ciudad,
                                    ]
                                      .filter(Boolean)
                                      .join(", ")}
                                    {company.nif ? ` · NIF ${company.nif}` : ""}
                                  </span>
                                </button>
                              </li>
                            ))}
                        </ul>
                      )}
                  </div>
                  <div className="relative">
                    <label className={labelClass} htmlFor="bulk-deca-carrier">
                      Transportista habitual (opcional)
                    </label>
                    <input
                      id="bulk-deca-carrier"
                      className={inputClass}
                      value={bulkCommon.transportista}
                      onFocus={() => setBulkOpenSuggestion("carrier")}
                      onChange={(event) => {
                        updateBulkTransportista(event.target.value);
                        setBulkOpenSuggestion("carrier");
                      }}
                      placeholder="Buscar transportista o escribir manualmente"
                      aria-label="Transportista común, opcional"
                      aria-autocomplete="list"
                      aria-expanded={
                        bulkOpenSuggestion === "carrier" &&
                        Boolean(bulkCommon.transportista.trim()) &&
                        matchingTransportistas(bulkCommon.transportista)
                          .length > 0
                      }
                      aria-controls="bulk-deca-carrier-options"
                    />
                    {bulkOpenSuggestion === "carrier" &&
                      bulkCommon.transportista.trim() &&
                      matchingTransportistas(bulkCommon.transportista).length >
                        0 && (
                        <ul
                          id="bulk-deca-carrier-options"
                          className="absolute inset-x-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg"
                          role="listbox"
                          aria-label="Transportistas habituales"
                        >
                          {matchingTransportistas(bulkCommon.transportista)
                            .slice(0, 10)
                            .map((item) => (
                              <li key={item.id}>
                                <button
                                  type="button"
                                  role="option"
                                  aria-selected={false}
                                  onClick={() => selectBulkTransportista(item)}
                                  className="w-full border-b border-slate-100 px-3 py-2.5 text-left hover:bg-blue-50"
                                >
                                  <span className="block text-sm font-bold text-slate-800">
                                    {item.nombre}
                                    {item.esPredeterminado
                                      ? " · Predeterminado"
                                      : ""}
                                  </span>
                                  <span className="block text-xs text-slate-500">
                                    {[item.nif, item.direccion, item.ciudad]
                                      .filter(Boolean)
                                      .join(" · ")}
                                  </span>
                                </button>
                              </li>
                            ))}
                        </ul>
                      )}
                    {bulkOpenSuggestion === "carrier" &&
                      bulkCommon.transportista.trim() &&
                      matchingTransportistas(bulkCommon.transportista)
                        .length === 0 &&
                      transportistas.length > 0 && (
                        <p className="mt-1 text-xs text-slate-500">
                          No hay coincidencias. Puedes introducirlo manualmente.
                        </p>
                      )}
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="bulk-deca-plate">
                      Matrícula
                    </label>
                    <input
                      id="bulk-deca-plate"
                      className={inputClass}
                      list="bulk-deca-matriculas-habituales"
                      value={bulkCommon.matriculaVehiculo}
                      onChange={(event) =>
                        setBulkCommon((current) => ({
                          ...current,
                          matriculaVehiculo: event.target.value,
                        }))
                      }
                      aria-invalid={Boolean(bulkCommonErrors.matriculaVehiculo)}
                      aria-describedby={
                        bulkCommonErrors.matriculaVehiculo
                          ? "bulk-deca-plate-error"
                          : undefined
                      }
                    />
                    <datalist id="bulk-deca-matriculas-habituales">
                      {plates.map((plate) => (
                        <option key={plate.id} value={plate.valor} />
                      ))}
                    </datalist>
                    {bulkCommonErrors.matriculaVehiculo && (
                      <p
                        id="bulk-deca-plate-error"
                        className="mt-1 text-xs text-red-700"
                        role="alert"
                      >
                        {bulkCommonErrors.matriculaVehiculo}
                      </p>
                    )}
                  </div>
                </fieldset>

                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-slate-800">Líneas</h3>
                  {bulkLines.map((line, index) => {
                    const lineResult = bulkResults[line.id];
                    const lineErrors = bulkLineErrors[index];
                    const fieldsDisabled = bulkSaving || hasSavedBulkLines;
                    const destinationSuggestionKey = `destination-${line.id}`;
                    const matchingLineCompanies = matchingCompanies(
                      line.destinatario,
                    );
                    const updateLine = (changes: Partial<BulkDeCALine>) => {
                      if (Object.hasOwn(changes, "destinatarioPais")) {
                        manuallyEditedBulkRecipientCountriesRef.current.add(line.id);
                      }
                      if (
                        Object.hasOwn(changes, "destinatario") &&
                        changes.destinatario !== line.destinatario
                      ) {
                        changes = { ...changes, destinatarioNif: "" };
                      }
                      setBulkLines((current) =>
                        current.map((item) =>
                          item.id === line.id ? { ...item, ...changes } : item,
                        ),
                      );
                      setBulkResults((current) => {
                        const next = { ...current };
                        delete next[line.id];
                        return next;
                      });
                    };
                    return (
                      <fieldset
                        key={line.id}
                        disabled={fieldsDisabled}
                        className="grid min-w-0 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-3"
                      >
                        <legend className="px-1 text-xs font-bold text-slate-600">
                          Línea {index + 1}
                        </legend>
                        <div className="relative min-w-0">
                          <label
                            className={labelClass}
                            htmlFor={`bulk-deca-${line.id}-recipient`}
                          >
                            Destinatario
                          </label>
                          <input
                            id={`bulk-deca-${line.id}-recipient`}
                            className={inputClass}
                            value={line.destinatario}
                            onFocus={() =>
                              setBulkOpenSuggestion(destinationSuggestionKey)
                            }
                            onChange={(event) => {
                              updateLine({ destinatario: event.target.value });
                              setBulkOpenSuggestion(destinationSuggestionKey);
                            }}
                            placeholder="Buscar empresa o escribir destinatario"
                            aria-label={`Destinatario de la línea ${index + 1}`}
                            aria-autocomplete="list"
                            aria-expanded={
                              bulkOpenSuggestion === destinationSuggestionKey &&
                              Boolean(line.destinatario.trim()) &&
                              matchingLineCompanies.length > 0
                            }
                            aria-controls={`bulk-deca-${line.id}-recipient-options`}
                            aria-invalid={Boolean(lineErrors.destinatario)}
                            aria-describedby={
                              lineErrors.destinatario
                                ? `bulk-deca-${line.id}-recipient-error`
                                : undefined
                            }
                          />
                          {lineErrors.destinatario && (
                            <p
                              id={`bulk-deca-${line.id}-recipient-error`}
                              className="mt-1 text-xs text-red-700"
                              role="alert"
                            >
                              {lineErrors.destinatario}
                            </p>
                          )}
                          {bulkOpenSuggestion === destinationSuggestionKey &&
                            line.destinatario.trim() &&
                            matchingLineCompanies.length > 0 && (
                              <ul
                                id={`bulk-deca-${line.id}-recipient-options`}
                                className="absolute inset-x-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg"
                                role="listbox"
                                aria-label={`Empresas habituales para el destinatario de la línea ${index + 1}`}
                              >
                                {matchingLineCompanies
                                  .slice(0, 10)
                                  .map((company) => (
                                    <li key={company.id}>
                                      <button
                                        type="button"
                                        role="option"
                                        aria-selected={false}
                                        onClick={() =>
                                          selectBulkDestinationCompany(
                                            line.id,
                                            company,
                                          )
                                        }
                                        className="w-full border-b border-slate-100 px-3 py-2.5 text-left hover:bg-blue-50"
                                      >
                                        <span className="block text-sm font-bold text-slate-800">
                                          {company.nombre}
                                        </span>
                                        <span className="block text-xs text-slate-500">
                                          {[
                                            company.direccion,
                                            company.codigoPostal,
                                            company.ciudad,
                                          ]
                                            .filter(Boolean)
                                            .join(", ")}
                                          {company.nif
                                            ? ` · NIF ${company.nif}`
                                            : ""}
                                        </span>
                                      </button>
                                    </li>
                                  ))}
                              </ul>
                            )}
                        </div>
                        <div className="min-w-0">
                          <label
                            className={labelClass}
                            htmlFor={`bulk-deca-${line.id}-city`}
                          >
                            Ciudad de destino
                          </label>
                          <input
                            id={`bulk-deca-${line.id}-city`}
                            className={inputClass}
                            value={line.ciudadDestino}
                            onChange={(event) =>
                              updateLine({ ciudadDestino: event.target.value })
                            }
                            aria-invalid={Boolean(lineErrors.ciudadDestino)}
                            aria-describedby={
                              lineErrors.ciudadDestino
                                ? `bulk-deca-${line.id}-city-error`
                                : undefined
                            }
                          />
                          {lineErrors.ciudadDestino && (
                            <p
                              id={`bulk-deca-${line.id}-city-error`}
                              className="mt-1 text-xs text-red-700"
                              role="alert"
                            >
                              {lineErrors.ciudadDestino}
                            </p>
                          )}
                        </div>
                        <div className="min-w-0">
                          <label
                            className={labelClass}
                            htmlFor={`bulk-deca-${line.id}-postal-code`}
                          >
                            Código postal del destinatario (opcional)
                          </label>
                          <input
                            id={`bulk-deca-${line.id}-postal-code`}
                            className={inputClass}
                            value={line.destinatarioCodigoPostal}
                            onChange={(event) =>
                              updateLine({ destinatarioCodigoPostal: event.target.value })
                            }
                          />
                        </div>
                        <div className="min-w-0">
                          <label
                            className={labelClass}
                            htmlFor={`bulk-deca-${line.id}-country`}
                          >
                            País del destinatario (opcional)
                          </label>
                          <input
                            id={`bulk-deca-${line.id}-country`}
                            className={inputClass}
                            value={line.destinatarioPais}
                            onChange={(event) =>
                              updateLine({ destinatarioPais: event.target.value })
                            }
                          />
                        </div>
                        <div className="min-w-0">
                          <label
                            className={labelClass}
                            htmlFor={`bulk-deca-${line.id}-phone`}
                          >
                            Teléfono del destinatario (opcional)
                          </label>
                          <input
                            id={`bulk-deca-${line.id}-phone`}
                            type="tel"
                            className={inputClass}
                            value={line.destinatarioTelefono}
                            onChange={(event) =>
                              updateLine({ destinatarioTelefono: event.target.value })
                            }
                          />
                        </div>
                        <div className="min-w-0">
                          <label
                            className={labelClass}
                            htmlFor={`bulk-deca-${line.id}-stop-type`}
                          >
                            Tipo de parada
                          </label>
                          <select
                            id={`bulk-deca-${line.id}-stop-type`}
                            className={inputClass}
                            value={line.tipoParada || "entrega"}
                            onChange={(event) =>
                              updateLine({
                                tipoParada:
                                  event.target.value === "recogida"
                                    ? "recogida"
                                    : "entrega",
                              })
                            }
                          >
                            <option value="entrega">Entrega</option>
                            <option value="recogida">Recogida</option>
                          </select>
                        </div>
                        <div className="min-w-0">
                          <label
                            className={labelClass}
                            htmlFor={`bulk-deca-${line.id}-goods`}
                          >
                            Mercancía
                          </label>
                          <input
                            id={`bulk-deca-${line.id}-goods`}
                            className={inputClass}
                            value={line.mercancia}
                            onChange={(event) =>
                              updateLine({ mercancia: event.target.value })
                            }
                            aria-invalid={Boolean(lineErrors.mercancia)}
                            aria-describedby={
                              lineErrors.mercancia
                                ? `bulk-deca-${line.id}-goods-error`
                                : undefined
                            }
                          />
                          {lineErrors.mercancia && (
                            <p
                              id={`bulk-deca-${line.id}-goods-error`}
                              className="mt-1 text-xs text-red-700"
                              role="alert"
                            >
                              {lineErrors.mercancia}
                            </p>
                          )}
                        </div>
                        <div className="min-w-0">
                          <label
                            className={labelClass}
                            htmlFor={`bulk-deca-${line.id}-packages`}
                          >
                            Bultos
                          </label>
                          <input
                            id={`bulk-deca-${line.id}-packages`}
                            className={inputClass}
                            inputMode="numeric"
                            value={line.numeroBultos}
                            onChange={(event) =>
                              updateLine({ numeroBultos: event.target.value })
                            }
                            aria-invalid={Boolean(lineErrors.numeroBultos)}
                            aria-describedby={
                              lineErrors.numeroBultos
                                ? `bulk-deca-${line.id}-packages-error`
                                : undefined
                            }
                          />
                          {lineErrors.numeroBultos && (
                            <p
                              id={`bulk-deca-${line.id}-packages-error`}
                              className="mt-1 text-xs text-red-700"
                              role="alert"
                            >
                              {lineErrors.numeroBultos}
                            </p>
                          )}
                        </div>
                        <div className="min-w-0">
                          <label
                            className={labelClass}
                            htmlFor={`bulk-deca-${line.id}-weight`}
                          >
                            Peso (kg)
                          </label>
                          <input
                            id={`bulk-deca-${line.id}-weight`}
                            className={inputClass}
                            inputMode="decimal"
                            value={line.pesoKg}
                            onChange={(event) =>
                              updateLine({ pesoKg: event.target.value })
                            }
                            aria-invalid={Boolean(lineErrors.pesoKg)}
                            aria-describedby={
                              lineErrors.pesoKg
                                ? `bulk-deca-${line.id}-weight-error`
                                : undefined
                            }
                          />
                          {lineErrors.pesoKg && (
                            <p
                              id={`bulk-deca-${line.id}-weight-error`}
                              className="mt-1 text-xs text-red-700"
                              role="alert"
                            >
                              {lineErrors.pesoKg}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                          {lineResult?.saved && (
                            <span className="text-xs font-semibold text-emerald-700">
                              Guardado
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={
                              fieldsDisabled ||
                              bulkLines.length === 1 ||
                              lineResult?.saved
                            }
                            onClick={() => {
                              setBulkLines((current) =>
                                current.filter((item) => item.id !== line.id),
                              );
                              setBulkResults((current) => {
                                const next = { ...current };
                                delete next[line.id];
                                return next;
                              });
                            }}
                            className="min-h-10 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-white disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Eliminar línea
                          </button>
                        </div>
                        {lineResult?.error && (
                          <p
                            className="text-xs text-red-700 sm:col-span-2 lg:col-span-3"
                            role="alert"
                          >
                            No se pudo guardar esta línea: {lineResult.error}
                          </p>
                        )}
                      </fieldset>
                    );
                  })}
                  <button
                    type="button"
                    disabled={bulkSaving || hasSavedBulkLines}
                    onClick={() =>
                      setBulkLines((current) => [
                        ...current,
                        {
                          id:
                            globalThis.crypto?.randomUUID?.() ??
                            `${Date.now()}-${Math.random().toString(36).slice(2)}`,
                          destinatario: "",
                          destinatarioNif: "",
                          destinatarioCodigoPostal: "",
                          destinatarioPais: "",
                          destinatarioTelefono: "",
                          tipoParada: "",
                          direccionDestino: "",
                          ciudadDestino: "",
                          mercancia: "",
                          numeroBultos: "",
                          pesoKg: "",
                        },
                      ])
                    }
                    className="min-h-10 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <Plus
                      aria-hidden="true"
                      className="mr-1 inline"
                      size={16}
                    />
                    Añadir línea
                  </button>
                </div>

                {bulkError && (
                  <p
                    className="whitespace-pre-line rounded-lg bg-red-50 p-3 text-sm text-red-800"
                    role="alert"
                  >
                    {bulkError}
                  </p>
                )}

                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={bulkSaving}
                    onClick={() => handleCloseModal("decaBulk")}
                    className="min-h-10 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 disabled:opacity-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={bulkSaving || hasBulkValidationErrors}
                    onClick={confirmBulkDecas}
                    className="min-h-10 rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {bulkSaving
                      ? "Guardando DeCAs..."
                      : hasSavedBulkLines
                        ? "Reintentar líneas fallidas"
                        : "Crear DeCAs"}
                  </button>
                </div>
              </section>
            )}

            {decaCsvPanelOpen && (
              <section className="mb-5 space-y-4 rounded-lg border border-blue-200 bg-white p-4">
                <div>
                  <h2 className="font-bold text-slate-900">
                    Importar DeCAs desde CSV
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    El CSV debe incluir fecha (AAAA-MM-DD), cargador,
                    destinatario, ciudad_destino y mercancia. bultos y peso_kg
                    son opcionales.
                    Opcionalmente puedes incluir direccion_destino,
                    destinatario_codigo_postal, destinatario_pais,
                    destinatario_telefono, tipo,
                    transportista, matricula y referencia_albaran. Las filas
                    importadas se crearán como borradores.
                  </p>
                  <p className="mt-2 rounded-lg border border-blue-100 bg-blue-50/70 p-2.5 text-xs text-blue-900">
                    Cada fila válida se importará como un DeCA nuevo. Si vuelves a importar el mismo archivo, se crearán nuevos registros.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={downloadDecaCsvTemplate}
                    className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"
                  >
                    <Download size={16} /> Descargar plantilla CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => decaCsvFileRef.current?.click()}
                    className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white hover:bg-blue-800"
                  >
                    <Upload size={16} /> Seleccionar archivo CSV
                  </button>
                  <input
                    ref={decaCsvFileRef}
                    className="hidden"
                    type="file"
                    accept=".csv,text/csv"
                    aria-label="Seleccionar archivo CSV de DeCAs"
                    onChange={handleDecaCsvFile}
                  />
                </div>
                {decaCsvReadError && (
                  <p role="alert" className="text-sm text-red-700">
                    {decaCsvReadError}
                  </p>
                )}
                {decaCsvPreview && (
                  <>
                    <p className="text-sm text-slate-600">
                      Filas detectadas: {decaCsvPreview.detectedRows} · válidas:{" "}
                      {validCsvDecas.length} · con errores:{" "}
                      {invalidCsvRows.length}
                    </p>
                    {decaCsvPreview.headerError && (
                      <p role="alert" className="text-sm text-red-700">
                        {decaCsvPreview.headerError}
                      </p>
                    )}
                    {decaCsvIdentityGroups.length > 0 && (
                      <section
                        aria-label="Resolución de fichas de cargadores, destinatarios y transportistas"
                        className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3"
                      >
                        <div>
                          <h3 className="text-sm font-bold text-slate-800">
                            Fichas de cargadores y transportistas
                          </h3>
                          <p className="mt-1 text-xs text-slate-600">
                            Cada selección se aplica a todas las filas del
                            grupo. Solo se vincula automáticamente una ficha
                            completa y coincidente de forma única.
                          </p>
                        </div>
                        {decaCsvIdentityGroups.map((group) => {
                          const label =
                            group.role === "cargador"
                              ? "Cargador"
                              : group.role === "destinatario"
                                ? "Destinatario"
                                : "Transportista";
                          const resolvedProfile = group.profile;
                          const statusMessage =
                            group.status === "resolved"
                              ? "Ficha resuelta"
                              : group.status === "ambiguous"
                                ? "Hay varias fichas coincidentes. Elige una."
                                : group.status === "contradictory"
                                  ? "El ID, el NIF y el nombre apuntan a fichas distintas o incompatibles. Corrige el CSV o la ficha."
                                    : group.status === "indistinguishable"
                                      ? "Las fichas no se pueden distinguir con los campos del CSV. El modelo solo conserva el NIF del destinatario; corrige o completa las fichas antes de importar."
                                  : group.status === "incomplete"
                                    ? "La ficha coincidente no tiene todos los datos de identificación necesarios."
                                    : group.status === "needs_selection"
                                      ? "Selecciona la ficha que debe usarse para estas filas."
                                      : "No se encontró una ficha coincidente. Crea la ficha guardada o corrige la identidad del CSV.";
                          return (
                            <div
                              key={group.key}
                              className="space-y-2 rounded-md border border-slate-200 bg-white p-3"
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                  <p className="text-sm font-semibold text-slate-800">
                                    {label}: {group.name || "sin nombre"}{" "}
                                    <span className="font-normal text-slate-500">
                                      · filas {group.rowNumbers.join(", ")}
                                    </span>
                                  </p>
                                  {(group.profileId || group.nif) && (
                                    <p className="mt-1 text-xs text-slate-500">
                                      {group.profileId
                                        ? `ID CSV: ${group.profileId}`
                                        : ""}
                                      {group.profileId && group.nif ? " · " : ""}
                                      {group.nif ? `NIF CSV: ${group.nif}` : ""}
                                    </p>
                                  )}
                                </div>
                                {group.status === "resolved" &&
                                  resolvedProfile && (
                                    <span className="text-xs font-bold text-emerald-700">
                                      {resolvedProfile.nombre} · NIF{" "}
                                      {resolvedProfile.nif}
                                    </span>
                                  )}
                              </div>
                              {group.status !== "resolved" && (
                                <>
                                  <p
                                    role={
                                      group.status === "contradictory"
                                        ? "alert"
                                        : "status"
                                    }
                                    className={`text-xs ${
                                      group.status === "contradictory"
                                        ? "text-red-700"
                                        : "text-amber-800"
                                    }`}
                                  >
                                    {statusMessage}
                                  </p>
                                  {group.selectableCandidates.length > 0 && (
                                    <label className="block">
                                      <span className="sr-only">
                                        Elegir ficha de {label.toLocaleLowerCase(
                                          "es-ES",
                                        )}
                                      </span>
                                      <select
                                        value={
                                          decaCsvIdentityChoices[group.key] ?? ""
                                        }
                                        onChange={(event) =>
                                          setDecaCsvIdentityChoices(
                                            (current) => ({
                                              ...current,
                                              [group.key]: event.target.value,
                                            }),
                                          )
                                        }
                                        className="min-h-10 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                                      >
                                        <option value="">
                                          {group.status === "ambiguous"
                                            ? "Selecciona una ficha"
                                            : "Selecciona la ficha"}
                                        </option>
                                        {group.selectableCandidates.map(
                                          (candidate) => (
                                            <option
                                              key={candidate.id}
                                              value={candidate.id}
                                            >
                                              {candidate.nombre} · NIF{" "}
                                              {candidate.nif} ·{" "}
                                              {candidate.direccion},{" "}
                                              {candidate.ciudad}
                                            </option>
                                          ),
                                        )}
                                      </select>
                                    </label>
                                  )}
                                  {group.status !== "contradictory" && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        group.role === "transportista"
                                          ? openTransportistaManager()
                                          : openCompanyManager("create")
                                      }
                                      className="min-h-9 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                                    >
                                      {group.role === "transportista"
                                        ? "Abrir fichas de transportistas"
                                        : group.role === "destinatario"
                                          ? "Abrir fichas de destinatarios"
                                          : "Abrir fichas de cargadores"}
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          );
                        })}
                      </section>
                    )}
                    {validCsvDecas.length > 0 && (
                      <div className="overflow-x-auto">
                        <p className="mb-1 text-sm font-bold text-slate-800">
                          Previsualización de filas válidas (máximo 10)
                        </p>
                        <table className="w-full min-w-[800px] text-left text-xs">
                          <thead>
                            <tr className="border-b text-slate-500">
                              <th className="p-2">Fila</th>
                              <th className="p-2">Fecha</th>
                              <th className="p-2">Cargador</th>
                              <th className="p-2">Transportista</th>
                              <th className="p-2">Matrícula</th>
                              <th className="p-2">Destinatario</th>
                              <th className="p-2">Dirección</th>
                              <th className="p-2">Ciudad</th>
                              <th className="p-2">Mercancía</th>
                              <th className="p-2">Bultos</th>
                              <th className="p-2">Peso (kg)</th>
                              <th className="p-2">Ref. Albarán</th>
                            </tr>
                          </thead>
                          <tbody>
                            {decaCsvPreview.rows
                              .filter((row) => row.deca && !row.reason)
                              .slice(0, 10)
                              .map((row) => (
                                <tr key={row.rowNumber} className="border-b">
                                  <td className="p-2">{row.rowNumber}</td>
                                  <td className="p-2">{row.deca?.fecha}</td>
                                  <td className="p-2">{row.deca?.cargador}</td>
                                  <td className="p-2">{row.deca?.transportista || "-"}</td>
                                  <td className="p-2">{row.deca?.matriculaVehiculo || "-"}</td>
                                  <td className="p-2">{row.deca?.destinatario}</td>
                                  <td className="p-2">{row.deca?.direccionDestino || "-"}</td>
                                  <td className="p-2">{row.deca?.ciudadDestino}</td>
                                  <td className="p-2">{row.deca?.mercancia}</td>
                                  <td className="p-2">{row.deca?.numeroBultos}</td>
                                  <td className="p-2">{row.deca?.pesoKg}</td>
                                  <td className="p-2">{row.deca?.referenciaAlbaran || "-"}</td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {invalidCsvRows.length > 0 && (
                      <div className="max-h-48 overflow-auto rounded border border-amber-200 bg-amber-50 p-3">
                        <p className="mb-2 text-sm font-bold text-amber-900">
                          Filas con errores
                        </p>
                        <ul className="space-y-1 text-xs text-amber-900">
                          {invalidCsvRows
                            .sort(
                              (left, right) => left.rowNumber - right.rowNumber,
                            )
                            .map((row) => (
                              <li key={row.rowNumber}>
                                Fila {row.rowNumber}: {row.reason}
                              </li>
                            ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      handleCloseModal("decaCsv");
                      setDecaCsvPreview(null);
                      setDecaCsvReadError("");
                    }}
                    className="min-h-10 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={confirmDecaCsvImport}
                    disabled={
                      decaCsvImporting ||
                      !decaCsvPreview ||
                      Boolean(decaCsvPreview.headerError) ||
                      unresolvedCsvIdentityGroups.length > 0 ||
                      validCsvDecas.length === 0
                    }
                    className="min-h-10 rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
                  >
                    {decaCsvImporting
                      ? "Guardando DeCAs..."
                      : "Confirmar importación"}
                  </button>
                </div>
              </section>
            )}

            {decas.length === 0 ? (
              <div className="border-y border-slate-200 bg-white px-5 py-10 text-center text-sm text-slate-500">
                Aún no tienes ningún DeCA. Crea el primero.
              </div>
            ) : (
              <div className="space-y-3">
                {decas.map((deca) => (
                  <DeCAListCard
                    key={deca.id}
                    deca={deca}
                    dateLabel={formatDate(deca.fecha)}
                    measureSummary={getDeCAMeasureSummary(deca)}
                    badgeClasses={estadoBadgeClasses(deca.estado)}
                    canShowQr={
                      deca.estado === "EMITIDO" &&
                      isValidHttpsPdfUrl(deca.pdfPublicUrl)
                    }
                    isSelected={selectedDecaIds.has(deca.id)}
                    selectable={
                      deca.estado !== "EMITIENDO" &&
                      !bulkDeleting &&
                      !bulkEmissionBusy &&
                      !bulkRouteAddBusy
                    }
                    onToggle={handleToggleDecaSelection}
                    onOpen={() => {
                      if (bulkRouteAddGateRef.current.isLocked) return;
                      navigateToView("detail", deca.id);
                    }}
                    onShowQr={() => handleOpenModal("decaQr", deca.id)}
                  />
                ))}
              </div>
            )}
            <div className="mb-3 space-y-2 rounded-lg border border-red-100 bg-red-50 p-2 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1 sm:gap-2">
                <button
                  type="button"
                  onClick={handleSelectAll}
                  disabled={
                    bulkDeleting || bulkEmissionBusy || bulkRouteAddBusy
                  }
                  className="inline-flex min-h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2 py-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed sm:px-3 sm:text-xs"
                >
                  {decas
                    .filter((d) => d.estado !== "EMITIENDO")
                    .every((d) => selectedDecaIds.has(d.id))
                    ? "Deseleccionar todo"
                    : "Seleccionar todo"}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedDecaIds(new Set())}
                  disabled={
                    bulkDeleting || bulkEmissionBusy || bulkRouteAddBusy
                  }
                  className="inline-flex min-h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2 py-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed sm:px-3 sm:text-xs"
                >
                  Limpiar selección
                </button>
                <button
                  type="button"
                  onClick={handleBulkAddToRoutes}
                  disabled={
                    getSelectedRouteAdditions().length === 0 ||
                    bulkDeleting ||
                    bulkEmissionBusy ||
                    bulkRouteAddBusy
                  }
                  className="inline-flex min-h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-blue-200 bg-blue-50 px-2 py-2 text-[11px] font-bold text-blue-800 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50 sm:px-3 sm:text-xs"
                >
                  {bulkRouteAddBusy
                    ? "Pasando a ruta…"
                    : `Pasar a ruta (${getSelectedRouteAdditions().length})`}
                </button>
                <span className="shrink-0 whitespace-nowrap text-[11px] text-slate-500 sm:text-xs">
                  <span className="sm:hidden">{getValidSelection().length} sel.</span>
                  <span className="hidden sm:inline">{getValidSelection().length} seleccionado(s)</span>
                </span>
              </div>
              {getSelectedDrafts().length > 0 && (
                <button
                  type="button"
                  disabled={
                    bulkDeleting ||
                    bulkEmissionBusy ||
                    bulkRouteAddBusy ||
                    transportistaCatalogLoading
                  }
                  onClick={handleBulkEmission}
                  className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-bold text-emerald-800 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {bulkEmissionBusy
                    ? "Emitiendo borradores seleccionados..."
                    : `Emitir borradores seleccionados (${getSelectedDrafts().length})`}
                </button>
              )}
              {getValidSelection().length > 0 && (
                <button
                  type="button"
                  disabled={
                    bulkDeleting || bulkEmissionBusy || bulkRouteAddBusy
                  }
                  onClick={handleBulkDelete}
                  className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm font-bold text-red-700 hover:bg-red-100 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Trash2 size={16} /> Eliminar seleccionados ({getValidSelection().length})
                </button>
              )}
            </div>
            {bulkRouteAddSummary && (
              <div
                className="mt-3 space-y-1 text-sm text-slate-700"
                role="status"
                aria-live="polite"
              >
                <p>
                  Añadidos: {bulkRouteAddSummary.addedIds.length}; omitidos:{" "}
                  {bulkRouteAddSummary.omittedIds.length}; errores:{" "}
                  {bulkRouteAddSummary.errors.length}.
                </p>
                {bulkRouteAddSummary.addedWithoutCoordinatesIds.length > 0 && (
                  <p className="font-medium text-amber-800" role="alert">
                    Advertencia:{" "}
                    {bulkRouteAddSummary.addedWithoutCoordinatesIds.join(", ")}{" "}
                    se añadieron sin coordenadas.
                  </p>
                )}
                {bulkRouteAddSummary.errors.length > 0 && (
                  <ul className="list-inside list-disc text-red-700">
                    {bulkRouteAddSummary.errors.map(({ id, message }) => (
                      <li key={id}>
                        {id}: {message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {bulkEmissionMessage && (
              <p
                role="status"
                className="mt-3 whitespace-pre-wrap text-sm text-slate-700"
              >
                {bulkEmissionMessage}
              </p>
            )}
            {bulkSummary && (
              <div className="mt-3 space-y-1 text-sm">
                <div className="flex justify-between text-slate-700">
                  <span>Borrados confirmados:</span>
                  <span className="font-bold text-green-700">
                    {bulkSummary.confirmados}
                  </span>
                </div>
                <div className="flex justify-between text-slate-700">
                  <span>Pendientes de reintento:</span>
                  <span className="font-bold text-amber-700">
                    {bulkSummary.pendientesReintento}
                  </span>
                </div>
                <div className="flex justify-between text-slate-700">
                  <span>En vuelo marcados para borrar:</span>
                  <span className="font-bold text-blue-700">
                    {bulkSummary.enVueloMarcados}
                  </span>
                </div>
                <div className="flex justify-between text-slate-700">
                  <span>Rechazados / fallidos:</span>
                  <span className="font-bold text-red-700">
                    {bulkSummary.rechazadosFallidos}
                  </span>
                </div>
                <div className="flex justify-between text-slate-700">
                  <span>No procesados:</span>
                  <span className="font-bold text-slate-700">
                    {bulkSummary.noProcesados}
                  </span>
                </div>
                {Object.keys(bulkSummary.errores).length > 0 && (
                  <div className="mt-2 text-xs text-red-600">
                    <strong>Errores:</strong>
                    <ul className="list-disc list-inside mt-1">
                      {Object.entries(bulkSummary.errores).map(
                        ([id, msg]) => (
                          <li key={id}>
                            {id}: {msg}
                          </li>
                        ),
                      )}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
        )}

        {view === "form" && (
          <div className="mx-auto max-w-3xl">
            <button
              type="button"
              onClick={handleVolver}
              className="mb-4 inline-flex items-center gap-2 text-sm font-bold text-slate-600 hover:text-slate-900"
            >
              <ArrowLeft size={17} /> Volver a Mis DeCAs
            </button>
            <div className="border-y border-slate-200 bg-white px-4 py-5 sm:px-7">
              <div className="mb-5 flex items-center gap-3">
                <FileText className="text-blue-700" size={22} />
                <h1 className="text-xl font-black text-slate-900">
                  {selectedDeCA || selectedId ? "Editar DeCA" : "Nuevo DeCA"}
                </h1>
              </div>
              <form onSubmit={handleSave} className="grid gap-4 sm:grid-cols-2">
                <section className="relative space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="deca-loader-search"
                      className="text-xs font-bold text-slate-700"
                    >
                      Cargador habitual (opcional)
                    </label>
                    <button
                      type="button"
                      onClick={() => openCompanyManager()}
                      className="text-xs font-bold text-blue-700 hover:underline"
                    >
                      Gestionar empresas
                    </button>
                  </div>
                  <input
                    id="deca-loader-search"
                    className={inputClass}
                    value={loaderQuery}
                    onFocus={() => setLoaderPickerOpen(true)}
                    onChange={(event) => {
                      setLoaderQuery(event.target.value);
                      setLoaderPickerOpen(true);
                    }}
                    placeholder="Buscar por nombre, dirección, ciudad, CP, NIF, teléfono, email o contacto"
                    aria-label="Buscar cargador habitual en Empresas"
                    aria-autocomplete="list"
                    aria-expanded={loaderPickerOpen}
                  />
                  {loaderLoadedNotice && (
                    <p
                      role="status"
                      className="text-xs font-medium text-emerald-700"
                    >
                      Datos del cargador cargados desde Empresas habituales.
                    </p>
                  )}
                  {loaderPickerOpen &&
                    loaderQuery.trim() &&
                    matchingCompanies(loaderQuery).length > 0 && (
                      <ul
                        className="absolute inset-x-3 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg"
                        role="listbox"
                      >
                        {matchingCompanies(loaderQuery)
                          .slice(0, 10)
                          .map((company) => (
                            <li key={company.id}>
                              <button
                                type="button"
                                role="option"
                                aria-selected="false"
                                onClick={() => selectLoaderCompany(company)}
                                className="w-full border-b border-slate-100 px-3 py-2.5 text-left hover:bg-blue-50"
                              >
                                <span className="block text-sm font-bold text-slate-800">
                                  {company.nombre}
                                </span>
                                <span className="block text-xs text-slate-500">
                                  {[
                                    company.direccion,
                                    company.codigoPostal,
                                    company.ciudad,
                                  ]
                                    .filter(Boolean)
                                    .join(", ")}
                                  {company.nif ? ` · NIF ${company.nif}` : ""}
                                </span>
                              </button>
                            </li>
                          ))}
                      </ul>
                    )}
                </section>
                <section className="relative space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="deca-destination-search"
                      className="text-xs font-bold text-slate-700"
                    >
                      Destinatario habitual (opcional)
                    </label>
                    <button
                      type="button"
                      onClick={() => openCompanyManager()}
                      className="text-xs font-bold text-blue-700 hover:underline"
                    >
                      Gestionar empresas
                    </button>
                  </div>
                  <input
                    id="deca-destination-search"
                    className={inputClass}
                    value={destinationQuery}
                    onFocus={() => setDestinationPickerOpen(true)}
                    onChange={(event) => {
                      setDestinationQuery(event.target.value);
                      setDestinationPickerOpen(true);
                    }}
                    placeholder="Buscar por nombre, dirección, ciudad, CP, NIF, teléfono, email o contacto"
                    aria-label="Buscar destinatario habitual en Empresas"
                    aria-autocomplete="list"
                    aria-expanded={destinationPickerOpen}
                  />
                  {destinationLoadedNotice && (
                    <p
                      role="status"
                      className="text-xs font-medium text-emerald-700"
                    >
                      Datos del destinatario cargados desde Empresas habituales.
                    </p>
                  )}
                  {destinationPickerOpen &&
                    destinationQuery.trim() &&
                    matchingCompanies(destinationQuery).length > 0 && (
                      <ul
                        className="absolute inset-x-3 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg"
                        role="listbox"
                      >
                        {matchingCompanies(destinationQuery)
                          .slice(0, 10)
                          .map((company) => (
                            <li key={company.id}>
                              <button
                                type="button"
                                role="option"
                                aria-selected="false"
                                onClick={() =>
                                  selectDestinationCompany(company)
                                }
                                className="w-full border-b border-slate-100 px-3 py-2.5 text-left hover:bg-blue-50"
                              >
                                <span className="block text-sm font-bold text-slate-800">
                                  {company.nombre}
                                </span>
                                <span className="block text-xs text-slate-500">
                                  {[
                                    company.direccion,
                                    company.codigoPostal,
                                    company.ciudad,
                                  ]
                                    .filter(Boolean)
                                    .join(", ")}
                                  {company.nif ? ` · NIF ${company.nif}` : ""}
                                </span>
                              </button>
                            </li>
                          ))}
                      </ul>
                    )}
                  {destinationPickerOpen &&
                    destinationQuery.trim() &&
                    matchingCompanies(destinationQuery).length === 0 &&
                    companies.length > 0 && (
                      <p className="text-xs text-slate-500">
                        No hay coincidencias. Puedes continuar rellenando a
                        mano.
                      </p>
                    )}
                  {companies.length === 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                      <span>No hay empresas guardadas.</span>
                      <button
                        type="button"
                        onClick={() => openCompanyManager("create")}
                        className="font-bold text-blue-700 hover:underline"
                      >
                        Crear empresa
                      </button>
                      <button
                        type="button"
                        onClick={() => openCompanyManager("import")}
                        className="font-bold text-blue-700 hover:underline"
                      >
                        Importar CSV
                      </button>
                    </div>
                  )}
                </section>
                <section className="relative space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="deca-transportista-search"
                      className="text-xs font-bold text-slate-700"
                    >
                      Transportista habitual (opcional)
                    </label>
                    <button
                      type="button"
                      onClick={openTransportistaManager}
                      className="text-xs font-bold text-blue-700 hover:underline"
                    >
                      Gestionar transportistas
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      id="deca-transportista-search"
                      className={inputClass}
                      value={transportistaQuery}
                      onFocus={() => setTransportistaPickerOpen(true)}
                      onChange={(event) => {
                        setTransportistaQuery(event.target.value);
                        setTransportistaPickerOpen(true);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          setTransportistaPickerOpen(false);
                        }
                      }}
                      placeholder="Buscar por nombre, NIF, dirección, ciudad, CP, teléfono o email"
                      aria-label="Buscar transportista habitual"
                      aria-autocomplete="list"
                      aria-expanded={transportistaPickerOpen}
                    />
                    {transportistaPickerOpen &&
                      transportistaQuery.trim() &&
                      matchingTransportistas(transportistaQuery).length > 0 && (
                        <ul
                          className="absolute inset-x-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg"
                          role="listbox"
                        >
                          {matchingTransportistas(transportistaQuery)
                            .slice(0, 10)
                            .map((item) => (
                              <li key={item.id}>
                                <button
                                  type="button"
                                  role="option"
                                  aria-selected="false"
                                  onClick={() => selectTransportista(item)}
                                  className="w-full border-b border-slate-100 px-3 py-2.5 text-left hover:bg-blue-50"
                                >
                                  <span className="block text-sm font-bold text-slate-800">
                                    {item.nombre}
                                    {item.esPredeterminado
                                      ? " · Predeterminado"
                                      : ""}
                                  </span>
                                  <span className="block text-xs text-slate-500">
                                    {[item.nif, item.direccion, item.ciudad]
                                      .filter(Boolean)
                                      .join(" · ")}
                                  </span>
                                </button>
                              </li>
                            ))}
                        </ul>
                      )}
                  </div>
                  {transportistaLoadedNotice && (
                    <p
                      role="status"
                      className="text-xs font-medium text-emerald-700"
                    >
                      Datos del transportista cargados desde Transportistas
                      habituales.
                    </p>
                  )}
                  {transportistaPickerOpen &&
                    transportistaQuery.trim() &&
                    matchingTransportistas(transportistaQuery).length === 0 &&
                    transportistas.length > 0 && (
                      <p className="text-xs text-slate-500">
                        No hay coincidencias. Puedes introducir los datos
                        manualmente.
                      </p>
                    )}
                  {transportistas.length === 0 && (
                    <p className="text-xs text-slate-600">
                      No hay transportistas guardados. Puedes completar estos
                      datos manualmente.
                    </p>
                  )}
                  <div className="grid gap-4 sm:grid-cols-2">
                    {(
                      [
                        ["transportista", "Nombre"],
                        ["transportistaNif", "NIF"],
                        ["transportistaDireccion", "Dirección"],
                        ["transportistaCiudad", "Ciudad"],
                        ["transportistaCodigoPostal", "Código postal"],
                        ["transportistaProvincia", "Provincia"],
                        ["transportistaPais", "País"],
                        ["transportistaTelefono", "Teléfono"],
                        ["transportistaEmail", "Email"],
                      ] as const
                    ).map(([field, label]) => (
                      <div
                        key={field}
                        className={
                          field === "transportistaDireccion"
                            ? "sm:col-span-2"
                            : ""
                        }
                      >
                        <label className={labelClass} htmlFor={`deca-${field}`}>
                          {label}
                        </label>
                        <input
                          id={`deca-${field}`}
                          className={inputClass}
                          type={
                            field === "transportistaEmail" ? "email" : "text"
                          }
                          value={form[field] ?? ""}
                          onChange={(event) =>
                            updateField(field, event.target.value)
                          }
                        />
                      </div>
                    ))}
                    <div className="sm:col-span-2">
                      <label
                        className={labelClass}
                        htmlFor="deca-transportistaNotas"
                      >
                        Notas del transportista
                      </label>
                      <textarea
                        id="deca-transportistaNotas"
                        className={`${inputClass} min-h-20 resize-y`}
                        value={form.transportistaNotas ?? ""}
                        onChange={(event) =>
                          updateField("transportistaNotas", event.target.value)
                        }
                      />
                    </div>
                  </div>
                </section>
                <div>
                  <label className={labelClass} htmlFor="deca-fecha">
                    Fecha
                  </label>
                  <input
                    id="deca-fecha"
                    className={inputClass}
                    type="date"
                    required
                    value={form.fecha}
                    onChange={(event) =>
                      updateField("fecha", event.target.value)
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="deca-cargador">
                    Cargador
                  </label>
                  <input
                    id="deca-cargador"
                    className={inputClass}
                    value={form.cargador}
                    onChange={(event) =>
                      updateField("cargador", event.target.value)
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="deca-destinatario">
                    Destinatario o empresa
                  </label>
                  <input
                    id="deca-destinatario"
                    className={inputClass}
                    required
                    value={form.destinatario}
                    onChange={(event) =>
                      updateField("destinatario", event.target.value)
                    }
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass} htmlFor="deca-direccion">
                    Dirección de destino
                  </label>
                  <input
                    id="deca-direccion"
                    className={inputClass}
                    required
                    value={form.direccionDestino}
                    onChange={(event) =>
                      updateField("direccionDestino", event.target.value)
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="deca-ciudad">
                    Ciudad de destino
                  </label>
                  <input
                    id="deca-ciudad"
                    className={inputClass}
                    required
                    value={form.ciudadDestino}
                    onChange={(event) =>
                      updateField("ciudadDestino", event.target.value)
                    }
                  />
                </div>
                <div>
                  <label
                    className={labelClass}
                    htmlFor="deca-destinatario-codigo-postal"
                  >
                    Código postal del destinatario
                  </label>
                  <input
                    id="deca-destinatario-codigo-postal"
                    className={inputClass}
                    value={form.destinatarioCodigoPostal ?? ""}
                    onChange={(event) =>
                      updateField("destinatarioCodigoPostal", event.target.value)
                    }
                  />
                </div>
                <div>
                  <label
                    className={labelClass}
                    htmlFor="deca-destinatario-pais"
                  >
                    País del destinatario
                  </label>
                  <input
                    id="deca-destinatario-pais"
                    className={inputClass}
                    value={form.destinatarioPais ?? ""}
                    onChange={(event) =>
                      updateField("destinatarioPais", event.target.value)
                    }
                  />
                </div>
                <div>
                  <label
                    className={labelClass}
                    htmlFor="deca-destinatario-telefono"
                  >
                    Teléfono del destinatario (opcional)
                  </label>
                  <input
                    id="deca-destinatario-telefono"
                    type="tel"
                    className={inputClass}
                    value={form.destinatarioTelefono ?? ""}
                    onChange={(event) =>
                      updateField("destinatarioTelefono", event.target.value)
                    }
                  />
                </div>
                <div>
                  <label
                    className={labelClass}
                    htmlFor="deca-tipo-parada"
                  >
                    Tipo de parada
                  </label>
                  <select
                    id="deca-tipo-parada"
                    className={inputClass}
                    value={form.tipoParada ?? "entrega"}
                    onChange={(event) =>
                      updateField(
                        "tipoParada",
                        event.target.value === "recogida"
                          ? "recogida"
                          : "entrega",
                      )
                    }
                  >
                    <option value="entrega">Entrega</option>
                    <option value="recogida">Recogida</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="deca-mercancia">
                    Mercancía
                  </label>
                  <input
                    id="deca-mercancia"
                    className={inputClass}
                    required
                    value={form.mercancia}
                    onChange={(event) =>
                      updateField("mercancia", event.target.value)
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="deca-bultos">
                    Número de bultos (opcional)
                  </label>
                  <input
                    id="deca-bultos"
                    className={inputClass}
                    inputMode="numeric"
                    value={form.numeroBultos ?? ""}
                    onChange={(event) =>
                      updateField("numeroBultos", event.target.value)
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="deca-peso-kg">
                    Peso (kg) (opcional)
                  </label>
                  <input
                    id="deca-peso-kg"
                    className={inputClass}
                    inputMode="decimal"
                    value={form.pesoKg ?? ""}
                    onChange={(event) =>
                      updateField("pesoKg", event.target.value)
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="deca-albaran">
                    Referencia de albarán (opcional)
                  </label>
                  <input
                    id="deca-albaran"
                    className={inputClass}
                    value={form.referenciaAlbaran}
                    onChange={(event) =>
                      updateField("referenciaAlbaran", event.target.value)
                    }
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass} htmlFor="deca-matricula">
                    Matrícula del vehículo
                  </label>
                  <input
                    id="deca-matricula"
                    className={inputClass}
                    list="deca-matriculas-habituales"
                    required
                    value={form.matriculaVehiculo}
                    onChange={(event) =>
                      updateField("matriculaVehiculo", event.target.value)
                    }
                  />
                  <datalist id="deca-matriculas-habituales">
                    {plates.map((plate) => (
                      <option key={plate.id} value={plate.valor} />
                    ))}
                  </datalist>
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    {normalizePlate(form.matriculaVehiculo) &&
                      !plates.some(
                        (plate) =>
                          normalizePlate(plate.valor) ===
                          normalizePlate(form.matriculaVehiculo),
                      ) && (
                        <button
                          type="button"
                          onClick={saveCurrentPlate}
                          className="text-xs font-bold text-blue-700 hover:underline"
                        >
                          Guardar matrícula
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() => handleOpenModal("plates")}
                      className="text-xs font-bold text-blue-700 hover:underline"
                    >
                      Gestionar matrículas habituales
                    </button>
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass} htmlFor="deca-notas">
                    Observaciones (opcional)
                  </label>
                  <textarea
                    id="deca-notas"
                    className={`${inputClass} min-h-24 resize-y`}
                    value={form.notas}
                    onChange={(event) =>
                      updateField("notas", event.target.value)
                    }
                  />
                </div>
                <div className="sm:col-span-2">
                  <span className={labelClass}>
                    Foto del albarán (opcional)
                  </span>
                  <input
                    ref={cameraInputRef}
                    className="hidden"
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handlePhotoChange}
                  />
                  <input
                    ref={galleryInputRef}
                    className="hidden"
                    type="file"
                    accept="image/*"
                    onChange={handlePhotoChange}
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => cameraInputRef.current?.click()}
                      className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
                    >
                      <FileText size={16} /> Hacer foto
                    </button>
                    <button
                      type="button"
                      onClick={() => galleryInputRef.current?.click()}
                      className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
                    >
                      <Upload size={16} /> Elegir foto
                    </button>
                  </div>
                  {form.fotoAlbaran && (
                    <>
                      <div className="mt-4 space-y-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3 sm:p-4">
                        <h2 className="text-sm font-bold text-slate-900">
                          Revisar albarán
                        </h2>
                        {form.nombreFotoAlbaran && (
                          <p className="break-all text-xs text-slate-600">
                            {form.nombreFotoAlbaran}
                          </p>
                        )}
                        <img
                          src={form.fotoAlbaran}
                          alt="Vista previa del albarán"
                          className="max-h-[60vh] w-full rounded-lg border border-slate-200 bg-white object-contain"
                        />
                        <button
                          type="button"
                          onClick={handleReadReceipt}
                          disabled={ocrLoading}
                          className="min-h-11 w-full rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-blue-800 disabled:cursor-wait disabled:opacity-60"
                        >
                          {ocrLoading
                            ? "Leyendo albarán…"
                            : "Leer datos del albarán"}
                        </button>
                        <div className="space-y-3">
                          {ocrLoading && (
                            <p role="status" className="text-sm text-slate-600">
                              Leyendo albarán… {ocrProgress}%
                            </p>
                          )}
                          {ocrError && (
                            <p
                              role="alert"
                              className="text-sm font-medium text-red-700"
                            >
                              {ocrError}
                            </p>
                          )}
                          {ocrNotice && (
                            <p
                              role="status"
                              className="text-sm font-medium text-amber-800"
                            >
                              {ocrNotice}
                            </p>
                          )}
                          {detectedText !== null && (
                            <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <h3 className="text-sm font-bold text-slate-900">
                                  Texto detectado
                                </h3>
                                <button
                                  type="button"
                                  onClick={handleCopyText}
                                  className="min-h-10 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
                                >
                                  Copiar texto
                                </button>
                              </div>
                              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                                {detectedText ||
                                  "No se detectó texto en la imagen."}
                              </pre>
                              {(regionDiagnostics || templateSignals) && (
                                <details className="rounded-md border border-slate-200 p-3">
                                  <summary className="cursor-pointer text-xs font-bold text-slate-700">
                                    Diagnóstico OCR por zonas
                                  </summary>
                                  {templateSignals && (
                                    <div className="mt-3 rounded bg-slate-50 p-2 text-xs text-slate-700">
                                      <p className="font-bold">
                                        Señales detectadas:{" "}
                                        {
                                          Object.values(templateSignals).filter(
                                            Boolean,
                                          ).length
                                        }
                                        /6
                                      </p>
                                      <p className="mt-1">
                                        {Object.entries(templateSignals)
                                          .filter(([, found]) => found)
                                          .map(
                                            ([key]) =>
                                              DACHSER_SIGNAL_LABELS[
                                                key as keyof typeof DACHSER_SIGNAL_LABELS
                                              ],
                                          )
                                          .join(", ") || "Ninguna"}
                                      </p>
                                    </div>
                                  )}
                                  {regionDiagnostics && (
                                    <dl className="mt-3 grid gap-3 sm:grid-cols-2">
                                      {[
                                        ["Fecha", regionDiagnostics.fecha],
                                        [
                                          "Referencia expedición",
                                          regionDiagnostics.referenciaExpedicion,
                                        ],
                                        [
                                          "Número de bultos",
                                          regionDiagnostics.numeroBultos,
                                        ],
                                        ["Peso", regionDiagnostics.pesoKg],
                                        [
                                          "Consignatario",
                                          regionDiagnostics.consignatario,
                                        ],
                                      ].map(([label, value]) => (
                                        <div key={label} className="min-w-0">
                                          <dt className="text-[11px] font-bold text-slate-500">
                                            {label}
                                          </dt>
                                          <dd className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-2 text-xs text-slate-700">
                                            {value || "Sin texto detectado"}
                                          </dd>
                                        </div>
                                      ))}
                                    </dl>
                                  )}
                                </details>
                              )}
                              <section className="space-y-2">
                                <h4 className="text-xs font-black uppercase text-slate-700">
                                  Sugerencias encontradas
                                </h4>
                                {suggestionResults.length > 0 ? (
                                  <div className="divide-y divide-slate-100 rounded-md border border-slate-200">
                                    {suggestionResults.map((result) => (
                                      <div
                                        key={result.field}
                                        className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                                      >
                                        <div className="min-w-0">
                                          <p className="text-xs font-bold text-slate-700">
                                            {
                                              SUGGESTIBLE_FIELD_LABELS[
                                                result.field
                                              ]
                                            }
                                          </p>
                                          <p className="break-words text-sm text-slate-900">
                                            {result.value}
                                          </p>
                                        </div>
                                        <span
                                          className={`shrink-0 text-xs font-semibold ${
                                            result.status === "applied"
                                              ? "text-emerald-700"
                                              : "text-amber-800"
                                          }`}
                                        >
                                          {result.status === "applied"
                                            ? "Aplicada"
                                            : result.status === "manual"
                                              ? "No aplicada: editado manualmente"
                                              : result.status === "existing"
                                                ? "No aplicada: el campo ya tenía texto"
                                                : "Deshecha"}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <p className="text-xs text-slate-500">
                                    No se encontraron sugerencias claras para
                                    los campos.
                                  </p>
                                )}
                              </section>
                              <p className="text-sm font-semibold leading-5 text-amber-800">
                                {Object.keys(appliedSuggestions?.applied ?? {})
                                  .length > 0
                                  ? "Se han aplicado sugerencias del OCR. Revísalas antes de guardar."
                                  : "No se aplicaron sugerencias; los campos con contenido o editados manualmente se conservaron."}
                              </p>
                              {appliedSuggestions &&
                                Object.keys(appliedSuggestions.applied).length >
                                  0 && (
                                  <button
                                    type="button"
                                    onClick={undoOcrSuggestions}
                                    className="min-h-10 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
                                  >
                                    Deshacer sugerencias OCR
                                  </button>
                                )}
                              {copyMessage && (
                                <p
                                  role="status"
                                  className="text-xs text-slate-500"
                                >
                                  {copyMessage}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => galleryInputRef.current?.click()}
                            className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
                          >
                            Cambiar foto
                          </button>
                          <button
                            type="button"
                            onClick={removePhoto}
                            className="min-h-11 rounded-lg border border-red-200 bg-white px-3 py-2 text-sm font-bold text-red-700 transition hover:bg-red-50"
                          >
                            Quitar foto
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              window.open(
                                form.fotoAlbaran,
                                "_blank",
                                "noopener,noreferrer",
                              )
                            }
                            className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
                          >
                            Ver imagen completa
                          </button>
                        </div>
                      </div>
                      <p className="text-sm font-semibold leading-6 text-slate-700">
                        Revisa y completa los datos del albarán antes de guardar
                        el borrador.
                        <span className="mt-1 block text-xs font-normal text-slate-500">
                          Los campos se completan manualmente; la foto no
                          rellena datos automáticamente.
                        </span>
                      </p>
                    </>
                  )}
                  {photoError && (
                    <p
                      role="alert"
                      className="mt-2 text-sm font-medium text-red-700"
                    >
                      {photoError}
                    </p>
                  )}
                </div>
                <div className="sm:col-span-2 sm:flex sm:justify-end">
                  <button
                    type="submit"
                    disabled={Boolean(
                      (selectedDeCA && !isSelectedDeCADraft) ||
                      (selectedDeCA && isRemoteEditSaving),
                    )}
                    className="w-full rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-blue-800 sm:w-auto"
                  >
                    {selectedDeCA && isRemoteEditSaving
                      ? "Actualizando..."
                      : selectedDeCA || selectedId
                        ? "Guardar cambios"
                        : "Guardar borrador"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {view === "detail" && selectedDeCA && (
          <div className="mx-auto max-w-3xl">
            <button
              type="button"
              onClick={handleVolver}
              className="mb-4 inline-flex items-center gap-2 text-sm font-bold text-slate-600 hover:text-slate-900"
            >
              <ArrowLeft size={17} /> Volver a Mis DeCAs
            </button>
            <div className="border-y border-slate-200 bg-white px-4 py-5 sm:px-7">
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-xl font-black text-slate-900">
                    {selectedDeCA.destinatario}
                  </h1>
                  <p className="mt-1 text-sm text-slate-500">
                    {formatDate(selectedDeCA.fecha)}
                  </p>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-bold ${estadoBadgeClasses(
                    selectedDeCA.estado,
                  )}`}
                >
                  {selectedDeCA.estado === "EMITIENDO"
                    ? "EMITIENDO"
                    : selectedDeCA.estado === "EMITIDO"
                      ? "EMITIDO"
                      : "Borrador"}
                </span>
              </div>
              <dl className="grid gap-x-6 sm:grid-cols-2">
                <div className="border-b border-slate-100 py-3">
                  <dt className="text-xs font-bold text-slate-500">
                    ID del documento
                  </dt>
                  <dd className="select-text break-all font-mono text-sm text-slate-700">
                    {selectedDeCA.id}
                  </dd>
                </div>
                {[
                  ["Cargador", selectedDeCA.cargador],
                  ["Transportista", selectedDeCA.transportista],
                  ...getTransportistaDetails(selectedDeCA),
                  ["Destinatario", selectedDeCA.destinatario],
                  ["Dirección de destino", selectedDeCA.direccionDestino],
                  ["Ciudad de destino", selectedDeCA.ciudadDestino],
                  ["Mercancía", selectedDeCA.mercancia],
                  ...getDeCAMeasureDetails(selectedDeCA),
                  [
                    "Referencia de albarán",
                    selectedDeCA.referenciaAlbaran || "Sin referencia",
                  ],
                  ["Matrícula del vehículo", selectedDeCA.matriculaVehiculo],
                  [
                    "Estado",
                    selectedDeCA.estado === "EMITIENDO"
                      ? "EMITIENDO"
                      : selectedDeCA.estado === "EMITIDO"
                        ? "EMITIDO"
                        : "Borrador",
                  ],
                ].map(([label, value]) => (
                  <div key={label} className="border-b border-slate-100 py-3">
                    <dt className="text-xs font-bold text-slate-500">
                      {label}
                    </dt>
                    <dd className="mt-1 break-words text-sm text-slate-900">
                      {value}
                    </dd>
                  </div>
                ))}
                <div className="border-b border-slate-100 py-3 sm:col-span-2">
                  <dt className="text-xs font-bold text-slate-500">
                    Observaciones
                  </dt>
                  <dd className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-900">
                    {selectedDeCA.notas || "Sin observaciones"}
                  </dd>
                </div>
              </dl>
              <section
                aria-labelledby="deca-document-title"
                className="mt-6 border-y border-slate-200 py-5"
              >
                <h2
                  id="deca-document-title"
                  className="mb-3 text-sm font-bold text-slate-900"
                >
                  Documento PDF
                </h2>
                <div className="flex flex-wrap gap-2">
                  {isSelectedDeCADraft && (
                    <button
                      type="button"
                      onClick={handleEmitSelectedDeCA}
                      disabled={
                        emissionAction === "reserving" ||
                        bulkEmissionBusy ||
                        bulkRouteAddBusy ||
                        transportistaCatalogLoading
                      }
                      className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-emerald-800 disabled:cursor-wait disabled:opacity-60"
                    >
                      {emissionAction === "reserving"
                        ? "Emitiendo DeCA..."
                        : "Emitir DeCA"}
                    </button>
                  )}
                  {selectedDeCA.estado === "EMITIENDO" && (
                    <button
                      type="button"
                      onClick={handleEmitSelectedDeCA}
                      disabled={
                        emissionAction === "reserving" ||
                        bulkEmissionBusy ||
                        bulkRouteAddBusy ||
                        transportistaCatalogLoading
                      }
                      className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-emerald-800 disabled:cursor-wait disabled:opacity-60"
                    >
                      {emissionAction === "reserving"
                        ? "Recuperando emisión..."
                        : "Reanudar emisión"}
                    </button>
                  )}
                  {selectedDeCA.estado === "EMITIDO" &&
                    selectedDeCA.pdfPublicUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          try {
                            const pdfUrl = new URL(selectedDeCA.pdfPublicUrl!);
                            if (pdfUrl.protocol !== "https:") {
                              throw new Error("La URL no utiliza HTTPS.");
                            }
                            window.open(
                              pdfUrl.href,
                              "_blank",
                              "noopener,noreferrer",
                            );
                          } catch (error) {
                            console.error(
                              "No se pudo abrir el PDF oficial.",
                              error,
                            );
                            setDocumentAction("error");
                            setDocumentMessage(
                              "No se pudo abrir el PDF oficial porque su URL no es válida.",
                            );
                          }
                        }}
                        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-emerald-700 bg-white px-4 py-2.5 text-sm font-bold text-emerald-800 transition hover:bg-emerald-50"
                      >
                        <ExternalLink size={16} aria-hidden="true" />
                        Abrir PDF oficial
                      </button>
                    )}
                  {selectedDeCA.estado === "EMITIDO" && (
                    <button
                      type="button"
                      onClick={() => void addDeCAToRoutes(selectedDeCA)}
                      disabled={
                        isDeCAInRoutes(selectedDeCA.id) ||
                        addingDeCAIds.includes(selectedDeCA.id)
                      }
                      className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-blue-700 bg-white px-4 py-2.5 text-sm font-bold text-blue-800 transition hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {addingDeCAIds.includes(selectedDeCA.id)
                        ? "Añadiendo…"
                        : isDeCAInRoutes(selectedDeCA.id)
                          ? "Ya está en Rutas"
                          : "Añadir a Rutas"}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="Descargar PDF del DeCA"
                    onClick={downloadSelectedPdf}
                    disabled={[
                      "generating",
                      "connecting",
                      "uploading",
                    ].includes(documentAction)}
                    className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-blue-800 disabled:cursor-wait disabled:opacity-60"
                  >
                    <Download size={16} aria-hidden="true" /> Descargar PDF
                  </button>
                  <button
                    type="button"
                    aria-label="Guardar PDF del DeCA en Google Drive"
                    onClick={saveSelectedPdfToDrive}
                    disabled={
                      !isGoogleDriveConfigured() ||
                      ["generating", "connecting", "uploading"].includes(
                        documentAction,
                      )
                    }
                    className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <CloudUpload size={16} aria-hidden="true" />
                    Guardar en Google Drive
                  </button>
                </div>
                {selectedDeCA.estado === "EMITIDO" &&
                  routeAddMessages[selectedDeCA.id] && (
                    <p
                      className={`mt-3 text-sm font-medium ${
                        routeAddMessages[selectedDeCA.id].kind === "error"
                          ? "text-red-700"
                          : routeAddMessages[selectedDeCA.id].kind === "warning"
                            ? "text-amber-700"
                            : "text-emerald-700"
                      }`}
                      role={
                        routeAddMessages[selectedDeCA.id].kind === "error"
                          ? "alert"
                          : "status"
                      }
                    >
                      {routeAddMessages[selectedDeCA.id].text}
                    </p>
                  )}
                <p className="mt-3 text-xs text-slate-500">
                  Descargar PDF y Guardar en Google Drive generan copias de
                  trabajo; solo el PDF emitido y abierto desde su enlace oficial
                  es el documento oficial.
                </p>
                {emissionMessage && (
                  <p
                    className={`mt-3 text-sm font-medium ${
                      emissionAction === "error"
                        ? "text-red-700"
                        : "text-emerald-700"
                    }`}
                    role={emissionAction === "error" ? "alert" : "status"}
                  >
                    {emissionMessage}
                  </p>
                )}
                {!isGoogleDriveConfigured() && (
                  <p className="mt-3 text-sm text-slate-600">
                    Google Drive no está configurado en este entorno.
                  </p>
                )}
                {["generating", "connecting", "uploading"].includes(
                  documentAction,
                ) && (
                  <p
                    className="mt-3 text-sm font-medium text-blue-800"
                    role="status"
                  >
                    {documentAction === "generating" && "Generando PDF…"}
                    {documentAction === "connecting" &&
                      "Conectando con Google Drive…"}
                    {documentAction === "uploading" &&
                      "Subiendo PDF a Google Drive…"}
                  </p>
                )}
                {documentMessage && (
                  <p
                    className={`mt-3 text-sm font-medium ${
                      documentAction === "error"
                        ? "text-red-700"
                        : "text-emerald-700"
                    }`}
                    role={documentAction === "error" ? "alert" : "status"}
                  >
                    {documentMessage}
                  </p>
                )}
                {selectedDeCA.driveFileId && (
                  <div className="mt-4 border-t border-slate-100 pt-4">
                    <p className="break-all text-sm font-semibold text-slate-800">
                      {selectedDeCA.driveFileNombre ||
                        "PDF guardado en Google Drive"}
                    </p>
                    {selectedDeCA.driveSubidoEn && (
                      <p className="mt-1 text-xs text-slate-500">
                        Última actualización:{" "}
                        {new Date(selectedDeCA.driveSubidoEn).toLocaleString(
                          "es-ES",
                        )}
                      </p>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        aria-label="Abrir archivo en Google Drive"
                        disabled={[
                          "generating",
                          "connecting",
                          "uploading",
                        ].includes(documentAction)}
                        onClick={() =>
                          window.open(
                            selectedDeCA.driveFileUrl ||
                              `https://drive.google.com/file/d/${encodeURIComponent(selectedDeCA.driveFileId!)}/view`,
                            "_blank",
                            "noopener,noreferrer",
                          )
                        }
                        className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                      >
                        <ExternalLink size={15} aria-hidden="true" />
                        Abrir en Google Drive
                      </button>
                      <button
                        type="button"
                        aria-label="Copiar enlace de Google Drive"
                        disabled={[
                          "generating",
                          "connecting",
                          "uploading",
                        ].includes(documentAction)}
                        onClick={() =>
                          void copyDriveLink(
                            selectedDeCA.driveFileUrl ||
                              `https://drive.google.com/file/d/${encodeURIComponent(selectedDeCA.driveFileId!)}/view`,
                          )
                        }
                        className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                      >
                        <Copy size={15} aria-hidden="true" /> Copiar enlace
                      </button>
                    </div>
                  </div>
                )}
              </section>
              {selectedDeCA.fotoAlbaran && (
                <section className="mt-6 border-t border-slate-200 pt-5">
                  <h2 className="mb-3 text-sm font-bold text-slate-800">
                    Foto del albarán
                  </h2>
                  {selectedDeCA.nombreFotoAlbaran && (
                    <p className="mb-3 break-all text-xs text-slate-500">
                      {selectedDeCA.nombreFotoAlbaran}
                    </p>
                  )}
                  <img
                    src={selectedDeCA.fotoAlbaran}
                    alt={selectedDeCA.nombreFotoAlbaran || "Foto del albarán"}
                    className="max-h-96 w-full rounded-lg border border-slate-200 bg-slate-50 object-contain"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      window.open(
                        selectedDeCA.fotoAlbaran,
                        "_blank",
                        "noopener,noreferrer",
                      )
                    }
                    className="mt-3 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
                  >
                    Ver imagen completa
                  </button>
                </section>
              )}
              <div className="mt-5 flex justify-end">
                {isSelectedDeCADraft && (
                  <button
                    type="button"
                    onClick={editSelectedDeCA}
                    className="mr-2 inline-flex items-center gap-2 rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
                  >
                    Editar DeCA
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleDelete}
                  className="inline-flex items-center gap-2 rounded-lg border border-red-200 px-4 py-2 text-sm font-bold text-red-700 transition hover:bg-red-50"
                >
                  <Trash2 size={16} /> Eliminar borrador
                </button>
              </div>
            </div>
          </div>
        )}

        {qrOpenDeCA && isValidHttpsPdfUrl(qrOpenDeCA.pdfPublicUrl) && (
          <div
            className="fixed inset-0 z-[140] flex items-center justify-center bg-slate-950/60 p-3 sm:p-6"
            role="presentation"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                handleCloseModal("decaQr");
              }
            }}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="official-pdf-qr-title"
              className="max-h-[90vh] w-full max-w-sm overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 shadow-2xl sm:p-6"
            >
              <div className="mb-4 flex items-center justify-between gap-3">
                <h2
                  id="official-pdf-qr-title"
                  className="text-lg font-black text-slate-900"
                >
                  QR del PDF oficial
                </h2>
                <button
                  type="button"
                  onClick={() => handleCloseModal("decaQr")}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
                >
                  Cerrar
                </button>
              </div>
              <OfficialPdfQr url={qrOpenDeCA.pdfPublicUrl} />
            </section>
          </div>
        )}

        {plateManagerOpen && (
          <div
            className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/60 p-3 sm:p-6"
            role="presentation"
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="plate-manager-title"
              className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl bg-white p-4 shadow-2xl sm:p-6"
            >
              <div className="mb-4 flex items-center justify-between gap-3">
                <h2
                  id="plate-manager-title"
                  className="text-lg font-black text-slate-900"
                >
                  Matrículas habituales
                </h2>
                <button
                  type="button"
                  aria-label="Cerrar gestión de matrículas"
                  onClick={() => {
                    setPlateManagerOpen(false);
                    setEditingPlateId(null);
                    setPlateManagerMessage("");
                  }}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700"
                >
                  Cerrar
                </button>
              </div>
              {plateManagerMessage && (
                <p role="alert" className="mb-3 text-sm text-red-700">
                  {plateManagerMessage}
                </p>
              )}
              {plates.length === 0 ? (
                <p className="border-y border-slate-200 py-6 text-center text-sm text-slate-500">
                  Aún no hay matrículas habituales guardadas.
                </p>
              ) : (
                <ul className="divide-y divide-slate-200">
                  {plates.map((plate) => (
                    <li
                      key={plate.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      {editingPlateId === plate.id ? (
                        <>
                          <input
                            aria-label="Editar matrícula habitual"
                            className={`${inputClass} min-w-40 flex-1`}
                            value={plateEditValue}
                            onChange={(event) =>
                              setPlateEditValue(event.target.value)
                            }
                          />
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => saveEditedPlate(plate)}
                              className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white"
                            >
                              Guardar
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingPlateId(null);
                                setPlateManagerMessage("");
                              }}
                              className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700"
                            >
                              Cancelar
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <span className="font-semibold text-slate-900">
                            {plate.valor}
                          </span>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingPlateId(plate.id);
                                setPlateEditValue(plate.valor);
                                setPlateManagerMessage("");
                              }}
                              className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => deletePlate(plate)}
                              className="rounded-lg border border-red-200 px-3 py-2 text-sm font-bold text-red-700"
                            >
                              Eliminar
                            </button>
                          </div>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
};

export default DeCASection;
