export enum DeliveryStatus {
  PENDING = "PENDING",
  IN_PROGRESS = "IN_PROGRESS",
  COMPLETED = "COMPLETED",
  CANCELLED = "CANCELLED",
  ISSUE = "ISSUE",
}

export enum DeliveryType {
  DELIVERY = "DELIVERY",
  PICKUP = "PICKUP",
}

export interface Location {
  lat: number;
  lng: number;
  address: string;
}

export interface Delivery {
  id: string;
  decaId?: string;
  sourceType?: "DECA";
  concept?: string; // New field for short stop name
  recipient: string;
  address: string;
  phone?: string;
  coordinates?: [number, number]; // [lat, lng]
  status: DeliveryStatus;
  type: DeliveryType;
  notes?: string;
  estimatedTime?: string;
  sourceUrl?: string;
  /** Structured DeCA shipment weight in kilograms. Null/undefined means unknown. */
  pesoKg?: number | null;
}

export type AddDeCAToRoutesResult =
  | {
      status: "added";
      coordinatesAvailable: boolean;
      geocodingError?: string;
    }
  | { status: "already-in-routes" }
  | { status: "in-progress" };

export interface RouteStats {
  totalDistance: number;
  totalTime: number;
  completedStops: number;
  totalStops: number;
}

export interface EmpresaHabitual {
  id: string;
  nombre: string;
  direccion: string;
  ciudad: string;
  codigoPostal: string;
  provincia: string;
  pais: string;
  nif: string;
  telefono: string;
  email: string;
  contacto: string;
  notas: string;
  createdAt: string;
  updatedAt: string;
}

export type Destinatario = EmpresaHabitual;

export interface MatriculaHabitual {
  id: string;
  valor: string;
  createdAt: string;
  updatedAt: string;
}

export interface TransportistaHabitual {
  id: string;
  nombre: string;
  nif: string;
  direccion: string;
  ciudad: string;
  codigoPostal: string;
  provincia: string;
  pais: string;
  telefono: string;
  email: string;
  notas: string;
  esPredeterminado: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DeCA {
  id: string;
  fecha: string;
  cargador: string;
  cargadorId?: string;
  cargadorNif?: string;
  transportista: string;
  transportistaId?: string;
  destinatario: string;
  destinatarioNif?: string;
  destinatarioCodigoPostal?: string;
  destinatarioPais?: string;
  destinatarioTelefono?: string;
  tipoParada?: "entrega" | "recogida";
  direccionDestino: string;
  ciudadDestino: string;
  mercancia: string;
  numeroBultos?: string;
  pesoKg?: string;
  pesoOBultos?: string;
  referenciaAlbaran: string;
  matriculaVehiculo: string;
  notas: string;
  estado: "borrador" | "BORRADOR" | "EMITIENDO" | "EMITIDO";
  createdAt: string;
  updatedAt: string;
  emittedAt?: string | null;
  pdfPath?: string | null;
  pdfPublicUrl?: string | null;
  pdfVersion?: number | null;
  pdfSha256?: string | null;
  emissionRequestId?: string | null;
  emissionStartedAt?: string | null;
  emissionError?: string | null;
  fotoAlbaran?: string;
  nombreFotoAlbaran?: string;
  transportistaNif?: string;
  transportistaDireccion?: string;
  transportistaCiudad?: string;
  transportistaCodigoPostal?: string;
  transportistaProvincia?: string;
  transportistaPais?: string;
  transportistaTelefono?: string;
  transportistaEmail?: string;
  transportistaNotas?: string;
  documentoId?: string;
  pdfGeneradoEn?: string;
  driveFileId?: string;
  driveFileUrl?: string;
  driveFileNombre?: string;
  driveSubidoEn?: string;
}

export interface JornadaRegistroResumen {
  totalStops: number;
  completedStops: number;
  issueStops: number;
  pendingStops: number;
  deliveriesCount: number;
  pickupsCount: number;
}

export interface JornadaRegistro {
  id: string;
  userId: string;
  fingerprint: string;
  fechaCierre: string;
  resumen: JornadaRegistroResumen;
  deliveries: Delivery[];
  sequence: string[];
  deletedAt?: string | null;
  kilometrajeInicial?: number | null;
  kilometrajeFinal?: number | null;
  kilometrosRecorridos?: number | null;
  kilometrajeEstado?: "PENDIENTE" | "COMPLETA";
}

export type PendingClosureStatus = "ARCHIVING" | "CLEARING_ROUTE" | "COMPLETED";

export interface PendingClosureMarker {
  id: string;
  userId: string;
  fingerprint: string;
  createdAt: string;
  status: PendingClosureStatus;
}

export type JornadaCierreResult =
  | { status: "SUCCESS"; jornada: JornadaRegistro }
  | { status: "RECOVERY_COMPLETED"; jornada: JornadaRegistro }
  | { status: "PARTIAL_SUCCESS"; jornada?: JornadaRegistro; error: string }
  | { status: "ARCHIVE_FAILED"; error: string }
  | { status: "CLOSURE_CONFLICT"; error: string }
  | { status: "SESSION_MISMATCH"; error: string }
  | { status: "EMPTY_ROUTE" }
  | { status: "CANCELLED" };
